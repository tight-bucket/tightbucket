// Build step 4: agencies found through the builder credits on harvested stores ("Website by Mote Agency" in a store's
// footer). No directory is crawled (Shopify Partner and Klaviyo directories are off limits): the credit is a public
// link the agency put on a store it built. Contacts come only from the agency's own site, strict domain match.
// The pitch is TightBucket Leads: stores in the agency's market with a proven problem in the work it does.
import type { Env } from "../env";
import { all, first, getSetting, run, setSetting } from "../lib/db";
import { safeJson } from "../lib/util";
import { domainSuffixes } from "../lib/privacy";
import { orgDomain } from "../audit/dns";
import { checksMap, reportOrder, unpackFindings } from "../audit/store";
import { makeSlug, templateSummary } from "../audit/runner";
import { PHRASES, PROVEN, phraseFor } from "../leakPhrase";
import { BIG_BRAND_RANK, COUNTRIES, SERVICES, countryName, leadChecks, offeredServices } from "../leads/plan";
import { NICHE_NAMES, THEME_VENDOR } from "../stores/harvest";
import { NOT_PROSPECTS, addSignal, upsertCompany } from "../sources/companies";
import { BRAND } from "../brand";
import { makePdf } from "../mail/pdf";
import type { Attachment } from "../mail/brief";
import type { Finding } from "../audit/types";

export const AGENCY_SIGNAL = "store_credit";
/** A first touch needs a number worth telling: fewer matching stores than this and the agency is not written to yet. */
export const MIN_COUNT = 3;
export const SAMPLE_SIZE = 5;
const like = (id: string) => `%,${id},%`;

/** The problem as a plural-friendly phrase ("N stores with ..."), true for every not-low fail of that check. */
export const COUNT_PHRASE: Record<string, string> = {
  "email.dmarc": "no working DMARC record, so their order and shipping emails can land in spam",
  "email.spf": "a missing or broken SPF record, so their own emails can fail to arrive",
  "seo.title_meta": "missing or broken search titles and descriptions",
  "seo.structured_data": "no valid structured data on the homepage",
  "ecom.product_schema": "no valid product data for Google on their product pages",
  "social.og_image": "no preview image when their links are shared",
  "img.alt": "product images without alt text",
  "ecom.returns": "no returns window anywhere near the buy button",
  "ecom.reviews": "no customer reviews on the product page",
  "ecom.shipping_clarity": "no clear shipping cost or time on the product page",
  "ecom.payment_trust": "no express checkout or payment options shown",
  "ecom.atc_cta": "a buy button that is hard to find",
};
/** What the agency does, in its own words, for "a studio that does …". */
export const SERVICE_WORDS: Record<string, string> = { email: "email", seo: "SEO", cro: "store design and conversion" };

const cc = (code: string) => (code === "UK" ? "GB" : code.toUpperCase());
const KNOWN = new Set(COUNTRIES.map(([c]) => c));

/** Daily: turn new builder credits into agency prospects. Reads only stores audited since the last run (index range on
 *  audited_at); the first run reads every credited store once. Returns how many agencies were new. */
export async function discoverAgencies(env: Env, now = new Date()): Promise<number> {
  const since = (await getSetting(env, "agencies_scan_at")) || "2000-01-01 00:00:00";
  const rows = await all<{ domain: string; credit: string }>(env,
    "SELECT domain, credit FROM stores WHERE audited_at > datetime(?, '-1 day') AND credit IS NOT NULL AND status = 'ok' LIMIT 400", since);
  let fresh = 0;
  for (const r of rows) {
    const agency = r.credit.toLowerCase().replace(/^www\./, "");
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(agency) || THEME_VENDOR.test(agency) || NOT_PROSPECTS.test(agency)) continue;
    if (orgDomain(agency) === orgDomain(r.domain)) continue; // a store crediting itself
    if (await first(env, `SELECT 1 FROM bot_optouts WHERE domain IN (${domainSuffixes(agency).map(() => "?").join(",")})`, ...domainSuffixes(agency))) continue;
    const known = await first<{ id: number }>(env, "SELECT id FROM companies WHERE domain = ?", agency);
    const id = known?.id ?? await upsertCompany(env, agency, { audience: "agency", source: "credit" });
    if (!known) fresh++;
    await addSignal(env, id, AGENCY_SIGNAL, 1, r.domain, `https://${r.domain}/`);
  }
  await setSetting(env, "agencies_scan_at", now.toISOString().slice(0, 19).replace("T", " "));
  return fresh;
}

export interface AgencyProfile {
  companyId: number; domain: string; name: string; logo: string | null; slug: string | null;
  credited: string[]; country: string | null; niche: string | null; services: string[];
  check: string; count: number; days: 7 | 30;
}

const majority = (xs: (string | null | undefined)[]) => {
  const n = new Map<string, number>();
  for (const x of xs) if (x) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
};

/** The agency's name as it calls itself: the first part of its homepage title, else its domain. */
export function agencyName(title: string | null | undefined, domain: string): string {
  const t = (title || "").split(/\s[|\-–—:·]\s|\s\|/)[0].trim();
  if (t && t.length <= 40 && !/^(home|welcome|homepage)$/i.test(t)) return t;
  const b = domain.split(".")[0];
  return b.charAt(0).toUpperCase() + b.slice(1);
}

/** Everything the agency outreach says, from stored data only: where the agency's credited stores are (its market),
 *  what its homepage says it does, and how many recently checked stores there have a proven problem in that work. */
export async function agencyProfile(env: Env, companyId: number): Promise<AgencyProfile | null> {
  const c = await first<{ id: number; domain: string; name: string | null }>(env, "SELECT id, domain, name FROM companies WHERE id = ?", companyId);
  if (!c) return null;
  const credited = (await all<{ detail: string }>(env, "SELECT detail FROM signals WHERE company_id = ? AND type = ? ORDER BY id LIMIT 20", companyId, AGENCY_SIGNAL)).map((r) => r.detail);
  if (!credited.length) return null;
  const st = await all<{ country: string | null; niche: string | null }>(env, `SELECT country, niche FROM stores WHERE domain IN (${credited.map(() => "?").join(",")})`, ...credited);
  const tld = cc(c.domain.split(".").pop() || "");
  const country = majority(st.map((s) => s.country)) ?? (KNOWN.has(tld) ? tld : null);
  const niche = majority(st.map((s) => (s.niche && s.niche !== "other" && NICHE_NAMES.includes(s.niche) ? s.niche : null)));
  const a = await first<{ slug: string; facts_json: string }>(env, "SELECT slug, facts_json FROM audits WHERE company_id = ? ORDER BY id DESC LIMIT 1", companyId);
  const facts = safeJson<{ title?: string; offers?: string[]; logo?: string | null }>(a?.facts_json, {});
  const offered = offeredServices().map((s) => s.id);
  const said = (facts.offers || []).filter((s) => offered.includes(s));
  // An agency that credits itself on a store built that store, so with no service words on its homepage it gets the
  // store-building group (product page trust) plus search, the work most store builders sell.
  const services = said.length ? said : ["cro", "seo"].filter((s) => offered.includes(s));
  const checks = leadChecks(services);
  if (!checks.length) return null;

  // Count per check in the agency's market: last 7 days, else last 30. One query per window (index on country or audited_at).
  let best: { check: string; count: number; days: 7 | 30 } | null = null;
  for (const days of [7, 30] as const) {
    const where = `status = 'ok' AND read_full = 1 AND audited_at > datetime('now', ?)${country ? " AND country = ?" : ""}`;
    const r = await first<Record<string, number>>(env, `SELECT ${checks.map((_, i) => `SUM(CASE WHEN hard_fails LIKE ? THEN 1 ELSE 0 END) AS c${i}`).join(", ")} FROM stores WHERE ${where}`,
      ...checks.map(like), `-${days} days`, ...(country ? [country] : []));
    checks.forEach((check, i) => { const n = Number(r?.[`c${i}`]) || 0; if (!best || n > best.count) best = { check, count: n, days }; });
    if (best && (best as { count: number }).count >= MIN_COUNT * 2) break;
  }
  const b = best as { check: string; count: number; days: 7 | 30 } | null;
  if (!b || b.count < MIN_COUNT) return null;
  return {
    companyId, domain: c.domain, name: c.name || agencyName(facts.title, c.domain), logo: facts.logo ?? null, slug: a?.slug ?? null,
    credited, country, niche, services, check: b.check, count: b.count, days: b.days,
  };
}

export interface SampleLead { domain: string; problem: string; measured: string; where: string; checked: string }

/** Five real stores for the sample: same market and problem as the first touch, read in full, checked in the last 30
 *  days, not opted out, not claimed by a subscriber; big brands last. Store and evidence only, never a contact. */
export async function sampleLeads(env: Env, p: AgencyProfile, n = SAMPLE_SIZE): Promise<SampleLead[]> {
  const cands = await all<{ domain: string; findings_z: string; audited_at: string }>(env,
    `SELECT s.domain, s.findings_z, s.audited_at FROM stores s WHERE s.status = 'ok' AND s.read_full = 1 AND s.audited_at > datetime('now','-30 days')
       ${p.country ? "AND s.country = ?" : ""} AND s.hard_fails LIKE ?
       AND NOT EXISTS (SELECT 1 FROM lead_claims c WHERE c.domain = s.domain AND c.until > datetime('now'))
       AND NOT EXISTS (SELECT 1 FROM bot_optouts o WHERE o.domain = s.domain)
     ORDER BY CASE WHEN s.rank IS NULL THEN 2 WHEN s.rank < ? THEN 1 ELSE 0 END, s.rank LIMIT ?`,
    ...(p.country ? [p.country] : []), like(p.check), BIG_BRAND_RANK, n + 5);
  const suffixes = [...new Set(cands.flatMap((c) => domainSuffixes(c.domain)))].slice(0, 90);
  const blocked = new Set(suffixes.length ? (await all<{ domain: string }>(env, `SELECT domain FROM bot_optouts WHERE domain IN (${suffixes.map(() => "?").join(",")})`, ...suffixes)).map((r) => r.domain) : []);
  const out: SampleLead[] = [];
  for (const c of cands) {
    if (out.length >= n) break;
    if (domainSuffixes(c.domain).some((d) => blocked.has(d)) || p.credited.includes(c.domain)) continue; // never their own client
    const f = reportOrder(await unpackFindings(c.findings_z)).find((x) => !x.pass && x.severity !== "low" && x.checkId === p.check && PROVEN.has(x.checkId));
    if (!f) continue;
    out.push({ domain: c.domain, problem: phraseFor(f as Finding, "").leak, measured: f.metric, where: f.evidence, checked: String(c.audited_at).slice(0, 10) });
  }
  return out;
}

/** The T2 attachment: the sample pack as a PDF. */
export async function samplePdf(env: Env, companyId: number, postal = ""): Promise<Attachment | null> {
  const p = await agencyProfile(env, companyId);
  if (!p) return null;
  const leads = await sampleLeads(env, p);
  if (!leads.length) return null;
  const where = p.country ? ` in ${countryName(p.country)}` : "";
  const pdf: Uint8Array = (makePdf as (o: unknown) => Uint8Array)({
    title: `${leads.length} stores${where} for ${p.name}`,
    subtitle: `A free sample of ${BRAND.name} Leads. Each store was checked on the date shown, public pages only.`,
    accent: (BRAND as any).colors?.brand || "#0F766E",
    sections: [
      { heading: "What these stores have in common", paras: [`Each one has ${COUNT_PHRASE[p.check] || PHRASES[p.check]?.short || p.check}. We found ${p.count} like this${where} in the last ${p.days} days.`] },
      ...leads.map((l, i) => ({ heading: `${i + 1}. ${l.domain}`, bullets: [`The problem: ${l.problem}`, `Measured: ${l.measured}`, `Where: ${l.where}`, `Checked: ${l.checked}`] })),
      { heading: "What the weekly pack adds", bullets: [
        "A fresh pack every Monday, matched to the countries and the kind of work you choose.",
        "The store's own published inbox where the law allows it, with the page it came from (no personal addresses, ever).",
        "A report under your name and logo for each store, and a first message you can edit.",
        "Leads Pro: claim a store for 30 days so no other subscriber is sent it.",
      ] },
      { heading: "How we found you", paras: [`Your credit on ${p.credited.slice(0, 3).join(", ")}. Reply "no" and we won't write again.`] },
    ],
    footer: `${BRAND.name}${postal ? " - " + postal : ""}`,
  });
  return { filename: `${p.domain.replace(/[^a-z0-9.-]+/gi, "-")}-sample-leads.pdf`, content: pdf, type: "application/pdf" };
}

/** One sample store as a report under the agency's own name and logo (public /r/<slug>, made once per agency). It is
 *  dated the day the store was checked and costs no fetches. Unopened samples are pruned with other unread reports. */
export async function sampleReportUrl(env: Env, companyId: number): Promise<string | null> {
  const prev = await first<{ slug: string }>(env, "SELECT slug FROM audits WHERE source = 'sample' AND json_extract(facts_json, '$.forCompany') = ? ORDER BY id DESC LIMIT 1", companyId);
  if (prev) return `${env.SITE_URL}/r/${prev.slug}`;
  const p = await agencyProfile(env, companyId);
  if (!p) return null;
  const [lead] = await sampleLeads(env, p, 1);
  if (!lead) return null;
  const s = await first<any>(env, "SELECT domain, name, score, checks_version, findings_z, audited_at FROM stores WHERE domain = ?", lead.domain);
  if (!s?.findings_z) return null;
  const findings = await unpackFindings(s.findings_z);
  const facts = { title: s.name ?? null, readInFull: true, harvested: true, forCompany: companyId, branding: { name: p.name, logoUrl: p.logo, website: `https://${p.domain}` } };
  const slug = makeSlug(s.domain);
  await run(env, `INSERT INTO audits (slug, company_id, domain, url, module, score, checks_version, facts_json, summary, source, member_id, findings_z, checks, created_at)
    VALUES (?, NULL, ?, ?, 'ecom', ?, ?, ?, ?, 'sample', NULL, ?, ?, ?)`,
    slug, s.domain, `https://${s.domain}/`, s.score, s.checks_version, JSON.stringify(facts), templateSummary({ domain: s.domain, score: s.score, findings, facts }),
    s.findings_z, checksMap(findings), s.audited_at);
  return `${env.SITE_URL}/r/${slug}`;
}

/** Template variables for the agency T1/T2/T3 (outreach.ts). Null when there's nothing honest and specific to say. */
export async function agencyVars(env: Env, companyId: number): Promise<Record<string, string | number> | null> {
  const p = await agencyProfile(env, companyId);
  if (!p) return null;
  const group = SERVICES.find((s) => s.checks.includes(p.check))?.id ?? "cro";
  return {
    leadsUrl: `${env.SITE_URL}/go/agencies?src=ag-email`,
    company: p.name, domain: p.domain, creditStore: p.credited[0], slug: p.slug ?? "",
    count: p.count, period: p.days === 7 ? "In the last 7 days" : "In the last 30 days", periodShort: p.days === 7 ? "this week" : "this month",
    where: p.country ? ` in ${countryName(p.country)}` : "",
    problem: COUNT_PHRASE[p.check] || PHRASES[p.check]?.short || p.check, problemShort: PHRASES[p.check]?.short || p.check,
    work: SERVICE_WORDS[group] || "this", site: env.SITE_URL.replace(/^https?:\/\//, ""),
  };
}

export const isAgency = async (env: Env, companyId: number) =>
  !!(await first(env, "SELECT 1 FROM signals WHERE company_id = ? AND type = ? LIMIT 1", companyId, AGENCY_SIGNAL));
