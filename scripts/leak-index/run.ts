/**
 * Monthly Shopify Leak Index edition (step 7). Runs as a step of the daily harvest workflow and does nothing when this
 * month's edition already exists (one D1 query), so a failed day 1 heals itself on day 2. Reads the harvested stores
 * over the D1 REST API (no Worker CPU), computes the edition with worker/src/growth/leakIndex.ts and stores it in
 * `leak_index`. The Worker renders it at /leak-index; the press posts it once per edition.
 *
 *   CF_ACCOUNT_ID=.. CF_API_TOKEN=.. D1_ID=.. node OUT/leak-index.mjs [--period 2026-11] [--force] [--dry]
 */
import fs from "node:fs";
import { unpackFindings } from "../../worker/src/audit/store";
import { CHECKS_VERSION } from "../../worker/src/audit/registry";
import { computeLeakIndex, MIN_SAMPLE, WINDOW_DAYS, type IndexStore, type LeakIndex } from "../../worker/src/growth/leakIndex";
import { D1Rest } from "../harvest/d1";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const flag = (k: string) => process.argv.includes(`--${k}`);
const say = (s: string) => { console.log(s); if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, s + "\n"); };

const period = arg("period", new Date().toISOString().slice(0, 7))!;
if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new Error(`bad --period ${period}`);
const db = new D1Rest(process.env.CF_ACCOUNT_ID || "", process.env.D1_ID || "", process.env.CF_API_TOKEN || "");

const dryOk = <T>(e: unknown): T[] => { if (flag("dry")) return []; throw e; };   // --dry works before migration 0017
const have = await db.all<{ period: string }>("SELECT period FROM leak_index WHERE period = ?", period).catch(dryOk<{ period: string }>);
if (have.length && !flag("force")) {
  say(`### Leak Index: the ${period} edition exists; nothing to do`);
  process.exit(0);
}

// Every live store audited with the current checks inside the window, paged by primary key (rows are ~1.5 KB).
const stores: IndexStore[] = [];
let from = "", to = "", after = "";
for (;;) {
  const rows = await db.all<{ domain: string; country: string | null; niche: string | null; score: number | null; inbox: number; audited_at: string; findings_z: string }>(
    `SELECT domain, country, niche, score, contact_email IS NOT NULL AS inbox, audited_at, findings_z FROM stores
     WHERE status = 'ok' AND checks_version = ? AND audited_at >= datetime('now', ?) AND findings_z IS NOT NULL AND domain > ?
     ORDER BY domain LIMIT 250`, CHECKS_VERSION, `-${WINDOW_DAYS} days`, after);
  for (const r of rows) {
    const f = await unpackFindings(r.findings_z);
    if (!f.length) continue;             // an unreadable row is left out, never counted as all-pass
    stores.push({ country: r.country, niche: r.niche, score: r.score, hasInbox: !!r.inbox,
      findings: f.map((x) => ({ checkId: x.checkId, pass: x.pass, severity: x.severity, metric: x.metric })) });
    if (!from || r.audited_at < from) from = r.audited_at;
    if (!to || r.audited_at > to) to = r.audited_at;
  }
  if (rows.length < 250) break;
  after = rows[rows.length - 1].domain;
}

if (stores.length < MIN_SAMPLE) {
  say(`### Leak Index: ${stores.length} stores in the window (need ${MIN_SAMPLE}); the ${period} edition waits`);
  process.exit(0);
}

const prevRow = await db.all<{ stats_json: string }>("SELECT stats_json FROM leak_index WHERE period < ? ORDER BY period DESC LIMIT 1", period).catch(dryOk<{ stats_json: string }>);
const prev = prevRow[0] ? (JSON.parse(prevRow[0].stats_json) as LeakIndex) : null;
const names = new Intl.DisplayNames(["en"], { type: "region" });
const edition = computeLeakIndex(stores, {
  period, checksVersion: CHECKS_VERSION, window: { from, to }, prev,
  countryName: (c) => { try { return names.of(c) ?? c; } catch { return c; } },
});

say(`### Leak Index ${period}: ${edition.index}% of ${edition.sample} stores (${edition.countries} countries), median score ${edition.score.median}`);
for (const c of edition.checks) say(`- ${c.failPct}% ${c.label} (${c.failed}/${c.judged})`);
if (flag("dry")) { fs.writeFileSync(arg("out", "leak-index.json")!, JSON.stringify(edition, null, 1)); process.exit(0); }
await db.batch([{ sql: "INSERT INTO leak_index (period, stats_json) VALUES (?, ?) ON CONFLICT(period) DO UPDATE SET stats_json = excluded.stats_json, created_at = datetime('now')",
  params: [period, JSON.stringify(edition)] }]);
say(`Stored. Page: ${(process.env.TB_SITE_URL || "").replace(/\/$/, "")}/leak-index/${period}`);
