import type { Env } from "../env";
import { first, run } from "../lib/db";
import { randomId } from "../lib/crypto";

/** Product-level referral codes (on top of Whop's native affiliate program, which handles payouts).
 *  Reward = bonus monitored site per activated referral (cost: $0). */
export async function ensureRefCode(env: Env, memberId: number): Promise<string> {
  const m = await first<{ ref_code: string | null }>(env, "SELECT ref_code FROM members WHERE id = ?", memberId);
  if (m?.ref_code) return m.ref_code;
  const code = randomId(7);
  await run(env, "UPDATE members SET ref_code = ? WHERE id = ?", code, memberId);
  return code;
}

export type ReferralResult = "ok" | "unknown" | "self" | "already" | "mutual";
/** Link a member to the person who referred them. Each member can be referred once; codes are case-sensitive. */
export async function recordReferral(env: Env, code: string, referredMemberId: number): Promise<ReferralResult> {
  if (!/^[A-Za-z0-9_-]{4,40}$/.test(code)) return "unknown";
  const ref = await first<{ id: number }>(env, "SELECT id FROM members WHERE ref_code = ?", code);
  if (!ref) return "unknown";
  if (ref.id === referredMemberId) return "self";
  if (await first(env, "SELECT 1 FROM referrals WHERE referred_member_id = ?", referredMemberId)) return "already";
  // A refers B and B refers A would hand both of them bonus monitors.
  if (await first(env, "SELECT 1 FROM referrals WHERE referrer_member_id = ? AND referred_member_id = ?", referredMemberId, ref.id)) return "mutual";
  await run(env, "INSERT OR IGNORE INTO referrals (code, referrer_member_id, referred_member_id) VALUES (?, ?, ?)", code, ref.id, referredMemberId);
  await run(env, "UPDATE members SET referred_by = COALESCE(referred_by, ?) WHERE id = ?", code, referredMemberId);
  return "ok";
}

export async function activateReferral(env: Env, referredMemberId: number) {
  await run(env, "UPDATE referrals SET status = 'activated' WHERE referred_member_id = ? AND status = 'signed_up'", referredMemberId);
}

export async function bonusMonitors(env: Env, memberId: number): Promise<number> {
  const r = await first<{ n: number }>(env, "SELECT COUNT(*) AS n FROM referrals WHERE referrer_member_id = ? AND status IN ('activated','rewarded')", memberId);
  return Math.min(r?.n ?? 0, 10);
}
