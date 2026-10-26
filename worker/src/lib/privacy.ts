import type { Env } from "../env";
import { all, first, run } from "./db";
import { HttpError } from "./http";

/** Privacy-policy commitments, implemented. Keep docs (apps/web/pages.mjs → /privacy) and this file in sync. */
export const RETENTION = {
  ipCountersDays: 35,      // "Counters are deleted after 35 days"
  reportsMonths: 24,       // "Reports: 24 months, then deleted unless you're monitoring the site"
  errorsDays: 90,
  sentMailBodyDays: 90,    // keep the send log (who/when) but drop message bodies
  webhookPayloadDays: 30,  // keep idempotency ids, drop payloads
};

async function sha256Hex(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const changes = (r: any) => Number(r?.meta?.changes ?? 0);

/** "Delete my data": erase everything tied to an email address, then keep a suppression entry so we never
 *  email it again (the policy says so). Active paid memberships keep their row (needed to provide the service)
 *  but lose all marketing data; the page tells the user to cancel on Whop to close the account. */
export async function deleteDataFor(env: Env, rawEmail: string): Promise<{ rows: number; activeMember: boolean }> {
  const email = rawEmail.trim().toLowerCase();
  if (!email.includes("@")) throw new HttpError(400, "Invalid email");
  let rows = 0;
  const contacts = await all<{ id: number }>(env, "SELECT id FROM contacts WHERE email = ?", email);
  const ids = contacts.map((c) => c.id);
  if (ids.length) {
    const q = ids.map(() => "?").join(",");
    rows += changes(await run(env, `DELETE FROM touches WHERE contact_id IN (${q})`, ...ids));
    rows += changes(await run(env, `DELETE FROM email_threads WHERE contact_id IN (${q})`, ...ids));
    rows += changes(await run(env, `DELETE FROM contacts WHERE id IN (${q})`, ...ids));
  }
  rows += changes(await run(env, "DELETE FROM email_threads WHERE lower(from_email) = ?", email));
  rows += changes(await run(env, "DELETE FROM outbox WHERE to_email = ?", email));
  const member = await first<{ id: number; status: string; plan: string }>(env, "SELECT id, status, plan FROM members WHERE email = ?", email);
  const activeMember = !!member && member.status === "active" && member.plan !== "free";
  if (member && !activeMember) {
    await run(env, "UPDATE monitors SET active = 0 WHERE member_id = ?", member.id);
    rows += changes(await run(env, "UPDATE members SET email = NULL, branding_json = NULL WHERE id = ?", member.id));
  }
  await run(env, "INSERT OR IGNORE INTO optouts (email, source) VALUES (?, 'deletion')", email);
  await run(env, "INSERT INTO deletion_requests (email_sha256, rows_deleted) VALUES (?, ?)", await sha256Hex(email), rows);
  return { rows, activeMember };
}

export const normDomain = (d: string) => d.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[/:?#].*$/, "");

export async function isBotOptedOut(env: Env, domain: string): Promise<boolean> {
  const d = normDomain(domain);
  const parent = d.split(".").slice(-2).join(".");
  return !!(await first(env, "SELECT 1 FROM bot_optouts WHERE domain IN (?, ?)", d, parent));
}

export async function addBotOptout(env: Env, domain: string, source: string) {
  const d = normDomain(domain);
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)) throw new HttpError(400, "Invalid domain");
  await run(env, "INSERT OR IGNORE INTO bot_optouts (domain, source) VALUES (?, ?)", d, source);
  // Stop any outreach already planned for that company.
  await run(env, "UPDATE companies SET status = 'optout', updated_at = datetime('now') WHERE domain = ? OR domain LIKE ?", d, `%.${d}`);
  await run(env, "UPDATE touches SET status = 'skipped' WHERE status = 'queued' AND company_id IN (SELECT id FROM companies WHERE domain = ?)", d);
  await run(env, "UPDATE jobs SET status = 'done', last_error = 'bot opt-out' WHERE status = 'pending' AND type = 'audit' AND json_extract(payload_json,'$.domain') = ?", d);
  return d;
}

/** Daily retention sweep. Small batches keep each run well inside D1 free-tier write limits. */
export async function retentionSweep(env: Env) {
  const out: Record<string, number> = {};
  const cutoffDay = new Date(Date.now() - RETENTION.ipCountersDays * 86400_000).toISOString().slice(0, 10);
  out.ipCounters = changes(await run(env, "DELETE FROM usage WHERE key LIKE 'ip:%' AND period < ?", cutoffDay));
  // Reports older than 24 months, unless a monitor still points at the domain.
  const old = await all<{ id: number }>(env, `SELECT a.id FROM audits a WHERE a.created_at < datetime('now', ?)
    AND NOT EXISTS (SELECT 1 FROM monitors m WHERE m.domain = a.domain AND m.active = 1) LIMIT 200`, `-${RETENTION.reportsMonths} months`);
  if (old.length) {
    const q = old.map(() => "?").join(",");
    await run(env, `DELETE FROM findings WHERE audit_id IN (${q})`, ...old.map((o) => o.id));
    out.reports = changes(await run(env, `DELETE FROM audits WHERE id IN (${q})`, ...old.map((o) => o.id)));
  }
  out.errors = changes(await run(env, "DELETE FROM errors WHERE at < datetime('now', ?)", `-${RETENTION.errorsDays} days`));
  out.mailBodies = changes(await run(env, "UPDATE outbox SET body_text = '', body_html = NULL WHERE status != 'pending' AND body_text != '' AND created_at < datetime('now', ?)", `-${RETENTION.sentMailBodyDays} days`));
  out.webhookPayloads = changes(await run(env, "UPDATE events SET payload_json = NULL WHERE payload_json IS NOT NULL AND received_at < datetime('now', ?)", `-${RETENTION.webhookPayloadDays} days`));
  return out;
}
