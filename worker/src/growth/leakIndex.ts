/**
 * The Shopify Leak Index (step 7 of playbook/TIGHTBUCKET-PROFIT-STRATEGY.md): a monthly, public, anonymised count of
 * what the store harvest found on live Shopify storefronts.
 *
 * Honesty rules, all enforced here rather than in copy:
 *  - Only checks proven at >= 95% precision (audit/precision.json) are published. An unmeasured fail rate is a guess.
 *  - Each check's rate is over the stores where that check could be judged (a check that returns null, e.g. a failed
 *    DNS lookup or no product page reached, leaves no finding and is not counted either way).
 *  - Only stores audited with the current checks version, inside a stated window, are counted. No store is named.
 *  - Every number on the page and in the press is in the stored edition (counts beside the percentages), so it can be
 *    checked and re-derived from the CSV.
 *
 * computeLeakIndex() is pure: scripts/leak-index/run.ts (an Actions step, no Worker CPU) reads the stores, calls it and
 * writes the edition to D1 `leak_index`. The Worker only renders stored editions.
 */
import type { Env } from "../env";
import { all, first } from "../lib/db";
import { escapeHtml } from "../lib/util";
import { HttpError, html, json } from "../lib/http";
import { layout } from "../render/layout";
import precision from "../audit/precision.json";

/** The problem each proven check finds, named as a store owner would say it (check titles name the good state). */
export const LEAK_LABEL: Record<string, string> = {
  "email.dmarc": "Email domain not protected by an enforced DMARC policy",
  "seo.title_meta": "Search snippet cut off, too short or missing (title or meta description)",
  "ecom.returns": "No returns window stated near the product",
  "ecom.product_schema": "No Product structured data on the product page",
  "social.og_image": "No preview image when the homepage is shared",
  "email.spf": "No valid SPF record (missing, duplicated or over 10 lookups)",
  "ecom.reviews": "No reviews or star rating on the product page",
  "seo.structured_data": "No valid structured data on the homepage",
};

/** What the leak costs, in one honest line (no invented percentages). */
export const LEAK_COST: Record<string, string> = {
  "email.dmarc": "Anyone can send mail as the store's domain; with no record at all, bulk mail can be rejected.",
  "seo.title_meta": "Search results show a cut or rewritten snippet instead of the store's own pitch.",
  "ecom.returns": "A first-time buyer can't see what happens if the product is wrong.",
  "ecom.product_schema": "Search engines can't read price, stock or rating from the product page.",
  "social.og_image": "Every shared link shows a blank or random image.",
  "email.spf": "Receiving servers can't tell which services may send as the domain.",
  "ecom.reviews": "No social proof where the buying decision is made.",
  "seo.structured_data": "Search engines get no machine-readable facts about the business.",
};

export const MIN_SAMPLE = 300;     // below this an edition is not published (the job waits for more audits)
export const MIN_GROUP = 40;       // a country or niche row needs this many stores
export const WINDOW_DAYS = 35;
/** DMARC tops nearly every country and niche and has its own section, so group rows name the most common leak after it. */
const GROUP_SKIP = "email.dmarc";     // one full harvest pass is 28 days; a little slack for skipped runs

/** One store as the job hands it over: findings reduced to what the index needs. */
export interface IndexStore {
  country: string | null;
  niche: string | null;
  score: number | null;
  hasInbox: boolean;
  findings: { checkId: string; pass: boolean; severity: string; metric: string }[];
}

export interface CheckRate { id: string; label: string; cost: string; judged: number; failed: number; failPct: number; precision: number; precisionCases: number }
export interface GroupRow { key: string; name: string; n: number; medianScore: number | null; index: number; topLeak: string | null; topLeakPct: number | null }
export interface LeakIndex {
  period: string;                 // "2026-11": the month the edition is published in
  built: string;                  // ISO time
  checksVersion: string;
  window: { from: string; to: string };   // first and last audit counted (UTC dates)
  sample: number;
  countries: number;
  index: number;                  // % of stores with >= 1 proven leak of medium or high severity
  indexCount: number;
  anyLeakPct: number;             // % with >= 1 proven leak of any severity
  anyLeakCount: number;
  medianLeaks: number;            // proven leaks per store, median
  score: { median: number | null; p25: number | null; p75: number | null };
  checks: CheckRate[];            // proven checks only, highest fail rate first
  dmarc: { judged: number; noRecord: number; monitorOnly: number; broken: number; enforcing: number };
  inboxPct: number;               // % publishing a generic contact inbox on their own domain
  byCountry: GroupRow[];
  byNiche: GroupRow[];
  precisionDate: string;
  prev: { period: string; index: number; sample: number; checks: Record<string, number> } | null;
}

const pct = (a: number, b: number) => (b ? Math.round((100 * a) / b) : 0);
function quantile(sorted: number[], q: number): number | null {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return Math.round(sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo));
}
const median = (xs: number[]) => quantile([...xs].sort((a, b) => a - b), 0.5);

type Precision = { date: string; proven: string[]; checks: Record<string, { full: { judged: number; precision: number } }> };

export function computeLeakIndex(stores: IndexStore[], o: {
  period: string; checksVersion: string; window: { from: string; to: string };
  prev?: LeakIndex | null; built?: string; precision?: Precision;
  countryName?: (code: string) => string;
}): LeakIndex {
  const prec = (o.precision ?? (precision as unknown as Precision));
  const proven = new Set(prec.proven);
  const judged = new Map<string, number>(), failed = new Map<string, number>();
  const dm = { judged: 0, noRecord: 0, monitorOnly: 0, broken: 0, enforcing: 0 };
  let indexCount = 0, anyCount = 0, inbox = 0;
  const leaksPer: number[] = [], scores: number[] = [];
  const groups = { country: new Map<string, IndexStore[]>(), niche: new Map<string, IndexStore[]>() };
  const hard = (s: IndexStore) => s.findings.some((f) => proven.has(f.checkId) && !f.pass && f.severity !== "low");

  for (const s of stores) {
    let n = 0;
    for (const f of s.findings) {
      if (!proven.has(f.checkId)) continue;
      judged.set(f.checkId, (judged.get(f.checkId) ?? 0) + 1);
      if (!f.pass) { failed.set(f.checkId, (failed.get(f.checkId) ?? 0) + 1); n++; }
      if (f.checkId === "email.dmarc") {
        dm.judged++;
        if (f.pass) dm.enforcing++;
        else if (/no DMARC record/i.test(f.metric)) dm.noRecord++;
        else if (/p=none/i.test(f.metric)) dm.monitorOnly++;
        else dm.broken++;      // several records, or a record without a valid p=
      }
    }
    leaksPer.push(n);
    if (n) anyCount++;
    if (hard(s)) indexCount++;
    if (s.hasInbox) inbox++;
    if (typeof s.score === "number") scores.push(s.score);
    if (s.country) (groups.country.get(s.country) ?? groups.country.set(s.country, []).get(s.country)!).push(s);
    if (s.niche && s.niche !== "other") (groups.niche.get(s.niche) ?? groups.niche.set(s.niche, []).get(s.niche)!).push(s);
  }

  const checks: CheckRate[] = [...judged.entries()]
    .filter(([, n]) => n >= 20)
    .map(([id, n]) => {
      const f = failed.get(id) ?? 0;
      const p = prec.checks[id]?.full;
      return { id, label: LEAK_LABEL[id] ?? id, cost: LEAK_COST[id] ?? "", judged: n, failed: f, failPct: pct(f, n), precision: p?.precision ?? 0, precisionCases: p?.judged ?? 0 };
    })
    .sort((a, b) => b.failPct - a.failPct || b.judged - a.judged);

  const group = (m: Map<string, IndexStore[]>, name: (k: string) => string): GroupRow[] =>
    [...m.entries()].filter(([, ss]) => ss.length >= MIN_GROUP).map(([key, ss]) => {
      const counts = new Map<string, number>();
      for (const s of ss) for (const f of s.findings) if (proven.has(f.checkId) && f.checkId !== GROUP_SKIP && !f.pass) counts.set(f.checkId, (counts.get(f.checkId) ?? 0) + 1);
      const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
      const topJudged = top ? ss.filter((s) => s.findings.some((f) => f.checkId === top[0])).length : 0;
      return {
        key, name: name(key), n: ss.length,
        medianScore: median(ss.map((s) => s.score).filter((x): x is number => typeof x === "number")),
        index: pct(ss.filter(hard).length, ss.length),
        topLeak: top ? top[0] : null, topLeakPct: top ? pct(top[1], topJudged) : null,
      };
    }).sort((a, b) => b.n - a.n).slice(0, 10);

  const sortedScores = [...scores].sort((a, b) => a - b);
  const prev = o.prev ? { period: o.prev.period, index: o.prev.index, sample: o.prev.sample, checks: Object.fromEntries(o.prev.checks.map((c) => [c.id, c.failPct])) } : null;
  return {
    period: o.period, built: o.built ?? new Date().toISOString(), checksVersion: o.checksVersion, window: o.window,
    sample: stores.length, countries: groups.country.size,
    index: pct(indexCount, stores.length), indexCount,
    anyLeakPct: pct(anyCount, stores.length), anyLeakCount: anyCount,
    medianLeaks: median(leaksPer) ?? 0,
    score: { median: quantile(sortedScores, 0.5), p25: quantile(sortedScores, 0.25), p75: quantile(sortedScores, 0.75) },
    checks, dmarc: dm, inboxPct: pct(inbox, stores.length),
    byCountry: group(groups.country, o.countryName ?? ((k) => k)),
    byNiche: group(groups.niche, (k) => k.charAt(0).toUpperCase() + k.slice(1)),
    precisionDate: prec.date, prev,
  };
}

// ---------- rendering (Worker) ----------

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const monthName = (period: string) =>
  new Date(`${period}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const day = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const windowText = (w: LeakIndex["window"]) => (w.from.slice(0, 10) === w.to.slice(0, 10) ? `on ${day(w.from)}` : `between ${day(w.from)} and ${day(w.to)}`);
const n = (x: number) => x.toLocaleString("en-US");

export async function loadEdition(env: Env, period?: string): Promise<LeakIndex | null> {
  const row = period
    ? await first<{ stats_json: string }>(env, "SELECT stats_json FROM leak_index WHERE period = ?", period)
    : await first<{ stats_json: string }>(env, "SELECT stats_json FROM leak_index ORDER BY period DESC LIMIT 1");
  if (!row) return null;
  try { return JSON.parse(row.stats_json) as LeakIndex; } catch { return null; }
}

export function leakIndexCsv(d: LeakIndex): string {
  const q = (s: unknown) => `"${String(s ?? "").replace(/"/g, '""')}"`;
  const rows = [["section", "key", "label", "stores_judged", "stores_failing", "fail_pct", "check_precision"].join(",")];
  rows.push(["summary", "leak_index", q("Stores with at least one proven medium or high severity leak"), d.sample, d.indexCount, d.index, ""].join(","));
  rows.push(["summary", "any_leak", q("Stores with at least one proven leak of any severity"), d.sample, d.anyLeakCount, d.anyLeakPct, ""].join(","));
  for (const c of d.checks) rows.push(["check", c.id, q(c.label), c.judged, c.failed, c.failPct, c.precision].join(","));
  const dm = d.dmarc;
  for (const [k, v, label] of [["no_record", dm.noRecord, "No DMARC record"], ["monitor_only", dm.monitorOnly, "DMARC p=none (monitoring only)"], ["broken", dm.broken, "Several DMARC records or no valid policy"], ["enforcing", dm.enforcing, "DMARC p=quarantine or p=reject"]] as const)
    rows.push(["dmarc", k, q(label), dm.judged, v, pct(v, dm.judged), ""].join(","));
  for (const g of d.byCountry) rows.push(["country", g.key, q(g.name), g.n, "", g.index, ""].join(","));
  for (const g of d.byNiche) rows.push(["niche", g.key, q(g.name), g.n, "", g.index, ""].join(","));
  return rows.join("\n") + "\n";
}

function delta(now: number, before: number | undefined): string {
  if (before == null) return "";
  const dd = now - before;
  return dd === 0 ? `<span class="muted"> (no change)</span>` : `<span class="muted"> (${dd > 0 ? "+" : "−"}${Math.abs(dd)} pts)</span>`;
}

export function renderLeakIndex(env: Env, d: LeakIndex, editions: string[], latest: boolean): string {
  const site = env.SITE_URL;
  const title = `Shopify Leak Index, ${monthName(d.period)}`;
  const canonical = `${site}/leak-index/${d.period}`;
  const desc = `${d.index}% of ${n(d.sample)} live Shopify stores carry at least one proven medium or high severity leak. Fail rates for ${d.checks.length} checks measured at 95%+ precision, ${monthName(d.period)}.`;
  const p = d.prev;
  const checkRows = d.checks.map((c) => `<tr><td><b>${escapeHtml(c.label)}</b><br><span class="small muted">${escapeHtml(c.cost)}</span></td><td align="right"><b>${c.failPct}%</b>${delta(c.failPct, p?.checks[c.id])}</td><td align="right" class="muted">${n(c.failed)} of ${n(c.judged)}</td><td align="right" class="muted">${Math.round(c.precision * 100)}% (${c.precisionCases})</td></tr>`).join("");
  const label = (id: string | null) => (id ? LEAK_LABEL[id] ?? id : "n/a");
  const groupRows = (gs: GroupRow[]) => gs.map((g) => `<tr><td>${escapeHtml(g.name)}</td><td align="right">${n(g.n)}</td><td align="right">${g.medianScore ?? "n/a"}</td><td align="right"><b>${g.index}%</b></td><td>${escapeHtml(label(g.topLeak))}${g.topLeakPct != null ? ` <span class="muted">(${g.topLeakPct}%)</span>` : ""}</td></tr>`).join("");
  const dm = d.dmarc;
  const ld = {
    "@context": "https://schema.org", "@type": "Dataset", name: title, description: desc, url: canonical,
    temporalCoverage: `${d.window.from.slice(0, 10)}/${d.window.to.slice(0, 10)}`, license: "https://creativecommons.org/licenses/by/4.0/",
    isAccessibleForFree: true, creator: { "@type": "Organization", name: "TightBucket", url: site },
    variableMeasured: d.checks.map((c) => c.label),
    distribution: [{ "@type": "DataDownload", encodingFormat: "text/csv", contentUrl: `${site}/leak-index/${d.period}.csv` },
      { "@type": "DataDownload", encodingFormat: "application/json", contentUrl: `${site}/leak-index/${d.period}.json` }],
  };
  const others = editions.filter((e) => e !== d.period);
  const body = `<div class="card">
<p class="small muted">${latest ? "Latest edition" : "Edition"} · ${escapeHtml(monthName(d.period))} · published monthly</p>
<h1>${escapeHtml(title)}</h1>
<p style="font-size:1.25em"><b>${d.index}%</b> of the ${n(d.sample)} live Shopify stores we audited ${windowText(d.window)} carry at least one proven leak of medium or high severity${p ? delta(d.index, p.index) : ""}.</p>
<p>${d.anyLeakPct}% have at least one proven leak of any size, and the median store has ${d.medianLeaks}. The median Bucket Score is <b>${d.score.median ?? "n/a"}/100</b> (middle half ${d.score.p25 ?? "n/a"} to ${d.score.p75 ?? "n/a"}). The stores are in ${d.countries} countries; ${d.inboxPct}% publish a contact inbox on their own domain.</p>
<p class="small muted">Only checks whose failures we re-judged at 95% precision or better are counted (last measured ${escapeHtml(day(d.precisionDate))}). Each rate is out of the stores where that check could be judged. No store is named.</p>
</div>
<div class="card"><h2>The leaks, most common first</h2>
<table><tr><th align="left">Leak</th><th align="right">Stores</th><th align="right">Count</th><th align="right">Check precision</th></tr>${checkRows}</table>
${p ? `<p class="small muted">Changes are against the ${escapeHtml(monthName(p.period))} edition (${n(p.sample)} stores).</p>` : ""}</div>
<div class="card"><h2>Email authentication in detail</h2>
<p>Of ${n(dm.judged)} store domains with a DMARC answer: <b>${pct(dm.noRecord, dm.judged)}%</b> have no DMARC record at all (${n(dm.noRecord)}), ${pct(dm.monitorOnly, dm.judged)}% publish <code>p=none</code>, which monitors but stops nothing (${n(dm.monitorOnly)}), ${pct(dm.broken, dm.judged)}% have several records or no valid policy (${n(dm.broken)}), and ${pct(dm.enforcing, dm.judged)}% enforce <code>quarantine</code> or <code>reject</code> (${n(dm.enforcing)}).</p>
<p class="small muted">Gmail and Yahoo (since February 2024) and Microsoft (since May 2025) require a DMARC record, <code>p=none</code> included, from anyone sending 5,000 or more emails a day. <a href="/dmarc-checker">Check a domain's DMARC free</a>.</p></div>
${d.byCountry.length ? `<div class="card"><h2>By country</h2><p class="small muted">Countries with at least ${MIN_GROUP} stores. Country is the one the store declares to Shopify.</p>
<table><tr><th align="left">Country</th><th align="right">Stores</th><th align="right">Median score</th><th align="right">Leak Index</th><th align="left">Most common leak after DMARC</th></tr>${groupRows(d.byCountry)}</table></div>` : ""}
${d.byNiche.length ? `<div class="card"><h2>By niche</h2><p class="small muted">Niches with at least ${MIN_GROUP} stores, guessed from each store's own title and description.</p>
<table><tr><th align="left">Niche</th><th align="right">Stores</th><th align="right">Median score</th><th align="right">Leak Index</th><th align="left">Most common leak after DMARC</th></tr>${groupRows(d.byNiche)}</table></div>` : ""}
<div class="card"><h2>How it's made</h2>
<p>The stores come from two public lists of the most visited sites, the Tranco top 1M and Chrome's real-user CrUX top 1M. A site counts as a Shopify store when its domain points at Shopify's storefront network and the storefront answers. Each store's homepage, a product page and its DNS are read once, the way a visitor and a mail server see them, honouring robots.txt and bot opt-outs. Password-protected and unreachable stores are left out. Checks version <code>${escapeHtml(d.checksVersion)}</code>.</p>
<p>These are well-visited stores, not all of Shopify, so the rates describe established stores. <a href="/methodology#precision">How we measured each check's precision</a>.</p>
<p><b>Use the data:</b> <a href="/leak-index/${d.period}.csv">CSV</a> · <a href="/leak-index/${d.period}.json">JSON</a>. Free to reuse under CC BY 4.0 with a link to this page.</p>
${others.length ? `<p class="small">Other editions: ${others.map((e) => `<a href="/leak-index/${e}">${escapeHtml(monthName(e))}</a>`).join(" · ")}</p>` : ""}
</div>
<div class="card"><h2>Is your store in the ${d.index}%?</h2>
<p>Run the same checks on your own store in about 20 seconds, free and without signing up.</p>
<p><a class="btn" href="/store-audit">Check your store free</a> <a class="btn alt" href="/leads">Agencies: get stores with these leaks as leads</a></p></div>`;
  return layout(env, {
    title, description: desc, body, canonical, ogImage: `${site}/og/leak-index.png`,
    extraHead: `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, "\\u003c")}</script>`,
  });
}

/** GET /leak-index, /leak-index/:period, /leak-index/:period.csv, /leak-index/:period.json */
export async function leakIndexRoute(env: Env, param?: string): Promise<Response> {
  const m = param ? /^(\d{4}-\d{2})(?:\.(csv|json))?$/.exec(param) : null;
  if (param && (!m || !PERIOD_RE.test(m[1]))) throw new HttpError(404, "Not found");
  const d = await loadEdition(env, m?.[1]);
  const cache = { "cache-control": "public, max-age=3600" };
  if (!d) {
    if (param) throw new HttpError(404, "No edition for that month");
    return html(layout(env, { title: "Shopify Leak Index", description: "A monthly count of proven leaks on live Shopify stores.", noindex: true,
      body: `<div class="card"><h1>Shopify Leak Index</h1><p>The first edition is being counted. <a href="/store-audit">Check your own store free</a> meanwhile.</p></div>` }), 200);
  }
  if (m?.[2] === "csv") return new Response(leakIndexCsv(d), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `inline; filename="shopify-leak-index-${d.period}.csv"`, ...cache } });
  if (m?.[2] === "json") return json(d, 200, { ...cache, "access-control-allow-origin": "*" });
  const eds = (await all<{ period: string }>(env, "SELECT period FROM leak_index ORDER BY period DESC LIMIT 36")).map((r) => r.period);
  return html(renderLeakIndex(env, d, eds, !param), 200, cache);
}

/** GET /api/leak-index: the latest edition, for the press and anyone embedding it. */
export async function apiLeakIndex(env: Env): Promise<Response> {
  const d = await loadEdition(env);
  if (!d) return json({ ok: false, error: "no edition yet" }, 404);
  return json({ ok: true, url: `${env.SITE_URL}/leak-index/${d.period}`, edition: d }, 200, { "cache-control": "public, max-age=900", "access-control-allow-origin": "*" });
}

export async function leakIndexSitemapUrls(env: Env): Promise<string> {
  const rows = await all<{ period: string; created_at: string }>(env, "SELECT period, created_at FROM leak_index ORDER BY period DESC LIMIT 36").catch(() => []);
  return rows.map((r) => `<url><loc>${env.SITE_URL}/leak-index/${r.period}</loc><lastmod>${String(r.created_at).slice(0, 10)}</lastmod></url>`).join("");
}
