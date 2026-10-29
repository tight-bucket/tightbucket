import type { Env } from "../env";
import { first, meter, run } from "./db";

/** Quota governor: keeps TightBucket at ≤ 20% of every Cloudflare free-plan daily quota while running flat out.
 *
 *  - Measures: every D1 call reports its billed rows (lib/db.ts meter); every Workers AI call reports neurons (llm.ts).
 *    Deltas are flushed to the one-row-per-day `quota_daily` table rarely (see the flush policy below).
 *  - Cross-checks: every 30 min the cron reads Cloudflare's own analytics (read-only token) for this Worker, this
 *    database and the account's AI usage. The governor always uses the HIGHER of "measured" and "reported".
 *  - Paces: background work (prospect audits, enrichment, outreach building, content) may use 70% of each budget,
 *    released gradually across the UTC day so work runs continuously instead of burning out at 01:00.
 *    The remaining 30% is headroom for visitors and customers. Paying members are never refused (their plan caps
 *    bound them). Free/anonymous features degrade (cached results, template text) instead of failing.
 *  Quotas reset at 00:00 UTC. */
export const FREE_DAILY = { d1r: 5_000_000, d1w: 100_000, ai: 10_000, req: 100_000 } as const;
export type Metric = keyof typeof FREE_DAILY;
export const SHARE = 0.2;
export const BUDGET: Record<Metric, number> = {
  d1r: FREE_DAILY.d1r * SHARE, d1w: FREE_DAILY.d1w * SHARE, ai: FREE_DAILY.ai * SHARE, req: FREE_DAILY.req * SHARE,
};
const BG_SHARE = 0.7;

export const utcDay = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);
/** Fraction of the UTC day that has passed, plus a one-hour head start. */
const pace = (t = Date.now()) => Math.min(1, (t - Date.parse(`${utcDay(t)}T00:00:00Z`)) / 86_400_000 + 1 / 24);

let cache: { day: string; at: number; own: Partial<Record<Metric, number>>; cf: Partial<Record<Metric, number>> } = { day: "", at: 0, own: {}, cf: {} };
let lastFlush = Date.now();

/** Flush policy. The flush is itself a billed write, so it must stay rare: a counter that was saved every minute
 *  (because idle cron ticks always have a few reads, and each save added a write to be saved next time) used to
 *  cost ~1,440 writes/day: three quarters of all of TightBucket's writes. Now:
 *    - big deltas (≥ 25 writes, ≥ 10 neurons, ≥ 20k reads) are saved at once, so isolate eviction can't lose them;
 *    - pending writes/neurons are saved after 10 minutes; reads-only (idle ticks) after 30 minutes;
 *    - every 30 minutes the cron saves the meter and Cloudflare's numbers and the heartbeat in ONE statement;
 *    - the save pre-counts its own row write (+1) instead of re-queueing it, so an idle meter really goes idle. */
const FLUSH_WRITES_MS = 10 * 60_000;
const FLUSH_READS_MS = 30 * 60_000;
type Delta = { d1r: number; d1w: number; ai: number };
const pending = (): Delta => ({ d1r: meter.reads, d1w: meter.writes, ai: Math.round(meter.neurons * 100) / 100 });
const empty = (d: Delta) => !d.d1r && !d.d1w && !d.ai;
const worthFlushing = (d: Delta, now = Date.now()) =>
  d.d1w >= 25 || d.d1r >= 20_000 || d.ai >= 10 || now - lastFlush >= (d.d1w > 0 || d.ai > 0 ? FLUSH_WRITES_MS : FLUSH_READS_MS);

/** One upsert of today's row: own deltas (+1 for this write), optionally Cloudflare's absolute numbers and the
 *  cron heartbeat. Deltas are claimed before awaiting (no double count) and given back if the write fails. */
async function persist(env: Env, d: Delta, extra: { cf?: Partial<Record<Metric, number>>; beat?: boolean } = {}): Promise<boolean> {
  meter.reads -= d.d1r; meter.writes -= d.d1w; meter.neurons -= d.ai;
  lastFlush = Date.now();
  const day = utcDay();
  const own = { d1r: d.d1r, d1w: d.d1w + 1, ai: d.ai };
  const cf = extra.cf;
  try {
    const r = await run(env, `INSERT INTO quota_daily (day, d1r, d1w, ai${cf ? ", cf_d1r, cf_d1w, cf_ai, cf_req, cf_at" : ""}${extra.beat ? ", beat" : ""})
      VALUES (?, ?, ?, ?${cf ? ", ?, ?, ?, ?, datetime('now')" : ""}${extra.beat ? ", datetime('now')" : ""})
      ON CONFLICT(day) DO UPDATE SET d1r = d1r + excluded.d1r, d1w = d1w + excluded.d1w, ai = ai + excluded.ai${cf
        ? ", cf_d1r = excluded.cf_d1r, cf_d1w = excluded.cf_d1w, cf_ai = excluded.cf_ai, cf_req = excluded.cf_req, cf_at = excluded.cf_at" : ""}${
        extra.beat ? ", beat = excluded.beat" : ""}`,
      day, own.d1r, own.d1w, own.ai, ...(cf ? [cf.d1r ?? 0, cf.d1w ?? 0, cf.ai ?? 0, cf.req ?? 0] : []));
    // run() metered this statement; it is already in `own` (+1), so take it back out of the live meter.
    meter.writes -= Number(r.meta?.rows_written ?? 0) || 0;
    meter.reads -= Number(r.meta?.rows_read ?? 0) || 0;
    if (cache.day === day) {
      for (const [m, v] of Object.entries(own) as [Metric, number][]) cache.own[m] = (cache.own[m] ?? 0) + v;
      if (cf) cache.cf = { ...cf };
    } else cache.at = 0;
    return true;
  } catch (e) {
    meter.reads += d.d1r; meter.writes += d.d1w; meter.neurons += d.ai; // keep it for the next try
    console.warn("quota flush failed", String(e));
    return false;
  }
}

/** Persist the isolate's unflushed usage when it's worth a billed write (or when forced). */
export async function flushMeter(env: Env, force = false, opts: { beat?: boolean } = {}): Promise<void> {
  const d = pending();
  if (!opts.beat && empty(d)) return;
  if (!force && !worthFlushing(d)) return;
  await persist(env, d, opts);
}

/** Today's usage per metric: max(measured, Cloudflare-reported), including unflushed deltas. */
export async function usage(env: Env): Promise<Record<Metric, number>> {
  const day = utcDay();
  if (cache.day !== day || Date.now() - cache.at > 30_000) {
    const r = await first<any>(env, "SELECT d1r, d1w, ai, cf_d1r, cf_d1w, cf_ai, cf_req FROM quota_daily WHERE day = ?", day);
    cache = {
      day, at: Date.now(),
      own: { d1r: r?.d1r ?? 0, d1w: r?.d1w ?? 0, ai: r?.ai ?? 0 },
      cf: { d1r: r?.cf_d1r ?? 0, d1w: r?.cf_d1w ?? 0, ai: r?.cf_ai ?? 0, req: r?.cf_req ?? 0 },
    };
  }
  const live = { d1r: meter.reads, d1w: meter.writes, ai: meter.neurons, req: 0 };
  const out = {} as Record<Metric, number>;
  for (const m of Object.keys(FREE_DAILY) as Metric[]) out[m] = Math.max((cache.own[m] ?? 0) + live[m], cache.cf[m] ?? 0);
  return out;
}

export type Need = Partial<Record<Metric, number>>;
/** May background work that needs roughly `need` start now? */
export async function canBackground(env: Env, need: Need = { d1w: 50 }): Promise<{ ok: boolean; reason?: string }> {
  const u = await usage(env);
  const p = pace();
  for (const m of Object.keys(FREE_DAILY) as Metric[]) {
    const allowance = BUDGET[m] * BG_SHARE * p;
    if (u[m] + (need[m] ?? 0) > allowance) return { ok: false, reason: `${m} at ${Math.round((u[m] / FREE_DAILY[m]) * 1000) / 10}% of the free quota (background paced to ${Math.round(allowance)})` };
  }
  return { ok: true };
}

/** May a visitor/free-tier action that needs `need` run at full quality? (Paying members: always allowed.) */
export async function canInteractive(env: Env, need: Need = {}): Promise<boolean> {
  const u = await usage(env);
  return (Object.keys(FREE_DAILY) as Metric[]).every((m) => u[m] + (need[m] ?? 0) <= BUDGET[m]);
}

/** Workers AI: interactive features may use the whole AI budget, background features half of it (paced). */
export async function canUseAi(env: Env, estNeurons: number, priority: "interactive" | "background"): Promise<boolean> {
  const u = await usage(env);
  const cap = priority === "interactive" ? BUDGET.ai : BUDGET.ai * 0.5 * pace();
  return u.ai + estNeurons <= cap;
}

/** Pull Cloudflare's own numbers for today (this Worker, this database, account AI). Needs CF_ANALYTICS_TOKEN
 *  (read-only "Account Analytics: Read"). One subrequest; stores absolute values as cf_* metrics. */
export async function reconcileWithCloudflare(env: Env): Promise<Partial<Record<Metric, number>> | null> {
  if (!env.CF_ANALYTICS_TOKEN || !env.CF_ACCOUNT_ID) return null;
  const day = utcDay();
  const query = `query($a:String!,$d:Date!,$s:String!,$db:String!){viewer{accounts(filter:{accountTag:$a}){
    w:workersInvocationsAdaptive(limit:1,filter:{date:$d,scriptName:$s}){sum{requests}}
    d:d1AnalyticsAdaptiveGroups(limit:1,filter:{date:$d,databaseId:$db}){sum{rowsRead rowsWritten}}
    ai:aiInferenceAdaptiveGroups(limit:1,filter:{date:$d}){sum{totalNeurons}}}}}`;
  const res = await fetch("https://api.cloudflare.com/client/v4/graphql", {
    method: "POST",
    headers: { authorization: `Bearer ${env.CF_ANALYTICS_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ query, variables: { a: env.CF_ACCOUNT_ID, d: day, s: env.WORKER_NAME || "0x", db: env.D1_DATABASE_ID || "" } }),
    signal: AbortSignal.timeout(10_000),
  });
  const j: any = await res.json().catch(() => null);
  const acct = j?.data?.viewer?.accounts?.[0];
  if (!res.ok || !acct || j?.errors?.length) throw new Error(`Cloudflare analytics ${res.status}: ${j?.errors?.[0]?.message ?? "no data"}`);
  const vals: Partial<Record<Metric, number>> = {
    req: Number(acct.w?.[0]?.sum?.requests ?? 0),
    d1r: Number(acct.d?.[0]?.sum?.rowsRead ?? 0),
    d1w: Number(acct.d?.[0]?.sum?.rowsWritten ?? 0),
    ai: Number(acct.ai?.[0]?.sum?.totalNeurons ?? 0),
  };
  // One statement: Cloudflare's numbers + the meter's pending deltas + the cron heartbeat.
  await persist(env, pending(), { cf: vals, beat: true });
  return vals;
}

/** For the cockpit: usage vs. the 20% budget and vs. the full free quota. */
export async function quotaReport(env: Env) {
  const u = await usage(env);
  return (Object.keys(FREE_DAILY) as Metric[]).map((m) => ({
    metric: m,
    label: { d1r: "D1 rows read", d1w: "D1 rows written", ai: "Workers AI neurons", req: "Worker requests" }[m],
    used: Math.round(u[m]),
    budget: BUDGET[m],
    freeQuota: FREE_DAILY[m],
    pctOfQuota: Math.round((u[m] / FREE_DAILY[m]) * 1000) / 10,
    measuredBy: (cache.cf[m] ?? 0) > 0 && (cache.cf[m] ?? 0) >= (cache.own[m] ?? 0) ? "cloudflare" : "meter",
  }));
}

/** Tests only: forget cached usage and unflushed counts. */
export function _resetQuotaState() {
  cache = { day: "", at: 0, own: {}, cf: {} };
  meter.reads = 0; meter.writes = 0; meter.neurons = 0;
  lastFlush = Date.now();
}
