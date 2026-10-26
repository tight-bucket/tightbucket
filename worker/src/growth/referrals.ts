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

export async function recordReferral(env: Env, code: string, referredMemberId: number) {
  const ref = await first<{ id: number }>(env, "SELECT id FROM members WHERE ref_code = ?", code);
  if (!ref || ref.id === referredMemberId) return;
  await run(env, "INSERT OR IGNORE INTO referrals (code, referrer_member_id, referred_member_id) VALUES (?, ?, ?)", code, ref.id, referredMemberId);
  await run(env, "UPDATE members SET referred_by = COALESCE(referred_by, ?) WHERE id = ?", code, referredMemberId);
}

export async function activateReferral(env: Env, referredMemberId: number) {
  await run(env, "UPDATE referrals SET status = 'activated' WHERE referred_member_id = ? AND status = 'signed_up'", referredMemberId);
}

export async function bonusMonitors(env: Env, memberId: number): Promise<number> {
  const r = await first<{ n: number }>(env, "SELECT COUNT(*) AS n FROM referrals WHERE referrer_member_id = ? AND status IN ('activated','rewarded')", memberId);
  return Math.min(r?.n ?? 0, 10);
}
