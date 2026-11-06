import type { Env } from "./env";
import { warmSweep } from "./leads/warm";
import { discoverAgencies } from "./growth/agencies";
import { logError, setSetting } from "./lib/db";
import { canBackground, flushMeter, reconcileWithCloudflare } from "./lib/quota";
import { pruneJobs, runJobs } from "./jobs";
import { processOutbox } from "./mail/outbox";
import { pollInbox, pollMailboxes } from "./mail/triage";
import { enforceLaneHealth } from "./mail/mailboxes";
import { placementCheck, placementProbe } from "./mail/placement";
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
import { all, changes, run } from "./lib/db";
import { retentionSweep } from "./lib/privacy";

const step = async (env: Env, name: string, fn: () => Promise<unknown>) => {
  try { const r = await fn(); console.log(`[cron] ${name}`, JSON.stringify(r ?? null)); return r; }
  catch (e) { await logError(env, `cron:${name}`, e); return null; }
};

/** One cron fires every minute; throughput is set by the quota governor (lib/quota.ts), not by the schedule.
 *  Free plan: 50 external subrequests per invocation, so each minute runs ONE kind of work (5-minute rotation):
 *    minutes 0,2,4 → job queue: ≤2 audits (≈15 fetches each incl. PSI, DNS, subpages) + Hunter       ≈ 32
 *    minute 1      → outbox: Gmail 1 token + sends; 1 SMTP session per mailbox (≤4 msgs); ≤2 LinkedIn posts ≈ 21
 *    minute 3      → Gmail inbox 1 list + ≤6 × (metadata + draft + AI); 1 IMAP session per mailbox
 *                    (INBOX + spam folder, ≤8 new each); every 30 min: Cloudflare analytics            ≈ 30
 *    04:00–04:09   → daily pipeline, one phase per minute (see dailyPhase)
 *  Capacity: 1,728 audits/day and 4,320 sends/day, far above what the 20% budget and Gmail allow, so the
 *  pipeline always runs at the governor's limit ("full tilt") and never above it.
 *  An idle minute costs ~6 billed row reads and 0 writes; the meter + heartbeat cost one write per 30 minutes. */
export async function scheduled(controller: ScheduledController, env: Env): Promise<void> {
  const minute = Math.floor(controller.scheduledTime / 60_000);
  if (controller.cron === "0 4 * * *") {
    await dailyPhase(env, 0);
    return flushMeter(env, true);
  }
  // 04:01–04:09 UTC: the rest of the daily work, one phase per tick. Split so no single invocation does all of
  // discovery + scoring + queueing (Free plan: 10 ms CPU and 50 subrequests per invocation).
  const minuteOfDay = minute % 1440;
  if (minuteOfDay >= 241 && minuteOfDay <= 249) {
    await dailyPhase(env, minuteOfDay - 240);
    return flushMeter(env, true);
  }
  const slot = minute % 5;
  if (slot === 0 || slot === 2 || slot === 4) {
    await step(env, "jobs", () => runJobs(env, 2));
  } else if (slot === 1) {
    await step(env, "outbox", () => processOutbox(env, 15));
    await step(env, "posts", () => processScheduledPosts(env));
  } else {
    // Exactly once per 5 minutes: frequent enough for replies, polite to the mailbox provider.
    await step(env, "inbox", () => pollInbox(env, 6));
    await step(env, "mailboxes", () => pollMailboxes(env, 8));
    if (minute % 30 === 3) {
      // Saves Cloudflare's numbers, the meter and the cron heartbeat (quota_daily.beat) in one billed write.
      // Without an analytics token it returns null and the heartbeat goes out with a plain meter flush instead.
      const rec = await step(env, "quota", () => reconcileWithCloudflare(env));
      if (!rec) await flushMeter(env, true, { beat: true });
      return;
    }
  }
  // Measured usage is saved only when it's worth a billed write (lib/quota.ts flush policy).
  await flushMeter(env);
}

/** Daily pipeline, phase by phase (phase 0 at 04:00 from the daily trigger, phases 1–9 on the next minute ticks). */
export async function dailyPhase(env: Env, phase: number) {
  const now = new Date();
  const discovery = async (name: string, fn: () => Promise<unknown>) => {
    // Prospect discovery is background work: skipped on a day the governor says the budget is already spoken for.
    const bg = await canBackground(env, { d1w: 500, d1r: 20_000 });
    if (bg.ok) await step(env, name, fn);
    else console.log(`[cron] ${name} paused:`, bg.reason);
  };
  switch (phase) {
    case 0: await step(env, "quota", () => reconcileWithCloudflare(env)); break;
    case 1: await discovery("ats", () => pollAts(env, 15)); break;
    case 2: await discovery("hn", () => pollHn(env)); await discovery("funding", () => pollFunding(env)); break;
    case 3: await discovery("community", () => pollCommunity(env, 5)); await discovery("agencies", () => discoverAgencies(env)); break;
    case 4: await step(env, "priorities", () => recomputePriorities(env)); break;
    case 5:
      await step(env, "gates", () => evaluateGates(env));
      await step(env, "lane_health", () => enforceLaneHealth(env));
      await step(env, "monitors", () => scheduleMonitors(env));
      await step(env, "warm_requests", () => warmSweep(env));
      break;
    case 6: await step(env, "queue", () => buildDailyQueue(env)); break;
    case 7:
      if (now.getUTCDay() === 1) {
        await step(env, "content", () => weeklyContentDrafts(env));
        await step(env, "placement_probe", () => placementProbe(env));
        await step(env, "leads_packs", () => queueLeadPacks(env));
      }
      if (now.getUTCDay() === 2) await step(env, "placement_check", () => placementCheck(env));
      if (now.getUTCDate() === 1) {
        const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
        await step(env, "data_report", async () => { const s = await buildDataReport(env, prev); await draftBenchmarkPages(env, s); return s.sample; });
      }
      break;
    case 8: await step(env, "digest", () => ownerDigest(env)); break;
    case 9:
      await step(env, "retention", () => retentionSweep(env));
      await step(env, "jobs_prune", () => pruneJobs(env));
      await setSetting(env, "last_cron_daily", new Date().toISOString());
      break;
  }
}

/** Free members: monthly re-scan; Pro/Agency: weekly. Spread across the day by the job queue. */
async function scheduleMonitors(env: Env) {
  const due = await all<{ id: number }>(env, `SELECT mo.id FROM monitors mo JOIN members me ON me.id = mo.member_id
    WHERE mo.active = 1 AND (mo.last_run IS NULL OR mo.last_run < datetime('now', CASE WHEN me.plan IN ('pro','agency','leads','leads_pro') AND me.status IN ('active','trialing','past_due') THEN '-7 days' ELSE '-30 days' END))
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

/** Monday: one Leads pack job per workspace that set Leads up and is on a Leads plan (one statement, one write each). */
export async function queueLeadPacks(env: Env) {
  const r = await run(env, `INSERT INTO jobs (type, payload_json)
    SELECT 'leads_pack', json_object('ws', p.workspace_id, 'mail', 1) FROM lead_prefs p
    JOIN workspaces w ON w.id = p.workspace_id JOIN members m ON m.id = w.owner_member_id
    WHERE p.terms_at IS NOT NULL AND m.plan IN ('leads','leads_pro','agency') AND m.status IN ('active','trialing','past_due')`);
  return changes(r);
}
