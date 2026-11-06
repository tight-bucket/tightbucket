import type { Env } from "../env";
import { IMG_KEEP_DAYS } from "../press/hooks";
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
  // Subqueries instead of bound IN-lists: D1 caps a statement at 100 bound parameters.
  // Order matters for foreign keys: touches/threads reference contacts, so they go first.
  const mine = "SELECT id FROM contacts WHERE lower(email) = ?";
  rows += changes(await run(env, `DELETE FROM touches WHERE contact_id IN (${mine})`, email));
  rows += changes(await run(env, `DELETE FROM email_threads WHERE contact_id IN (${mine})`, email));
  rows += changes(await run(env, "DELETE FROM contacts WHERE lower(email) = ?", email));
  rows += changes(await run(env, "DELETE FROM email_threads WHERE lower(from_email) = ?", email));
  rows += changes(await run(env, "DELETE FROM outbox WHERE to_email = ?", email));
  // Every account with this address (a Whop member row and an owner-comped portal row can share one).
  const members = await all<{ id: number; status: string; plan: string }>(env, "SELECT id, status, plan FROM members WHERE lower(email) = ?", email);
  let activeMember = false;
  for (const member of members) {
    if (["active", "trialing", "past_due"].includes(member.status) && member.plan !== "free") { activeMember = true; continue; }
    await run(env, "UPDATE monitors SET active = 0 WHERE member_id = ?", member.id);
    // Also signs the member out everywhere and drops their portal password (the account can no longer be reached by email).
    rows += changes(await run(env, "UPDATE members SET email = NULL, branding_json = NULL, password_hash = NULL, session_ver = session_ver + 1 WHERE id = ?", member.id));
    rows += changes(await run(env, "DELETE FROM workspace_members WHERE member_id = ? AND role != 'owner'", member.id)); // teammate seats
    rows += changes(await run(env, "UPDATE lead_prefs SET sender = NULL WHERE sender IS NOT NULL AND workspace_id IN (SELECT id FROM workspaces WHERE owner_member_id = ?)", member.id));
  }
  rows += changes(await run(env, "DELETE FROM workspace_invites WHERE email = ?", email));
  rows += changes(await run(env, "DELETE FROM warm_requests WHERE email = ?", email)); // "Get this fixed" requests
  rows += changes(await run(env, "DELETE FROM widget_leads WHERE email = ?", email)); // left via an agency's widget
  rows += changes(await run(env, "UPDATE stores SET contact_email = NULL, contact_url = NULL WHERE contact_email = ?", email));
  await run(env, "INSERT OR IGNORE INTO optouts (email, source) VALUES (?, 'deletion')", email);
  await run(env, "INSERT INTO deletion_requests (email_sha256, rows_deleted) VALUES (?, ?)", await sha256Hex(email), rows);
  return { rows, activeMember };
}

export const normDomain = (d: string) => d.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[/:?#].*$/, "");

/** Every suffix of the host with at least two labels: shop.eu.example.co.uk → [shop.eu.example.co.uk, eu.example.co.uk,
 *  example.co.uk, co.uk]. An opt-out for any of them (the site itself or a parent domain) blocks the host. */
export function domainSuffixes(host: string): string[] {
  const labels = normDomain(host).split(".").filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i <= labels.length - 2 && out.length < 10; i++) out.push(labels.slice(i).join("."));
  return out;
}

export async function isBotOptedOut(env: Env, domain: string): Promise<boolean> {
  const list = domainSuffixes(domain);
  if (!list.length) return false;
  return !!(await first(env, `SELECT 1 FROM bot_optouts WHERE domain IN (${list.map(() => "?").join(",")})`, ...list));
}

export async function addBotOptout(env: Env, domain: string, source: string) {
  const d = normDomain(domain);
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)) throw new HttpError(400, "Invalid domain");
  await run(env, "INSERT OR IGNORE INTO bot_optouts (domain, source) VALUES (?, ?)", d, source);
  // Harvested store research about the site goes too (scripts/harvest skips opted-out domains from now on).
  await run(env, "DELETE FROM stores WHERE domain = ? OR domain LIKE ?", d, `%.${d}`);
  // ...and so does every Leads copy of it: packs, claims and reports made from the harvested evidence.
  await run(env, "DELETE FROM lead_deliveries WHERE domain = ? OR domain LIKE ?", d, `%.${d}`);
  await run(env, "DELETE FROM lead_claims WHERE domain = ? OR domain LIKE ?", d, `%.${d}`);
  await run(env, "DELETE FROM audits WHERE source = 'leads' AND (domain = ? OR domain LIKE ?)", d, `%.${d}`);
  // Stop any outreach already planned for that company.
  await run(env, "UPDATE companies SET status = 'optout', updated_at = datetime('now') WHERE domain = ? OR domain LIKE ?", d, `%.${d}`);
  await run(env, "UPDATE touches SET status = 'skipped' WHERE status = 'queued' AND company_id IN (SELECT id FROM companies WHERE domain = ? OR domain LIKE ?)", d, `%.${d}`);
  await run(env, "UPDATE outbox SET status = 'skipped', error = 'bot opt-out' WHERE status = 'pending' AND class = 'cold' AND contact_id IN (SELECT k.id FROM contacts k JOIN companies c ON c.id = k.company_id WHERE c.domain = ? OR c.domain LIKE ?)", d, `%.${d}`);
  await run(env, "UPDATE jobs SET status = 'done', last_error = 'bot opt-out' WHERE status = 'pending' AND type = 'audit' AND (json_extract(payload_json,'$.domain') = ? OR json_extract(payload_json,'$.domain') LIKE ?)", d, `%.${d}`);
  return d;
}

/** Daily retention sweep. Small batches keep each run well inside D1 free-tier write limits. */
export async function retentionSweep(env: Env) {
  const out: Record<string, number> = {};
  const cutoffDay = new Date(Date.now() - RETENTION.ipCountersDays * 86400_000).toISOString().slice(0, 10);
  out.ipCounters = changes(await run(env, "DELETE FROM usage WHERE key LIKE 'ip:%' AND period < ?", cutoffDay));
  // Reports older than 24 months, unless a monitor still points at the domain.
  // Findings live on the audit row, so one delete removes everything (≤200/day keeps it inside the write budget).
  const batch = `SELECT a.id FROM audits a WHERE a.created_at < datetime('now', ?1)
    AND NOT EXISTS (SELECT 1 FROM monitors m WHERE m.domain = a.domain AND m.active = 1) ORDER BY a.id LIMIT 200`;
  out.reports = changes(await run(env, `DELETE FROM audits WHERE id IN (${batch})`, `-${RETENTION.reportsMonths} months`));
  // Prospect audits nobody ever opened are pruned after 90 days: they're regenerated on demand, and this keeps
  // storage flat at ~0.1 GB no matter how long the pipeline runs (20% of D1's 5 GB = 1 GB).
  out.staleProspects = changes(await run(env, `DELETE FROM audits WHERE id IN (SELECT id FROM audits
    WHERE created_at < datetime('now','-90 days') AND source IN ('auto','sample') AND opened_at IS NULL ORDER BY id LIMIT 300)`));
  out.errors = changes(await run(env, "DELETE FROM errors WHERE at < datetime('now', ?)", `-${RETENTION.errorsDays} days`));
  // A 14-day window on idx_outbox_sent(status, sent_at) instead of a full-table scan that grows forever (wide enough
  // that a cron outage of up to two weeks can't let rows slip past un-scrubbed).
  out.mailBodies = changes(await run(env, `UPDATE outbox SET body_text = '', body_html = NULL WHERE status = 'sent'
    AND sent_at BETWEEN datetime('now', ?) AND datetime('now', ?) AND body_text != ''`, `-${RETENTION.sentMailBodyDays + 14} days`, `-${RETENTION.sentMailBodyDays} days`));
  out.quotaRows = changes(await run(env, "DELETE FROM quota_daily WHERE day < date('now','-400 days')"));
  // Press cards: Buffer/Pinterest fetch them within hours of scheduling; 21 days covers queue delays and re-tries.
  out.pressImages = changes(await run(env, "DELETE FROM press_img WHERE created_at < datetime('now', ?)", `-${IMG_KEEP_DAYS} days`));
  // Widget leads belong to the agency; we keep them 12 months (the agency can export them any time).
  out.widgetLeads = changes(await run(env, "DELETE FROM widget_leads WHERE id IN (SELECT id FROM widget_leads WHERE created_at < datetime('now','-12 months') ORDER BY id LIMIT 300)"));
  out.staleInvites = changes(await run(env, "DELETE FROM workspace_invites WHERE accepted_at IS NULL AND created_at < datetime('now','-30 days')"));
  out.webhookPayloads = changes(await run(env, "UPDATE events SET payload_json = NULL WHERE payload_json IS NOT NULL AND received_at < datetime('now', ?)", `-${RETENTION.webhookPayloadDays} days`));
  return out;
}
