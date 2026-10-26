import type { Env } from "./env";
import { logError, meter, setSetting } from "./lib/db";
import { canBackground, flushMeter, reconcileWithCloudflare } from "./lib/quota";
import { pruneJobs, runJobs } from "./jobs";
import { processOutbox } from "./mail/outbox";
import { pollInbox } from "./mail/triage";
import { ownerDigest } from "./mail/digest";
import { processScheduledPosts } from "./social/linkedin";
import { pollAts } from "./sources/ats";
import { pollHn } from "./sources/hn";
import { pollFunding } from "./sources/funding";
import { pollCommunity } from "./sources/community";
import { recomputePriorities } from "./score";
import { buildDailyQueue } from "./outreach";
import { evaluateGates } from "./experiments";
import { buildDataReport } from "./growth/dataReport";
import { draftBenchmarkPages } from "./growth/pages";
import { weeklyContentDrafts } from "./growth/content";
import { enqueueJob } from "./jobs";
import { all } from "./lib/db";
import { retentionSweep } from "./lib/privacy";

const step = async (env: Env, name: string, fn: () => Promise<unknown>) => {
  try { const r = await fn(); console.log(`[cron] ${name}`, JSON.stringify(r ?? null)); return r; }
  catch (e) { await logError(env, `cron:${name}`, e); return null; }
};

/** One cron fires every minute; throughput is set by the quota governor (lib/quota.ts), not by the schedule.
 *  Free plan: 50 external subrequests per invocation, so each minute runs ONE kind of work (5-minute rotation):
 *    minutes 0,2,4 → job queue: ≤2 audits (≈15 fetches each incl. PSI, DNS, subpages) + Hunter       ≈ 32
 *    minute 1      → Gmail: 1 token + ≤15 sends; ≤2 LinkedIn posts                                     ≈ 19
 *    minute 3      → inbox 1 list + ≤6 × (metadata + draft + AI) ; every 30 min: Cloudflare analytics  ≈ 26
 *  Capacity: 1,728 audits/day and 4,320 sends/day, far above what the 20% budget and Gmail allow, so the
 *  pipeline always runs at the governor's limit ("full tilt") and never above it.
 *  An idle minute costs ~6 billed row reads and 0 writes. */
export async function scheduled(controller: ScheduledController, env: Env): Promise<void> {
  if (controller.cron === "0 4 * * *") {
    await daily(env);
    return flushMeter(env, true);
  }
  const minute = Math.floor(controller.scheduledTime / 60_000);
  const slot = minute % 5;
  if (slot === 0 || slot === 2 || slot === 4) {
    await step(env, "jobs", () => runJobs(env, 2));
  } else if (slot === 1) {
    await step(env, "outbox", () => processOutbox(env, 15));
    await step(env, "posts", () => processScheduledPosts(env));
  } else {
    await step(env, "inbox", () => pollInbox(env, 6));
    if (minute % 30 === 3) {
      await step(env, "quota", () => reconcileWithCloudflare(env));
      await setSetting(env, "last_cron_10", new Date(Math.floor(controller.scheduledTime / 1800_000) * 1800_000).toISOString());
    }
  }
  // Persist measured usage: right away when there's something worth recording, otherwise every 10 minutes.
  await flushMeter(env, meter.writes >= 50 || meter.neurons >= 10 || minute % 10 === 0);
}

async function daily(env: Env) {
  const now = new Date();
  await step(env, "quota", () => reconcileWithCloudflare(env));
  // Prospect discovery is background work: skipped on a day the governor says the budget is already spoken for.
  const bg = await canBackground(env, { d1w: 1500, d1r: 50_000 });
  if (bg.ok) {
    await step(env, "ats", () => pollAts(env, 15));
    await step(env, "hn", () => pollHn(env));
    await step(env, "funding", () => pollFunding(env));
    await step(env, "community", () => pollCommunity(env, 5));
  } else console.log("[cron] discovery paused:", bg.reason);
  await step(env, "priorities", () => recomputePriorities(env));
  await step(env, "gates", () => evaluateGates(env));
  await step(env, "queue", () => buildDailyQueue(env));
  await step(env, "monitors", () => scheduleMonitors(env));
  if (now.getUTCDay() === 1) await step(env, "content", () => weeklyContentDrafts(env));
  if (now.getUTCDate() === 1) {
    const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
    await step(env, "data_report", async () => { const s = await buildDataReport(env, prev); await draftBenchmarkPages(env, s); return s.sample; });
  }
  await step(env, "digest", () => ownerDigest(env));
  await step(env, "retention", () => retentionSweep(env));
  await step(env, "jobs_prune", () => pruneJobs(env));
  await setSetting(env, "last_cron_daily", new Date().toISOString());
}

/** Free members: monthly re-scan; Pro/Agency: weekly. Spread across the day by the job queue. */
async function scheduleMonitors(env: Env) {
  const due = await all<{ id: number }>(env, `SELECT mo.id FROM monitors mo JOIN members me ON me.id = mo.member_id
    WHERE mo.active = 1 AND (mo.last_run IS NULL OR mo.last_run < datetime('now', CASE WHEN me.plan IN ('pro','agency') AND me.status IN ('active','trialing','past_due') THEN '-7 days' ELSE '-30 days' END))
      AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.type = 'monitor' AND j.status IN ('pending','running') AND json_extract(j.payload_json,'$.monitorId') = mo.id)
    ORDER BY mo.last_run LIMIT 150`);
  for (const [i, m] of due.entries()) await enqueueJob(env, "monitor", { monitorId: m.id }, i * 60);
  // Shopify app Pro shops (billed by Shopify, not Whop): weekly.
  const shops = await all<{ shop: string }>(env, `SELECT shop FROM shopify_shops s WHERE plan = 'pro' AND uninstalled_at IS NULL AND domain IS NOT NULL
      AND (last_run IS NULL OR last_run < datetime('now','-7 days'))
      AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.type = 'shopify_monitor' AND j.status IN ('pending','running') AND json_extract(j.payload_json,'$.shop') = s.shop)
    LIMIT 100`);
  for (const [i, s] of shops.entries()) await enqueueJob(env, "shopify_monitor", { shop: s.shop }, (due.length + i) * 60);
  return due.length + shops.length;
}
