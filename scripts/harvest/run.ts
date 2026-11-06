/**
 * Daily store harvest (GitHub Actions, .github/workflows/harvest.yml). Two phases inside one time budget:
 *
 *   1. discover  today's 1/28 of the Tranco + CrUX top lists -> Shopify storefronts by DNS -> upsert into `stores`
 *   2. audit     the stores due longest (never-audited first): the real audit (collect + evaluate) on whole pages,
 *                plus the store's public /meta.json -> one UPDATE per store
 *
 * Polite by construction: robots.txt is obeyed for every URL (TightBucketBot, else *), bot opt-outs are honoured,
 * each store is read at most once per cycle, only public pages are fetched.
 *
 *   npx esbuild scripts/harvest/run.ts --bundle --platform=node --format=esm --outfile=OUT/harvest.mjs
 *   CF_ACCOUNT_ID=.. CF_API_TOKEN=.. D1_ID=.. node OUT/harvest.mjs --tranco top-1m.csv --crux crux.csv [--budget 400]
 *   flags: --budget SEC (total), --discover SEC (cap for phase 1), --concurrency N, --limit N, --dry (no writes)
 */
import fs from "node:fs";
import { Resolver } from "node:dns/promises";
import { collect, contactsFrom } from "../../worker/src/audit/runner";
import { evaluate } from "../../worker/src/audit/registry";
import { packFindings } from "../../worker/src/audit/store";
import { HttpError } from "../../worker/src/lib/http";
import { BRAND } from "../../worker/src/brand";
import { SLICES, isShopifyIp, mergeLists, sliceForDate, sliceOf, storeRow, type ShopMeta } from "../../worker/src/stores/harvest";
import { parseRobots, robotsAllows, type RobotsRules } from "../../worker/src/stores/robots";
import type { Env } from "../../worker/src/env";
import { D1Rest, type Stmt } from "./d1";
import { Pacer, plainFetch } from "./http";
import { domainSuffixes } from "../../worker/src/lib/privacy";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const flag = (k: string) => process.argv.includes(`--${k}`);
const T0 = Date.now();
const BUDGET = Number(arg("budget", "400")) * 1000;
const DISCOVER_CAP = Number(arg("discover", "150")) * 1000;
const CONC = Number(arg("concurrency", "20"));
const pacer = new Pacer(Number(arg("rps", "12")));   // requests per second to stores, shared (one Shopify edge)
const storeFetch = plainFetch(pacer);
const LIMIT = Number(arg("limit", "5000"));
const DRY = flag("dry");
const WRITE_CAP = Number(process.env.D1_WRITE_CAP || "15000"); // TB's share of D1's 100k writes/day is 20k; keep headroom
const left = () => BUDGET - (Date.now() - T0);
const log = (...a: unknown[]) => console.log(`[${((Date.now() - T0) / 1000).toFixed(0)}s]`, ...a);

const db = new D1Rest(process.env.CF_ACCOUNT_ID || "", process.env.D1_ID || "", process.env.CF_API_TOKEN || "");
const pending: Stmt[] = [];
async function write(s: Stmt, force = false) {
  if (DRY) return;
  pending.push(s);
  if (pending.length >= 50 || force) await flush();
}
async function flush() {
  if (DRY || !pending.length) return;
  if (db.rowsWritten >= WRITE_CAP) { log(`write cap ${WRITE_CAP} reached; dropping ${pending.length} statements`); pending.length = 0; return; }
  const batch = pending.splice(0, pending.length);
  await db.batch(batch);
}

// ---------------- opt-outs (one read) and the Worker-env shim the audit code expects ----------------
const optouts = new Set((await db.all<{ domain: string }>("SELECT domain FROM bot_optouts")).map((r) => r.domain.toLowerCase()));
// Addresses that unsubscribed, bounced or asked for deletion are never stored.
const emailOptouts = new Set((await db.all<{ email: string }>("SELECT lower(email) AS email FROM optouts")).map((r) => r.email));
const optedOut = (host: string) => domainSuffixes(host).some((d) => optouts.has(d));
const noRows = { first: async () => null, all: async () => ({ results: [] }), run: async () => ({}) };
const env = {
  SITE_URL: process.env.TB_SITE_URL || "https://0x.tightbucket.workers.dev",
  DB: {
    prepare: (sql: string) => ({
      bind: (...params: unknown[]) => {
        if (/FROM bot_optouts/i.test(sql)) {
          const hit = params.some((p) => optouts.has(String(p).toLowerCase()));
          return { ...noRows, first: async () => (hit ? { 1: 1 } : null) };
        }
        throw new Error(`harvest: unexpected query ${sql.slice(0, 60)}`);
      },
      ...noRows,
    }),
  },
} as unknown as Env;

// ---------------- robots.txt on every request the audit makes ----------------
const realFetch = globalThis.fetch;
const robots = new Map<string, Promise<RobotsRules | "blocked">>();
function rulesFor(origin: string): Promise<RobotsRules | "blocked"> {
  let p = robots.get(origin);
  if (!p) {
    p = (async () => {
      try {
        const r = await storeFetch(`${origin}/robots.txt`, { headers: { "user-agent": `Mozilla/5.0 (compatible; ${BRAND.botName}/1.0; +${env.SITE_URL}/bot)` }, signal: AbortSignal.timeout(10_000) });
        if (r.status >= 500) return "blocked"; // RFC 9309: unreachable robots.txt = assume complete disallow
        if (!r.ok) return { allow: [], disallow: [] }; // 4xx: no rules
        return parseRobots((await r.text()).slice(0, 500_000), BRAND.botName);
      } catch { return "blocked"; }
    })();
    robots.set(origin, p);
  }
  return p;
}
class RobotsBlocked extends Error {}
globalThis.fetch = (async (input: any, init?: any) => {
  const url = new URL(typeof input === "string" ? input : input.url);
  if (url.hostname === "cloudflare-dns.com" || url.hostname === "api.cloudflare.com") return realFetch(input, init);
  const rules = await rulesFor(url.origin);
  if (rules === "blocked" || !robotsAllows(rules, url.pathname + url.search)) throw new RobotsBlocked(`robots.txt disallows ${url.pathname}`);
  return storeFetch(input, init);
}) as typeof fetch;

// ---------------- phase 1: discover ----------------
const stats = { throttled: 0, slice: -1, hosts: 0, dnsChecked: 0, shopify: 0, upserts: 0, audited: 0, ok: 0, closed: 0, error: 0, optout: 0, robots: 0 };
async function discover() {
  const tranco = arg("tranco"), crux = arg("crux");
  if (!tranco || !crux || !fs.existsSync(tranco) || !fs.existsSync(crux)) { log("no lists given: skipping discovery"); return; }
  const slice = arg("slice") != null ? Number(arg("slice")) : sliceForDate(new Date());
  stats.slice = slice;
  const all = mergeLists(fs.readFileSync(tranco, "utf8").split("\n"), fs.readFileSync(crux, "utf8").split("\n"));
  const hosts = [...all.values()].filter((h) => sliceOf(h.host) === slice && !optedOut(h.host));
  stats.hosts = hosts.length;
  log(`discover: slice ${slice}/${SLICES}, ${hosts.length} of ${all.size} hosts`);
  const servers = ["1.1.1.1", "8.8.8.8", "9.9.9.9", "1.0.0.1", "8.8.4.4", "149.112.112.112"];
  const rs = servers.map((s) => { const r = new Resolver({ timeout: 2500, tries: 2 }); r.setServers([s]); return r; });
  const shop = async (h: string, r: Resolver) => { try { return (await r.resolve4(h)).some(isShopifyIp); } catch { return false; } };
  const deadline = T0 + DISCOVER_CAP;
  let i = 0;
  const found: typeof hosts = [];
  await Promise.all(Array.from({ length: 300 }, async () => {
    while (i < hosts.length && Date.now() < deadline) {
      const h = hosts[i++], r = rs[i % rs.length];
      stats.dnsChecked++;
      if (await shop(h.host, r) || await shop(`www.${h.host}`, r)) found.push(h);
    }
  }));
  stats.shopify = found.length;
  log(`discover: ${stats.dnsChecked} checked, ${found.length} Shopify`);
  for (const h of found) {
    await write({
      sql: `INSERT INTO stores (domain, rank, source) VALUES (?, ?, ?)
            ON CONFLICT(domain) DO UPDATE SET rank = excluded.rank, source = excluded.source
            WHERE stores.rank IS NOT excluded.rank OR stores.source IS NOT excluded.source`,
      params: [h.host, h.rank, h.source],
    });
    stats.upserts++;
  }
  await flush();
}

// ---------------- phase 2: audit ----------------
const FULL = { maxBytes: 6_000_000, rawBytes: 6_000_000, textChars: 6_000_000, timeoutMs: 15_000 };
async function shopMeta(domain: string): Promise<ShopMeta | null> {
  try {
    const r = await fetch(`https://${domain}/meta.json`, { headers: { "user-agent": `Mozilla/5.0 (compatible; ${BRAND.botName}/1.0; +${env.SITE_URL}/bot)` }, signal: AbortSignal.timeout(10_000) });
    if (!r.ok) return null;
    return JSON.parse((await r.text()).slice(0, 100_000));
  } catch { return null; }
}

const UPDATE = `UPDATE stores SET audited_at = datetime('now'), status = ?, errors = ?, error = ?, name = ?, country = ?, currency = ?,
  products = ?, niche = ?, about = ?, score = ?, checks_version = ?, fails = ?, hard_fails = ?, read_full = ?, findings_z = ?, contact_email = ?, contact_url = ?, credit = ?
  WHERE domain = ?`;
const blank = (status: string, errors: number, error: string | null, domain: string): Stmt =>
  ({ sql: UPDATE, params: [status, errors, error, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, domain] });

async function auditOne(domain: string, errors: number) {
  try {
    const throttledBefore = pacer.throttled;
    const run = (async () => {
      const meta = await shopMeta(domain);
      const ctx = await collect(env, new URL(`https://${domain}/`), "ecom", true, true, FULL);
      if (pacer.throttled > throttledBefore) throw new Error("returned HTTP 429 during this store: deferred"); // never store a half-read audit
      const r = evaluate(ctx);
      const row = storeRow(ctx, r, meta, contactsFrom(ctx).filter((c) => !emailOptouts.has(c.email.toLowerCase())));
      return { sql: UPDATE, params: [row.status, 0, null, row.name, row.country, row.currency, row.products, row.niche, row.about, row.score, row.checksVersion,
        row.fails, row.hardFails, row.readFull, await packFindings(row.findings), row.contactEmail, row.contactUrl, row.credit, domain] } as Stmt & { status?: string };
    })();
    const stmt = await Promise.race([run, new Promise<never>((_, rej) => setTimeout(() => rej(new Error("store took over 40 s")), 40_000))]);
    stats[(stmt.params![0] as "ok" | "closed")]++;
    await write(stmt);
  } catch (e) {
    const msg = String((e as Error)?.message ?? e).slice(0, 200);
    if (e instanceof HttpError && e.status === 403) { stats.optout++; await write(blank("optout", 0, null, domain)); }
    else if (e instanceof RobotsBlocked || /robots\.txt disallows/.test(msg)) { stats.robots++; await write(blank("robots", 0, msg, domain)); }
    else if (/HTTP 429|returned 429/.test(msg)) { stats.throttled++; } // Shopify asked us to slow down: untouched, first in line next run
    else { stats.error++; await write({ sql: `UPDATE stores SET audited_at = datetime('now'), status = 'error', errors = ?, error = ? WHERE domain = ?`, params: [errors + 1, msg, domain] }); }
  }
  stats.audited++;
}

async function auditPhase() {
  const due = await db.all<{ domain: string; errors: number }>(
    `SELECT domain, errors FROM stores
     WHERE (status IS NULL OR status NOT IN ('optout', 'robots') OR audited_at < datetime('now', '-30 days'))
       AND (errors < 3 OR audited_at < datetime('now', '-60 days'))
       AND (audited_at IS NULL OR audited_at < datetime('now', '-20 days'))
     ORDER BY audited_at IS NOT NULL, audited_at LIMIT ?`, LIMIT);
  log(`audit: ${due.length} stores due, ${(left() / 1000).toFixed(0)} s left`);
  let i = 0;
  await Promise.all(Array.from({ length: CONC }, async () => {
    while (i < due.length && left() > 45_000) { // stop starting stores 45 s before the end (each is capped at 40 s)
      const s = due[i++];
      if (optedOut(s.domain)) { stats.optout++; await write(blank("optout", 0, null, s.domain)); continue; }
      await auditOne(s.domain, s.errors);
    }
  }));
  await flush();
}

await discover();
await auditPhase();
const secs = (Date.now() - T0) / 1000;
const summary = [
  `### Store harvest ${new Date().toISOString().slice(0, 10)}${DRY ? " (dry run)" : ""}`,
  `- Discover: slice ${stats.slice}/${SLICES}, ${stats.dnsChecked}/${stats.hosts} hosts checked by DNS, ${stats.shopify} Shopify storefronts`,
  `- Audit: ${stats.audited} stores (${stats.ok} ok, ${stats.closed} password-protected, ${stats.robots} robots.txt, ${stats.optout} opted out, ${stats.error} errors, ${stats.throttled} deferred after HTTP 429)`,
  `- Pace: ended at ${pacer.rps.toFixed(1)} requests/s to stores, ${pacer.throttled} slow-down answers`,
  `- D1: ${db.rowsWritten} rows written, ${db.rowsRead} read, ${db.calls} API calls · ${secs.toFixed(0)} s`,
].join("\n");
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
process.exit(0);
