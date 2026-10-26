import type { Env } from "../env";
import { all, first, getSetting, logError, run } from "../lib/db";
import { signToken } from "../lib/crypto";
import { escapeHtml, sqlIn } from "../lib/util";
import { CLASS_PRIORITY, mailBudget, type MailClass } from "./budget";
import { buildMime } from "./mime";
import { GmailError, sendMime } from "./gmail";

export interface EnqueueInput {
  to: string; subject: string; text: string; html?: string; cls: MailClass;
  sendAfter?: Date; threadId?: string | null; inReplyTo?: string | null; references?: string | null;
  contactId?: number | null; memberId?: number | null; touchId?: number | null;
}

export async function isOptedOut(env: Env, email: string) {
  return !!(await first(env, "SELECT 1 FROM optouts WHERE email = ?", email.toLowerCase()));
}

export async function enqueue(env: Env, m: EnqueueInput): Promise<number | null> {
  const to = m.to.trim().toLowerCase();
  if (m.cls !== "transactional" && (await isOptedOut(env, to))) return null;
  const r = await first<{ id: number }>(env,
    `INSERT INTO outbox (to_email, subject, body_text, body_html, class, priority, thread_id, in_reply_to, references_hdr, send_after, contact_id, member_id, touch_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    to, m.subject, m.text, m.html ?? null, m.cls, CLASS_PRIORITY[m.cls], m.threadId ?? null, m.inReplyTo ?? null, m.references ?? null,
    sqlIn(m.sendAfter ?? new Date()), m.contactId ?? null, m.memberId ?? null, m.touchId ?? null);
  return r?.id ?? null;
}

export async function unsubscribeUrl(env: Env, email: string) {
  return `${env.SITE_URL}/u/${await signToken(env.APP_SECRET, { e: email.toLowerCase() }, 60 * 60 * 24 * 365 * 3)}`;
}

/** Drain the outbox in priority order within budgets. Called on the odd 5-minute cron slot (every 10 minutes). */
export async function processOutbox(env: Env, max = 25): Promise<{ sent: number; deferred: number; failed: number }> {
  const stats = { sent: 0, deferred: 0, failed: 0 };
  const status = await getSetting(env, "google_status");
  if (status !== "ok") return stats;
  if ((await getSetting(env, "kill_email")) === "1") return stats;
  const postal = (await getSetting(env, "postal_address")) || "";

  const rows = await all<any>(env, "SELECT * FROM outbox WHERE status = 'pending' AND send_after <= datetime('now') ORDER BY priority, id LIMIT ?", max);
  if (!rows.length) return stats;
  const budget = await mailBudget(env);
  const blocked = new Set<string>();
  // kill_cold (set by hand or by the bounce-rate gate) must also hold cold mail that is ALREADY queued.
  if ((await getSetting(env, "kill_cold")) === "1") blocked.add("cold");
  for (const m of rows) {
    if (blocked.has(m.class)) { stats.deferred++; continue; }
    const b = budget.check(m.class);
    if (!b.ok) { blocked.add(m.class); stats.deferred++; continue; }
    // Marketing mail to other people. The digest goes to the owner's own inbox, so it isn't bulk.
    const bulk = m.class === "cold" || m.class === "nurture";
    if (bulk && !postal) { blocked.add(m.class); stats.deferred++; continue; } // CAN-SPAM: physical address required
    if (m.class !== "transactional" && (await isOptedOut(env, m.to_email))) {
      await run(env, "UPDATE outbox SET status = 'skipped', error = 'opted out' WHERE id = ?", m.id);
      await touchStatus(env, m.touch_id, "skipped");
      continue;
    }
    try {
      const toOwner = m.class === "digest";
      const unsub = await unsubscribeUrl(env, m.to_email);
      // Every email carries a data link (Privacy policy). Bulk mail adds unsubscribe + postal address (CAN-SPAM).
      const del = `${unsub}?do=delete`;
      const footerText = bulk
        ? `\n\n--\nNot useful? Unsubscribe: ${unsub}\nDelete my data: ${del}${postal ? `\n${postal}` : ""}`
        : toOwner ? "" : `\n\n--\nDelete my data: ${del}`;
      const footerHtml = toOwner ? "" : `<p style="color:#94a3b8;font-size:12px;margin-top:24px">${bulk ? `Not useful? <a href="${unsub}">Unsubscribe</a> · ` : ""}<a href="${del}">Delete my data</a>${bulk && postal ? `<br>${escapeHtml(postal)}` : ""}</p>`;
      const fromEmail = (await getSetting(env, "google_email")) || env.OWNER_EMAIL;
      const mime = buildMime({
        from: fromEmail, fromName: env.OWNER_NAME, to: m.to_email, subject: m.subject,
        text: m.body_text + footerText,
        html: m.body_html ? m.body_html + footerHtml : undefined,
        inReplyTo: m.in_reply_to, references: m.references_hdr,
        listUnsubscribe: m.class === "transactional" || toOwner ? undefined : unsub,
      });
      const sent = await sendMime(env, mime, m.thread_id);
      await run(env, "UPDATE outbox SET status = 'sent', sent_at = datetime('now'), gmail_message_id = ?, thread_id = COALESCE(thread_id, ?) WHERE id = ?", sent.id, sent.threadId, m.id);
      await touchStatus(env, m.touch_id, "sent");
      budget.record(m.class);
      stats.sent++;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // Only a Gmail 4xx about THIS message (bad address, malformed MIME) is permanent. Everything else (auth/refresh
      // failure, rate limits, Gmail 5xx, network errors) is about the connection: keep the message, pause the queue.
      const permanent = (e instanceof GmailError && e.status >= 400 && e.status < 500 && ![401, 403, 429].includes(e.status))
        || (e instanceof Error && /^Invalid email:/.test(msg));
      if (!permanent) {
        stats.deferred++;
        const wait = e instanceof GmailError && e.status >= 500 ? "+15 minutes" : "+1 hour";
        await run(env, "UPDATE outbox SET send_after = datetime('now', ?), error = ? WHERE id = ?", wait, msg.slice(0, 300), m.id);
        await logError(env, "outbox", msg);
        break;
      }
      stats.failed++;
      await run(env, "UPDATE outbox SET status = 'failed', error = ? WHERE id = ?", msg.slice(0, 300), m.id);
      await touchStatus(env, m.touch_id, "failed");
      await logError(env, "outbox", msg);
    }
  }
  return stats;
}

/** Keep the outreach touch in step with the email that carries it (queued → sent | failed | skipped). */
async function touchStatus(env: Env, touchId: number | null | undefined, status: "sent" | "failed" | "skipped") {
  if (!touchId) return;
  await run(env, `UPDATE touches SET status = ?, sent_at = CASE WHEN ? = 'sent' THEN datetime('now') ELSE sent_at END WHERE id = ? AND status = 'queued'`, status, status, touchId);
}

export async function optOut(env: Env, email: string, source: string) {
  const e = email.toLowerCase();
  await run(env, "INSERT OR IGNORE INTO optouts (email, source) VALUES (?, ?)", e, source);
  await run(env, "UPDATE outbox SET status = 'skipped', error = 'opted out' WHERE to_email = ? AND status = 'pending' AND class != 'transactional'", e);
  await run(env, "UPDATE touches SET status = 'skipped' WHERE status = 'queued' AND contact_id IN (SELECT id FROM contacts WHERE lower(email) = ?)", e);
}
