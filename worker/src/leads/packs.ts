import type { Env } from "../env";
import { all, batch, changes, first, run } from "../lib/db";
import { HttpError } from "../lib/http";
import { safeJson } from "../lib/util";
import { domainSuffixes } from "../lib/privacy";
import { PROVEN, phraseFor } from "../leakPhrase";
import { checksMap, reportOrder, unpackFindings } from "../audit/store";
import { makeSlug, templateSummary } from "../audit/runner";
import { NICHE_NAMES } from "../stores/harvest";
import type { Finding } from "../audit/types";
import type { Member } from "../whop/entitlements";
import { ROUTED_HOLD_DAYS } from "./warm";
import { BIG_BRAND_RANK, COUNTRIES, CLAIM_DAYS, FRESH_DAYS, MAX_SHARED, PER_RUN, isoWeek, leadChecks, leadsQuota, monthStart, offeredServices, showsInbox, type LeadsQuota } from "./plan";

export interface Prefs { workspace_id: number; countries: string; niches: string; services: string; keyword: string | null; sender: string | null; terms_at: string | null }
export type LeadFinding = Pick<Finding, "checkId" | "title" | "severity" | "metric" | "evidence" | "fix">;
export interface Lead {
  id: number; domain: string; week: string; status: string; report_slug: string | null; created_at: string;
  lead: LeadFinding; also: string[];
  name: string | null; country: string | null; currency: string | null; products: number | null; niche: string | null; score: number | null;
  audited_at: string | null; about: string | null; contact_email: string | null; contact_url: string | null; claimed_until: string | null; claimed_by_other: boolean;
}
export const STATUSES = ["new", "contacted", "replied", "won", "skip"] as const;
type Owner = Pick<Member, "id" | "plan" | "status" | "name" | "email" | "branding_json">;

const list = (s: string | null | undefined) => (s || "").split(",").map((x) => x.trim()).filter(Boolean);
const like = (id: string) => `%,${id},%`;

export const getPrefs = (env: Env, wsId: number) => first<Prefs>(env, "SELECT * FROM lead_prefs WHERE workspace_id = ?", wsId);

export function requireLeads(owner: Owner): LeadsQuota {
  const q = leadsQuota(owner);
  if (!q) throw new HttpError(402, "TightBucket Leads isn't on this workspace's plan.");
  return q;
}

/** Settings from the form, checked against the plan. Returns true when this is the first time the terms were accepted. */
export async function savePrefs(env: Env, wsId: number, owner: Owner, f: URLSearchParams): Promise<boolean> {
  const q = requireLeads(owner);
  const known = new Set(COUNTRIES.map(([c]) => c));
  const countries = [...new Set(f.getAll("country").map((c) => c.trim().toUpperCase()).filter((c) => known.has(c)))];
  if (!countries.length) throw new HttpError(400, "Pick the country you sell in.");
  if (countries.length > q.countries) throw new HttpError(400, q.countries === 1 ? "Your plan covers one country. Leads Pro covers up to five." : `Your plan covers up to ${q.countries} countries.`);
  const niches = [...new Set(f.getAll("niche").map((n) => n.trim()).filter((n) => NICHE_NAMES.includes(n)))];
  if (niches.length > q.niches) throw new HttpError(400, q.niches === 1 ? "Your plan covers one niche (or any niche). Leads Pro covers up to five." : `Your plan covers up to ${q.niches} niches.`);
  const offered = offeredServices().map((s) => s.id);
  const services = [...new Set(f.getAll("service").filter((s) => offered.includes(s)))];
  if (!services.length) throw new HttpError(400, "Pick at least one kind of work you do.");
  const keyword = (f.get("keyword") || "").replace(/[%_\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40) || null;
  const sender = (f.get("sender") || "").replace(/[\r\n<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || null;
  const prev = await getPrefs(env, wsId);
  const accept = f.get("terms") === "1";
  if (!prev?.terms_at && !accept) throw new HttpError(400, "Please accept the honest-use terms first.");
  await run(env, `INSERT INTO lead_prefs (workspace_id, countries, niches, services, keyword, sender, terms_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
    ON CONFLICT(workspace_id) DO UPDATE SET countries = excluded.countries, niches = excluded.niches, services = excluded.services,
      keyword = excluded.keyword, sender = excluded.sender, terms_at = COALESCE(lead_prefs.terms_at, excluded.terms_at), updated_at = datetime('now')`,
    wsId, countries.join(","), niches.join(","), services.join(","), keyword, sender);
  return !prev?.terms_at;
}

export async function usage(env: Env, wsId: number, now = new Date()) {
  const r = await first<{ week: number; month: number; claims: number }>(env, `SELECT
    (SELECT COUNT(*) FROM lead_deliveries WHERE workspace_id = ? AND week = ?) AS week,
    (SELECT COUNT(*) FROM lead_deliveries WHERE workspace_id = ? AND created_at >= ?) AS month,
    (SELECT COUNT(*) FROM lead_claims WHERE workspace_id = ? AND until > datetime('now')) AS claims`,
    wsId, isoWeek(now), wsId, monthStart(now), wsId);
  return { week: Number(r?.week) || 0, month: Number(r?.month) || 0, claims: Number(r?.claims) || 0 };
}

/** Add up to `max` leads to this week's pack. Picks harvested stores that match the settings, read in full, checked in
 *  the last FRESH_DAYS, with a proven, not-low problem in a kind of work the agency does; never a store this workspace
 *  already had, one another workspace has claimed, one that went to MAX_SHARED workspaces in 30 days, or an opted-out one.
 *  Returns how many were added and whether the pack still has room (the job runs again). */
export async function buildPack(env: Env, wsId: number, now = new Date(), max = PER_RUN): Promise<{ added: number; more: boolean }> {
  const ws = await first<{ id: number; owner_member_id: number }>(env, "SELECT id, owner_member_id FROM workspaces WHERE id = ?", wsId);
  if (!ws) return { added: 0, more: false };
  const owner = await first<Owner>(env, "SELECT id, plan, status, name, email, branding_json FROM members WHERE id = ?", ws.owner_member_id);
  const q = leadsQuota(owner);
  const prefs = await getPrefs(env, wsId);
  if (!q || !prefs?.terms_at) return { added: 0, more: false };
  const countries = list(prefs.countries).slice(0, q.countries);
  const niches = list(prefs.niches).slice(0, q.niches);
  const checks = leadChecks(list(prefs.services));
  if (!countries.length || !checks.length) return { added: 0, more: false };
  const used = await usage(env, wsId, now);
  const room = Math.min(q.perWeek - used.week, q.perMonth - used.month);
  const need = Math.min(room, max);
  if (need <= 0) return { added: 0, more: false };

  const binds: unknown[] = [`-${FRESH_DAYS} days`, ...countries];
  let where = `s.status = 'ok' AND s.read_full = 1 AND s.audited_at > datetime('now', ?) AND s.country IN (${countries.map(() => "?").join(",")})`;
  if (niches.length) { where += ` AND s.niche IN (${niches.map(() => "?").join(",")})`; binds.push(...niches); }
  if (prefs.keyword) { where += " AND s.about LIKE ?"; binds.push(`%${prefs.keyword}%`); }
  where += ` AND (${checks.map(() => "s.hard_fails LIKE ?").join(" OR ")})`; binds.push(...checks.map(like));
  where += ` AND NOT EXISTS (SELECT 1 FROM lead_deliveries d WHERE d.workspace_id = ? AND d.domain = s.domain)
    AND NOT EXISTS (SELECT 1 FROM lead_claims c WHERE c.domain = s.domain AND c.until > datetime('now') AND c.workspace_id <> ?)
    AND (SELECT COUNT(*) FROM lead_deliveries d2 WHERE d2.domain = s.domain AND d2.created_at > datetime('now','-30 days')) < ?
    AND NOT EXISTS (SELECT 1 FROM bot_optouts o WHERE o.domain = s.domain)
    AND NOT EXISTS (SELECT 1 FROM warm_requests r WHERE r.domain = s.domain AND r.status = 'routed' AND r.workspace_id <> ? AND r.routed_at > datetime('now', ?))`;
  binds.push(wsId, wsId, MAX_SHARED, wsId, `-${ROUTED_HOLD_DAYS} days`);
  // Stores with real traffic but below the household names first (rank = Tranco or CrUX position): the top 20k are big
  // brands with in-house teams, which a small agency rarely wins, so they come last. Some slack for rows dropped below.
  const cands = await all<{ domain: string; findings_z: string }>(env,
    `SELECT s.domain, s.findings_z FROM stores s WHERE ${where}
     ORDER BY CASE WHEN s.rank IS NULL THEN 2 WHEN s.rank < ? THEN 1 ELSE 0 END, s.rank LIMIT ?`, ...binds, BIG_BRAND_RANK, need + 5);

  // Opt-outs registered for a parent domain ("shop.acme.com" opted out via "acme.com"): one query for all candidates.
  const suffixes = [...new Set(cands.flatMap((c) => domainSuffixes(c.domain)))].slice(0, 90);
  const blocked = new Set(suffixes.length ? (await all<{ domain: string }>(env, `SELECT domain FROM bot_optouts WHERE domain IN (${suffixes.map(() => "?").join(",")})`, ...suffixes)).map((r) => r.domain) : []);
  const wanted = new Set(checks);
  const week = isoWeek(now);
  const rows: [string, ...unknown[]][] = [];
  for (const c of cands) {
    if (rows.length >= need) break;
    if (domainSuffixes(c.domain).some((d) => blocked.has(d))) continue;
    const fails = reportOrder(await unpackFindings(c.findings_z)).filter((f) => !f.pass && f.severity !== "low" && PROVEN.has(f.checkId));
    const lead = fails.find((f) => wanted.has(f.checkId));
    if (!lead) continue;
    const l: LeadFinding = { checkId: lead.checkId, title: lead.title, severity: lead.severity, metric: lead.metric, evidence: lead.evidence, fix: (lead.fix || "").slice(0, 400) };
    const also = fails.filter((f) => f !== lead).map((f) => f.checkId).join(",");
    rows.push(["INSERT OR IGNORE INTO lead_deliveries (workspace_id, domain, week, lead_json, also) VALUES (?, ?, ?, ?, ?)", wsId, c.domain, week, JSON.stringify(l), also]);
  }
  if (rows.length) await batch(env, rows);
  return { added: rows.length, more: rows.length === need && need < room };
}

/** This workspace's leads, newest first, with what the harvest knows about each store. */
export async function listLeads(env: Env, wsId: number, o: { week?: string; limit?: number } = {}): Promise<Lead[]> {
  const rows = await all<any>(env, `SELECT d.id, d.domain, d.week, d.status, d.report_slug, d.created_at, d.lead_json, d.also,
      s.name, s.country, s.currency, s.products, s.niche, s.score, s.audited_at, s.about, s.contact_email, s.contact_url, s.status AS store_status,
      c.until AS claimed_until, c.workspace_id AS claim_ws
    FROM lead_deliveries d LEFT JOIN stores s ON s.domain = d.domain
    LEFT JOIN lead_claims c ON c.domain = d.domain AND c.until > datetime('now')
    WHERE d.workspace_id = ? ${o.week ? "AND d.week = ?" : ""} ORDER BY d.id DESC LIMIT ?`, ...[wsId, ...(o.week ? [o.week] : []), o.limit ?? 400]);
  // Inbox opt-outs are checked at view time, so an opt-out after delivery still hides the address.
  const emails = [...new Set(rows.map((r) => (r.contact_email || "").toLowerCase()).filter(Boolean))];
  const out = new Set<string>();
  for (let i = 0; i < emails.length; i += 90) {
    const part = emails.slice(i, i + 90);
    for (const r of await all<{ email: string }>(env, `SELECT email FROM optouts WHERE email IN (${part.map(() => "?").join(",")})`, ...part)) out.add(r.email);
  }
  return rows.map((r) => {
    const optedOut = r.store_status === "optout";
    const email = !optedOut && r.contact_email && !out.has(r.contact_email.toLowerCase()) && showsInbox(r.country) ? r.contact_email : null;
    return {
      id: r.id, domain: r.domain, week: r.week, status: r.status, report_slug: r.report_slug, created_at: r.created_at,
      lead: safeJson<LeadFinding>(r.lead_json, { checkId: "", title: "", severity: "med", metric: "", evidence: "", fix: "" }), also: list(r.also),
      name: r.name, country: r.country, currency: r.currency, products: r.products, niche: r.niche, score: r.score, audited_at: r.audited_at,
      about: r.about, contact_email: email, contact_url: optedOut ? null : r.contact_url,
      claimed_until: r.claim_ws === wsId ? r.claimed_until : null, claimed_by_other: !!r.claim_ws && r.claim_ws !== wsId,
    };
  });
}

const delivered = (env: Env, wsId: number, domain: string) =>
  first<{ id: number; report_slug: string | null }>(env, "SELECT id, report_slug FROM lead_deliveries WHERE workspace_id = ? AND domain = ?", wsId, domain);

export async function setStatus(env: Env, wsId: number, domain: string, status: string) {
  if (!(STATUSES as readonly string[]).includes(status)) throw new HttpError(400, "Unknown status");
  const r = await run(env, "UPDATE lead_deliveries SET status = ? WHERE workspace_id = ? AND domain = ?", status, wsId, domain);
  if (!changes(r)) throw new HttpError(404, "That store isn't in your leads.");
}

/** Leads Pro: claim a delivered store for CLAIM_DAYS. No other workspace is sent it while the claim runs. A claim
 *  can't be extended (a lapsed one can be claimed again by whoever gets there first). */
export async function claim(env: Env, wsId: number, owner: Owner, domain: string) {
  const q = requireLeads(owner);
  if (!q.claims) throw new HttpError(402, "Exclusive claims come with Leads Pro.");
  if (!(await delivered(env, wsId, domain))) throw new HttpError(404, "That store isn't in your leads.");
  if ((await usage(env, wsId)).claims >= q.claims) throw new HttpError(409, `You have ${q.claims} active claims, the most your plan allows. Release one first.`);
  const r = await run(env, `INSERT INTO lead_claims (domain, workspace_id, until) VALUES (?, ?, datetime('now', ?))
    ON CONFLICT(domain) DO UPDATE SET workspace_id = excluded.workspace_id, until = excluded.until WHERE lead_claims.until <= datetime('now')`,
    domain, wsId, `+${CLAIM_DAYS} days`);
  if (!changes(r)) {
    const c = await first<{ workspace_id: number; until: string }>(env, "SELECT workspace_id, until FROM lead_claims WHERE domain = ?", domain);
    throw new HttpError(409, c?.workspace_id === wsId ? `It's already yours until ${c.until.slice(0, 10)}.` : "Another subscriber claimed this store first. Their claim ends within 30 days.");
  }
}

export async function release(env: Env, wsId: number, domain: string) {
  await run(env, "DELETE FROM lead_claims WHERE domain = ? AND workspace_id = ?", domain, wsId);
}

/** The white-label one-pager: the harvested evidence saved as a report under the agency's brand (public /r/<slug>,
 *  printable to PDF). It is dated the day the store was checked, never today, and costs no fetches. */
export async function makeReport(env: Env, wsId: number, owner: Owner, domain: string): Promise<string> {
  requireLeads(owner);
  const d = await delivered(env, wsId, domain);
  if (!d) throw new HttpError(404, "That store isn't in your leads.");
  if (d.report_slug) return d.report_slug;
  const s = await first<any>(env, "SELECT domain, name, score, checks_version, findings_z, audited_at, status FROM stores WHERE domain = ?", domain);
  if (!s || s.status === "optout" || !s.findings_z) throw new HttpError(410, "This store's evidence is no longer available.");
  const findings = await unpackFindings(s.findings_z);
  const facts = { title: s.name ?? null, readInFull: true, harvested: true };
  const slug = makeSlug(domain);
  await run(env, `INSERT INTO audits (slug, company_id, domain, url, module, score, checks_version, facts_json, summary, source, member_id, findings_z, checks, created_at)
    VALUES (?, NULL, ?, ?, 'ecom', ?, ?, ?, ?, 'leads', ?, ?, ?, ?)`,
    slug, domain, `https://${domain}/`, s.score, s.checks_version, JSON.stringify(facts), templateSummary({ domain, score: s.score, findings, facts }),
    owner.id, s.findings_z, checksMap(findings), s.audited_at);
  await run(env, "UPDATE lead_deliveries SET report_slug = ? WHERE id = ?", slug, d.id);
  return slug;
}

/** A first message in the agency's own voice. Text only on purpose (no links, no attachments): send the report once
 *  they reply. It names one proven problem and what it costs, and nothing it can't back up. */
export function opener(l: Pick<Lead, "domain" | "name" | "lead">, sender: string) {
  const ph = phraseFor(l.lead as Finding, "visitors who were ready to buy");
  const store = (l.name || "").split(/\s[|–:-]\s/)[0].trim().slice(0, 60) || l.domain;
  const subject = `${ph.leakShort} on ${l.domain}`;
  const body = `Hi ${store} team,

I was looking at ${l.domain} and noticed ${ph.leak}${ph.metricText}. It's easy to miss from the inside, and it quietly costs ${ph.cost}.

You've clearly put real work into the store, so I wrote up exactly what I found and how to fix it. Would it help if I sent it over?

${sender}`;
  return { subject: subject.charAt(0).toUpperCase() + subject.slice(1), body };
}

export function senderOf(prefs: Pick<Prefs, "sender"> | null, owner: Pick<Owner, "name" | "branding_json">) {
  const brand = safeJson<{ name?: string }>(owner.branding_json, {})?.name;
  return prefs?.sender || [owner.name, brand].filter(Boolean).join(", ") || "Your name";
}

const esc = (v: unknown) => { let t = String(v ?? ""); if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`; return `"${t.replace(/"/g, '""')}"`; };
export function leadsCsv(env: Env, leads: Lead[], sender: string): string {
  const head = "week,domain,store,country,niche,products,score,problem,evidence,checked_on,other_proven_problems,contact_email,contact_page,status,claimed_until,report_url,opener_subject,opener_body";
  return [head, ...leads.map((l) => {
    const ph = phraseFor(l.lead as Finding, "");
    const o = opener(l, sender);
    return [l.week, l.domain, l.name, l.country, l.niche, l.products, l.score, `${ph.leak}${ph.metricText}`, l.lead.evidence, (l.audited_at || "").slice(0, 10),
      l.also.join(" "), l.contact_email, l.contact_url || `https://${l.domain}/`, l.status, l.claimed_until?.slice(0, 10), l.report_slug ? `${env.SITE_URL}/r/${l.report_slug}` : "",
      o.subject, o.body].map(esc).join(",");
  })].join("\n");
}
