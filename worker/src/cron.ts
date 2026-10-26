import type { Env } from "./env";
import { logError, setSetting } from "./lib/db";
import { runJobs } from "./jobs";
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

/** Free plan: 50 external subrequests per invocation. The 5-minute cron alternates two slots so no run comes close:
 *   even slot → job queue: ≤2 audits (≈15 fetches each incl. PSI, DNS, subpages, LLM fallback) + Hunter ≈ 32
 *   odd slot  → Gmail: 1 token + ≤15 sends, inbox 1 list + ≤6 × (metadata + draft + LLM fallback), ≤2 LinkedIn posts ≈ 37
 *  Each slot still runs every 10 minutes: 288 audit slots/day, 2,160 send slots/day (Gmail caps us at ~400 anyway). */
export async function scheduled(controller: ScheduledController, env: Env): Promise<void> {
  if (controller.cron === "0 4 * * *") return daily(env);
  const slot = Math.floor(controller.scheduledTime / 300_000) % 2;
  if (slot === 0) {
    await step(env, "jobs", () => runJobs(env, 2));
  } else {
    await step(env, "outbox", () => processOutbox(env, 15));
    await step(env, "inbox", () => pollInbox(env, 6));
    await step(env, "posts", () => processScheduledPosts(env));
  }
  await setSetting(env, "last_cron_10", new Date().toISOString());
}

async function daily(env: Env) {
  const now = new Date();
  await step(env, "ats", () => pollAts(env, 15));
  await step(env, "hn", () => pollHn(env));
  await step(env, "funding", () => pollFunding(env));
  await step(env, "community", () => pollCommunity(env, 5));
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
