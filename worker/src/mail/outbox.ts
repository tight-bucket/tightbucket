import { coordinationClient } from "./coordination";
import { flushSuppressions, hasPendingSuppressions } from "./suppression-sync";
import type { Env } from "../env";
import { all, first, getSetting, logError, run } from "../lib/db";
import { signToken } from "../lib/crypto";
import { escapeHtml, sqlIn } from "../lib/util";
import { CLASS_PRIORITY, mailBudget, type LaneLimits, type MailClass } from "./budget";
import { SmtpError, SmtpSession } from "./smtp";
import { coldCapFor, coldGapSec, getState, mailboxById, newMessageId, pauseMailbox, saveState, smtpMailboxes, usable, type MailboxConfig, type MailboxState } from "./mailboxes";
import { buildMime } from "./mime";
import { attachmentsFor } from "./brief";
import { GmailError, sendMime } from "./gmail";
import { signer } from "../lib/identity";

export interface EnqueueInput {
  to: string; subject: string; text: string; html?: string; cls: MailClass;
  sendAfter?: Date; threadId?: string | null; inReplyTo?: string | null; references?: string | null;
  contactId?: number | null; memberId?: number | null; touchId?: number | null;
  /** Pin to a sending lane ("gmail" or a MAILBOXES id). Omit to let the outbox choose. */
  mailbox?: string | null;
}

export async function isOptedOut(env: Env, email: string) {
  const r = await env.DB.prepare("SELECT 1 FROM optouts WHERE lower(email) = ? LIMIT 1").bind(email.toLowerCase()).all();
  if (!r.success || !Array.isArray(r.results)) throw new Error("suppression state unavailable");
  return r.results.length > 0;
}

export async function enqueue(env: Env, m: EnqueueInput): Promise<number | null> {
  const to = m.to.trim().toLowerCase();
  if (m.cls !== "transactional" && (await isOptedOut(env, to))) return null;
  const r = await first<{ id: number }>(env,
    `INSERT INTO outbox (to_email, subject, body_text, body_html, class, priority, thread_id, in_reply_to, references_hdr, send_after, contact_id, member_id, touch_id, mailbox)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    to, m.subject, m.text, m.html ?? null, m.cls, CLASS_PRIORITY[m.cls], m.threadId ?? null, m.inReplyTo ?? null, m.references ?? null,
    sqlIn(m.sendAfter ?? new Date()), m.contactId ?? null, m.memberId ?? null, m.touchId ?? null, m.mailbox ?? null);
  return r?.id ?? null;
}

export async function unsubscribeUrl(env: Env, email: string) {
  return `${env.SITE_URL}/u/${await signToken(env.APP_SECRET, { e: email.toLowerCase() }, 60 * 60 * 24 * 365 * 3)}`;
}

type Lane =
  | { id: "gmail"; kind: "gmail" }
  | { id: string; kind: "smtp"; cfg: MailboxConfig; state: MailboxState; limits: LaneLimits };

/** Footer per lane and class. Link-free lanes carry a reply-based opt-out (valid under CAN-SPAM/CASL) instead of
 *  URLs; the one-click List-Unsubscribe header is still set. Bulk mail always carries the postal address. */
export function footerFor(o: { cls: MailClass; noLinks: boolean; unsub: string; postal: string; toOwner: boolean }) {
  const bulk = o.cls === "cold" || o.cls === "nurture";
  const del = `${o.unsub}?do=delete`;
  if (o.toOwner) return { text: "", html: "" };
  if (bulk && o.noLinks) {
    return { text: `\n\n--\nNot relevant? Reply "no" and I won't write again. Reply "delete" and we'll erase your details.${o.postal ? `\n${o.postal}` : ""}`, html: "" };
  }
  return {
    text: bulk ? `\n\n--\nNot useful? Unsubscribe: ${o.unsub}\nDelete my data: ${del}${o.postal ? `\n${o.postal}` : ""}` : `\n\n--\nDelete my data: ${del}`,
    html: `<p style="color:#94a3b8;font-size:12px;margin-top:24px">${bulk ? `Not useful? <a href="${o.unsub}">Unsubscribe</a> · ` : ""}<a href="${del}">Delete my data</a>${bulk && o.postal ? `<br>${escapeHtml(o.postal)}` : ""}</p>`,
  };
}

/** Drain the outbox in priority order within per-lane budgets. Called on the outbox cron slot (every 5 minutes).
 *  Lanes: Gmail API (when connected) + every configured SMTP mailbox. A row's `mailbox` pins it to a lane (threads
 *  stay on the address they started from); unpinned rows prefer Gmail and fall back to a mailbox that allows the class. */
export async function processOutbox(env: Env, max = 25): Promise<{ sent: number; deferred: number; failed: number }> {
  const stats = { sent: 0, deferred: 0, failed: 0 };
  if ((await getSetting(env, "kill_email")) === "1") return stats;
  const gmailOk = (await getSetting(env, "google_status")) === "ok";
  const boxes = smtpMailboxes(env);
  if (!gmailOk && !boxes.length) return stats;
  const coordinator = coordinationClient(env);
  if (!coordinator || !(await flushSuppressions(env, coordinator))) return stats;

  // Read a wider window than we send: rows held back this tick (a capped lane, cold on hold, pacing) must not fill the
  // whole LIMIT and starve sendable mail queued behind them. Sending still stops at `max`.
  const rows = await all<any>(env, "SELECT * FROM outbox WHERE status = 'pending' AND send_after <= datetime('now') ORDER BY priority, id LIMIT ?", max * 4);
  if (!rows.length) return stats;

  const lanes = new Map<string, Lane>();
  if (gmailOk) lanes.set("gmail", { id: "gmail", kind: "gmail" });
  for (const cfg of boxes) {
    const state = await getState(env, cfg.id);
    lanes.set(cfg.id, { id: cfg.id, kind: "smtp", cfg, state, limits: { coldDaily: coldCapFor(cfg, state), hourly: cfg.hourly } });
  }
  const postal = (await getSetting(env, "postal_address")) || "";
  const budget = await mailBudget(env);
  const blocked = new Set<string>(); // "lane:class" or "lane:*"
  // kill_cold (set by hand or by the bounce-rate gate) must also hold cold mail that is ALREADY queued.
  const killCold = (await getSetting(env, "kill_cold")) === "1";
  const sessions = new Map<string, SmtpSession>();
  const perTick = new Map<string, number>();
  const now = Date.now();

  const pick = (m: any): Lane | null => {
    if (m.mailbox) {
      const l = lanes.get(m.mailbox);
      return l && (l.kind === "gmail" || usable(l.state, now)) ? l : null;
    }
    if (gmailOk) return lanes.get("gmail")!;
    // Fallback while Gmail isn't connected: the mailbox with the most room this hour that carries this class.
    const cands = [...lanes.values()].filter((l): l is Extract<Lane, { kind: "smtp" }> => l.kind === "smtp" && usable(l.state, now) && l.cfg.classes.includes(m.class) && !blocked.has(`${l.id}:*`));
    return cands.sort((a, b) => budget.sentToday(a.id) - budget.sentToday(b.id))[0] ?? null;
  };

  try {
    for (const m of rows) {
      if (stats.sent >= max) break;
      if (killCold && m.class === "cold") { stats.deferred++; continue; }
      const lane = pick(m);
      if (!lane) {
        stats.deferred++;
        // A pinned lane that no longer exists: replies/transactional may leave from another lane; cold waits.
        if (m.mailbox && !lanes.has(m.mailbox) && m.mailbox !== "gmail" && !mailboxById(env, m.mailbox) && m.class !== "cold") {
          await run(env, "UPDATE outbox SET mailbox = NULL WHERE id = ?", m.id);
        }
        continue;
      }
      if (blocked.has(`${lane.id}:${m.class}`) || blocked.has(`${lane.id}:*`)) { stats.deferred++; continue; }
      const b = lane.kind === "gmail" ? budget.check(m.class) : budget.check(m.class, lane.id, lane.limits);
      if (!b.ok) { blocked.add(b.reason === "hourly cap" ? `${lane.id}:*` : `${lane.id}:${m.class}`); stats.deferred++; continue; }
      const bulk = m.class === "cold" || m.class === "nurture";
      if (bulk && !postal) { blocked.add(`${lane.id}:${m.class}`); stats.deferred++; continue; } // CAN-SPAM: physical address required
      if (lane.kind === "smtp") {
        // Providers also limit bursts: at most 4 per tick, cold paced with jitter (Gmail lanes are capped at 18/hour).
        if ((perTick.get(lane.id) ?? 0) >= 4) { blocked.add(`${lane.id}:*`); stats.deferred++; continue; }
        if (bulk && Date.now() - budget.lastSent(lane.id, ["cold", "nurture"]) < coldGapSec(lane.cfg) * 1000) { blocked.add(`${lane.id}:${m.class}`); stats.deferred++; continue; }
      }
      if (m.class !== "transactional" && (await isOptedOut(env, m.to_email))) {
        await run(env, "UPDATE outbox SET status = 'skipped', error = 'opted out' WHERE id = ?", m.id);
        await touchStatus(env, m.class === "reply" ? null : m.touch_id, "skipped");
        continue;
      }
      const toOwner = m.class === "digest";
      const unsub = await unsubscribeUrl(env, m.to_email);
      const foot = footerFor({ cls: m.class, noLinks: lane.kind === "smtp" && lane.cfg.noLinks, unsub, postal, toOwner });
      const listUnsubscribe = m.class === "transactional" || toOwner ? undefined : unsub;
      let attachments: Awaited<ReturnType<typeof attachmentsFor>> = [];
      try { attachments = await attachmentsFor(env, m, postal); } catch (e) { await logError(env, "outbox", `brief: ${e instanceof Error ? e.message : String(e)}`); }

      // The Gmail API identity must be explicit; never substitute OWNER_EMAIL for quota mapping.
      const mailboxIdentity = lane.kind === "gmail" ? (await getSetting(env, "google_email")) : lane.cfg.user;
      if (!mailboxIdentity) { stats.deferred++; continue; }
      const attempt = crypto.randomUUID();
      if (!(await coordinator('reserve',{request_id:attempt,mailbox:mailboxIdentity,recipient:m.to_email,mail_class:bulk ? 'cold' : 'transactional'}))) {stats.deferred++;continue;}
      // Claim is independent of mailbox assignment, so denial restores the exact queued row.
      const claim = await run(env,"UPDATE outbox SET status='sending' WHERE id=? AND status='pending'",m.id);
      if (!claim.success || !Number(claim.meta?.changes ?? 0)) continue;
      if (!(await coordinator('consume',{request_id:attempt}))) {
        await run(env,"UPDATE outbox SET status='pending' WHERE id=? AND status='sending'",m.id); stats.deferred++; continue;
      }
      const current = await first<{status:string}>(env,"SELECT status FROM outbox WHERE id=?",m.id);
      const latestKill = await getSetting(env,"kill_email");
      const latestCold = bulk && (await getSetting(env,"kill_cold")) === '1';
      if (current?.status !== 'sending' || latestKill === '1' || latestCold || await isOptedOut(env,m.to_email) || await hasPendingSuppressions(env) ||
          (lane.kind === 'smtp' && !usable(await getState(env,lane.id),Date.now()))) {
        await run(env,"UPDATE outbox SET status='pending' WHERE id=? AND status='sending'",m.id);stats.deferred++;continue;
      }
      if (lane.kind === "gmail") {
        try {
          const fromEmail = mailboxIdentity;
          const mime = buildMime({
            from: fromEmail, fromName: signer(env), to: m.to_email, subject: m.subject,
            text: m.body_text + foot.text, html: m.body_html ? m.body_html + foot.html : undefined,
            inReplyTo: m.in_reply_to, references: m.references_hdr, listUnsubscribe, attachments,
          });
          const sent = await sendMime(env, mime, m.thread_id);
          const saved = await run(env, "UPDATE outbox SET status = 'sent', sent_at = datetime('now'), mailbox = 'gmail', gmail_message_id = ?, thread_id = COALESCE(thread_id, ?) WHERE id = ? AND status = 'sending'", sent.id, sent.threadId, m.id);
          if (!saved.success) throw new Error('acceptance persistence failed');
          budget.record(m.class, "gmail"); stats.sent++;
          if (!Number(saved.meta?.changes ?? 0)) { await logError(env,"outbox",`accepted Gmail send row ${m.id} needs manual reconciliation`); continue; }
          try { await touchStatus(env, m.class === "reply" ? null : m.touch_id, "sent"); }
          catch { await logError(env,"outbox","accepted Gmail touch needs manual reconciliation"); }
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          // Only a Gmail 4xx about THIS message (bad address, malformed MIME) is permanent. Everything else (auth/refresh
          // failure, rate limits, Gmail 5xx, network errors) is about the connection: keep the message, pause the lane.
          const permanent = (e instanceof GmailError && e.status >= 400 && e.status < 500 && ![401, 403, 429].includes(e.status))
            || (e instanceof Error && /^Invalid email:/.test(msg));
          if (!permanent) {
            stats.deferred++;
            // A timeout or server failure may follow Gmail acceptance: never auto-retry.
            await run(env, "UPDATE outbox SET status='uncertain', error=? WHERE id=? AND status='sending'", msg.slice(0, 300), m.id);
            await logError(env, "outbox", msg);
            blocked.add("gmail:*");
            continue;
          }
          stats.failed++;
          await run(env, "UPDATE outbox SET status = 'failed', error = ? WHERE id = ? AND status='sending'", msg.slice(0, 300), m.id);
          await touchStatus(env, m.class === "reply" ? null : m.touch_id, "failed");
          await logError(env, "outbox", msg);
        }
        continue;
      }

      // SMTP lane
      const cfg = lane.cfg;
      try {
        let session = sessions.get(lane.id);
        if (!session) {
          session = await SmtpSession.open({ host: cfg.host, port: cfg.smtpPort, user: cfg.user, pass: cfg.pass, helo: new URL(env.SITE_URL).hostname });
          sessions.set(lane.id, session);
        }
        const messageId = newMessageId(cfg);
        const mime = buildMime({
          from: cfg.user, fromName: cfg.fromName, to: m.to_email, subject: m.subject,
          text: m.body_text + foot.text,
          // Link-free lanes send plain text only: one part, no HTML, nothing that looks like a template.
          html: m.body_html && !(cfg.noLinks && bulk) ? m.body_html + foot.html : undefined,
          inReplyTo: m.in_reply_to, references: m.references_hdr, messageId,
          listUnsubscribe, listUnsubscribeMailto: listUnsubscribe ? cfg.user : undefined,
          attachments: attachments.length && !(m.body_html && !(cfg.noLinks && bulk)) ? attachments : undefined,
        });
        await session.send(cfg.user, m.to_email, mime);
        const saved = await run(env, "UPDATE outbox SET status = 'sent', sent_at = datetime('now'), mailbox = ?, rfc_message_id = ?, error = NULL WHERE id = ? AND status='sending'", lane.id, messageId, m.id);
        if (!saved.success) throw new Error('acceptance persistence failed');
        budget.record(m.class, lane.id);
        perTick.set(lane.id, (perTick.get(lane.id) ?? 0) + 1);
        stats.sent++;
        if (!Number(saved.meta?.changes ?? 0)) { await logError(env,"outbox",`accepted SMTP send row ${m.id} needs manual reconciliation`); continue; }
        try {
          await touchStatus(env, m.class === "reply" ? null : m.touch_id, "sent");
          if (!lane.state.firstSentAt) { lane.state.firstSentAt = new Date().toISOString(); await saveState(env, lane.id, lane.state); }
        } catch { await logError(env,"outbox","accepted SMTP bookkeeping needs manual reconciliation"); }
      } catch (e) {
        const msg = (e instanceof Error ? e.message : String(e)).slice(0, 300);
        // A malformed address/message (buildMime "Invalid email: …") is about THIS row: fail it, keep the lane going.
        const f = e instanceof SmtpError ? e.failure : /^Invalid email:/.test(msg) ? "message" : "connection";
        if (f === "recipient" || f === "message") {
          stats.failed++;
          // A rejected recipient is a bounce for this lane's reputation (laneHealth counts error LIKE 'bounced%'):
          // stamp sent_at so it lands in the lane's 7-day window like a DSN bounce would.
          // A full / temporarily refusing mailbox is not the address's fault: it ends this contact quietly and counts as
          // neither a bounce nor a stop (owner 2026-11-04).
          const soft = f === "recipient" && /\b(5\.2\.2|4\.\d\.\d+)\b|mailbox (is )?full|over (the )?quota|quota exceeded|insufficient (storage|space)|out of storage|temporar/i.test(msg);
          if (soft) await run(env, "UPDATE outbox SET status = 'failed', mailbox = ?, sent_at = datetime('now'), error = ? WHERE id = ? AND status='sending'", lane.id, `undeliverable (smtp): ${msg}`.slice(0, 300), m.id);
          else if (f === "recipient") await run(env, "UPDATE outbox SET status = 'failed', mailbox = ?, sent_at = datetime('now'), error = ? WHERE id = ? AND status='sending'", lane.id, `bounced (smtp): ${msg}`.slice(0, 300), m.id);
          else await run(env, "UPDATE outbox SET status = 'failed', mailbox = ?, error = ? WHERE id = ? AND status='sending'", lane.id, msg, m.id);
          await touchStatus(env, m.class === "reply" ? null : m.touch_id, "failed");
          if (soft) await run(env, "INSERT OR IGNORE INTO optouts (email, source) VALUES (?, 'undeliverable')", m.to_email);
          else if (f === "recipient") {
            await run(env, "UPDATE contacts SET verified = -1 WHERE lower(email) = ?", m.to_email);
            await run(env, "INSERT OR IGNORE INTO optouts (email, source) VALUES (?, 'bounce')", m.to_email);
          }
          continue;
        }
        stats.deferred++;
        // Unknown transport or persistence outcomes must be reconciled, never automatically retried.
        await run(env, "UPDATE outbox SET status='uncertain', error=? WHERE id=? AND status='sending'", msg, m.id);
        blocked.add(`${lane.id}:*`);
        const s = sessions.get(lane.id); sessions.delete(lane.id); if (s) await s.quit();
        if (f === "auth") await pauseMailbox(env, lane.id, `SMTP login rejected (${msg.slice(0, 120)}). Update the MAILBOX_${lane.id.toUpperCase()}_PASS secret, then resume.`, lane.state);
        else if (f === "policy") {
          if (/\b(lock|block|suspend|disabled|spam|abuse|frozen|reputation)\b/i.test(msg)) await pauseMailbox(env, lane.id, `Provider refused mail: ${msg.slice(0, 160)}`, lane.state);
          else { lane.state.cooldownUntil = new Date(Date.now() + 2 * 3600_000).toISOString(); await saveState(env, lane.id, lane.state); }
        }
        await logError(env, `outbox:${lane.id}`, msg);
      }
    }
  } finally {
    for (const s of sessions.values()) await s.quit().catch(() => {});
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
