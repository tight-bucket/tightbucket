import { PROVEN } from "../leakPhrase";
import { effectivePlan, type Member } from "../whop/entitlements";

/** TightBucket Leads: what each plan includes (playbook/TIGHTBUCKET-PROFIT-STRATEGY.md section 7).
 *  Leads: 100 evidence leads a month, one country and one niche. Leads Pro: 300 a month, several countries and niches,
 *  and 30-day exclusive claims on up to 25 stores. The legacy Agency plan keeps the top tier. A pack goes out weekly,
 *  so the weekly figure is the monthly one spread over four weeks; the monthly figure is the hard cap. */
export interface LeadsQuota { perMonth: number; perWeek: number; countries: number; niches: number; claims: number }
export const LEADS_QUOTA: Record<string, LeadsQuota> = {
  leads: { perMonth: 100, perWeek: 25, countries: 1, niches: 1, claims: 0 },
  leads_pro: { perMonth: 300, perWeek: 75, countries: 5, niches: 5, claims: 25 },
  agency: { perMonth: 300, perWeek: 75, countries: 5, niches: 5, claims: 25 },
};
export const leadsQuota = (m: Pick<Member, "plan" | "status"> | null): LeadsQuota | null => LEADS_QUOTA[effectivePlan(m)] ?? null;

export const CLAIM_DAYS = 30;
/** A store goes to at most this many workspaces in 30 days, so subscribers don't all write to the same shop. */
export const MAX_SHARED = 3;
/** Evidence older than this is not delivered: the harvest re-checks each store about every three months. */
export const FRESH_DAYS = 60;
/** Leads per pack-building run (each one unpacks one findings blob; Workers Free has 10 ms of CPU). */
export const PER_RUN = 25;
/** Stores ranked above this are household names with in-house teams: offered after everyone else. */
export const BIG_BRAND_RANK = 20_000;

/** What the agency fixes. Only checks proven at >= 95% precision can carry a lead (step 1, audit/precision.json), so a
 *  group with no proven check yet is not offered. */
export const SERVICES: { id: string; label: string; checks: string[] }[] = [
  { id: "email", label: "Email deliverability (DMARC, SPF)", checks: ["email.dmarc", "email.spf"] },
  { id: "seo", label: "Search and sharing (titles and descriptions, structured data, share images)", checks: ["seo.title_meta", "seo.structured_data", "ecom.product_schema", "social.og_image", "img.alt"] },
  { id: "cro", label: "Product page trust (returns, reviews, shipping, express checkout)", checks: ["ecom.returns", "ecom.reviews", "ecom.shipping_clarity", "ecom.payment_trust", "ecom.atc_cta"] },
];
export const offeredServices = (proven: Set<string> = PROVEN) => SERVICES.filter((s) => s.checks.some((c) => proven.has(c)));
export function leadChecks(services: string[], proven: Set<string> = PROVEN): string[] {
  return SERVICES.filter((s) => services.includes(s.id)).flatMap((s) => s.checks).filter((c) => proven.has(c));
}

/** Countries where the GDPR (EU and EEA) or the UK GDPR applies. Owner decision 2026-11-06 (option B): for these
 *  stores Leads shows no email address, only a link to contact them on their own site. Unknown country counts as
 *  in scope: when we can't tell, we take the careful side. */
export const GDPR = new Set(["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL",
  "PL", "PT", "RO", "SK", "SI", "ES", "SE", "IS", "LI", "NO", "GB"]);
export const showsInbox = (country: string | null | undefined) => !!country && /^[A-Z]{2}$/.test(country) && !GDPR.has(country);

/** The picker. Stores report their country on /meta.json; these are the ones the harvest sees most, then the rest A-Z. */
export const COUNTRIES: [string, string][] = [
  ["US", "United States"], ["GB", "United Kingdom"], ["CA", "Canada"], ["AU", "Australia"], ["IN", "India"], ["DE", "Germany"],
  ["NZ", "New Zealand"], ["IE", "Ireland"], ["FR", "France"], ["NL", "Netherlands"], ["ZA", "South Africa"], ["SG", "Singapore"],
  ["AE", "United Arab Emirates"], ["AT", "Austria"], ["BE", "Belgium"], ["BR", "Brazil"], ["CH", "Switzerland"], ["CN", "China"],
  ["DK", "Denmark"], ["ES", "Spain"], ["FI", "Finland"], ["HK", "Hong Kong"], ["ID", "Indonesia"], ["IL", "Israel"], ["IT", "Italy"],
  ["JP", "Japan"], ["KE", "Kenya"], ["KR", "South Korea"], ["MX", "Mexico"], ["MY", "Malaysia"], ["NG", "Nigeria"], ["NO", "Norway"],
  ["PH", "Philippines"], ["PK", "Pakistan"], ["PL", "Poland"], ["PT", "Portugal"], ["SA", "Saudi Arabia"], ["SE", "Sweden"],
  ["TH", "Thailand"], ["TR", "Turkey"], ["TW", "Taiwan"], ["VN", "Vietnam"],
];
export const countryName = (c: string | null | undefined) => COUNTRIES.find(([k]) => k === c)?.[1] ?? (c || "unknown");

/** ISO 8601 week, "2026-W45". */
export function isoWeek(d: Date): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = t.getUTCFullYear();
  const week = Math.ceil(((t.getTime() - Date.UTC(y, 0, 1)) / 86_400_000 + 1) / 7);
  return `${y}-W${String(week).padStart(2, "0")}`;
}
export const monthStart = (d: Date) => `${d.toISOString().slice(0, 7)}-01 00:00:00`;
