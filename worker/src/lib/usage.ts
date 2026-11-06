import type { Env } from "../env";
import { first, run } from "./db";
import { thisMonth, today } from "./util";

/** Counter-based quotas stored in D1 (one row per key+period). */
export async function bumpUsage(env: Env, key: string, period: "day" | "month", by = 1): Promise<number> {
  const p = period === "day" ? today() : thisMonth();
  await run(env, "INSERT INTO usage (key, period, count) VALUES (?, ?, ?) ON CONFLICT(key, period) DO UPDATE SET count = count + excluded.count", key, p, by);
  const r = await first<{ count: number }>(env, "SELECT count FROM usage WHERE key = ? AND period = ?", key, p);
  return r?.count ?? by;
}
export async function getUsage(env: Env, key: string, period: "day" | "month"): Promise<number> {
  const p = period === "day" ? today() : thisMonth();
  const r = await first<{ count: number }>(env, "SELECT count FROM usage WHERE key = ? AND period = ?", key, p);
  return r?.count ?? 0;
}

export type Plan = "anon" | "free" | "pro" | "agency" | "leads" | "leads_pro";
/** Plan limits: the value ladder from the build plan (§2.3). */
export const PLAN_LIMITS: Record<Plan, { auditsPerPeriod: number; period: "day" | "month"; monitors: number; whiteLabel: boolean; exports: boolean; compare: number }> = {
  anon:   { auditsPerPeriod: 5,   period: "day",   monitors: 0,  whiteLabel: false, exports: false, compare: 1 },
  free:   { auditsPerPeriod: 3,   period: "month", monitors: 1,  whiteLabel: false, exports: false, compare: 1 },
  pro:    { auditsPerPeriod: 500, period: "month", monitors: 5,  whiteLabel: false, exports: true,  compare: 3 },
  agency: { auditsPerPeriod: 50 * 10, period: "month", monitors: 25, whiteLabel: true, exports: true, compare: 3 },
  // TightBucket Leads (lead quotas live in leads/plan.ts). Audits and monitors are there for checking prospects.
  leads:     { auditsPerPeriod: 100, period: "month", monitors: 5,  whiteLabel: true, exports: true, compare: 3 },
  leads_pro: { auditsPerPeriod: 300, period: "month", monitors: 25, whiteLabel: true, exports: true, compare: 3 },
};
