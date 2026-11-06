import type { Env } from "../env";
import { getSetting, logError } from "../lib/db";
import { enqueue } from "./outbox";
import { getMessageMeta, listMessages } from "./gmail";
import { ImapSession } from "./imap";
import { getState, pauseMailbox, saveState, smtpMailboxes } from "./mailboxes";
import { notifyOwner } from "../lib/notify";
import { siteHost } from "./sequences";

/** Weekly inbox-placement test between the owner's Gmail and each mailbox lane (needs Gmail connected):
 *  Monday: each side sends the other a cold-style message carrying a token.
 *  Tuesday: Gmail API says where the lane's message landed (inbox / promotions / spam); IMAP says the same for
 *  Gmail's message. A lane whose mail lands in Gmail spam is paused: cold mail from it would be wasted. */

const body = (env: Env, token: string) =>
  `Hi,\n\nI ran a quick check on ${siteHost(env)} and found its DMARC record set to monitoring only (p=none). It's usually a quick fix once you know where to look.\n\nI've written up the evidence and the fix. Want me to send it over?\n\nRef ${token}`;

export async function placementProbe(env: Env): Promise<number> {
  if ((await getSetting(env, "google_status")) !== "ok") return 0;
  const gmail = ((await getSetting(env, "google_email")) || "").toLowerCase();
  if (!gmail) return 0;
  let n = 0;
  for (const m of smtpMailboxes(env).slice(0, 3)) {
    const s = await getState(env, m.id);
    const token = `tb${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
    await enqueue(env, { to: gmail, subject: `A quick find on ${siteHost(env)}`, text: body(env, token), cls: "transactional", mailbox: m.id });
    await enqueue(env, { to: m.user, subject: `A quick find on ${siteHost(env)}`, text: body(env, token), cls: "transactional", mailbox: "gmail" });
    s.placement = { at: new Date().toISOString(), token };
    await saveState(env, m.id, s);
    n++;
  }
  return n;
}

export async function placementCheck(env: Env): Promise<Record<string, unknown>> {
  if ((await getSetting(env, "google_status")) !== "ok") return {};
  const out: Record<string, unknown> = {};
  for (const m of smtpMailboxes(env).slice(0, 3)) {
    const s = await getState(env, m.id);
    const p = s.placement;
    if (!p?.token || p.toGmail || Date.now() - Date.parse(p.at) < 3 * 3600_000) continue;
    // One lane's IMAP/Gmail failure must not abort the check for the others; it's retried next run.
    let toGmail = "missing", fromGmail = "missing";
    try {
      // Gmail side
      const hit = (await listMessages(env, `"${p.token}" in:anywhere newer_than:4d`, 3)).messages?.[0];
      if (hit) {
        const labels = (await getMessageMeta(env, hit.id)).labelIds;
        toGmail = labels.includes("SPAM") ? "spam" : labels.includes("CATEGORY_PROMOTIONS") ? "promotions" : labels.includes("INBOX") ? "inbox" : "other";
      }
      // Mailbox side
      const imap = await ImapSession.open({ host: m.imapHost, port: m.imapPort, user: m.user, pass: m.pass });
      try {
        for (const [folder, label] of [["INBOX", "inbox"], [m.spamFolder, "spam"]] as const) {
          try { await imap.examine(folder); } catch { continue; }
          if ((await imap.uidSearch(`BODY "${p.token}"`)).length) { fromGmail = label; break; }
        }
      } finally { await imap.logout(); }
    } catch (e) {
      await logError(env, `placement:${m.id}`, e);
      out[m.id] = { error: String(e instanceof Error ? e.message : e).slice(0, 160) };
      continue;
    }
    s.placement = { ...p, toGmail, fromGmail };
    await saveState(env, m.id, s);
    out[m.id] = { toGmail, fromGmail };
    if (toGmail === "spam") await pauseMailbox(env, m.id, "Weekly placement test: this mailbox's mail landed in Gmail spam. Cold email from it would be wasted.", s);
    else if (toGmail !== "inbox") await notifyOwner(env, { title: `Placement test (${m.id}): ${toGmail}`, message: `Mail from ${m.user} landed in Gmail "${toGmail}". Gmail → ${m.id}: ${fromGmail}.`, priority: 3, click: `${env.SITE_URL}/admin/#health` });
  }
  return out;
}
