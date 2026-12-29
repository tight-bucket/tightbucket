import type { Env } from "../env";
import { first, run } from "../lib/db";
import { PLAN_LIMITS, getUsage, type Plan } from "../lib/usage";
import { bonusMonitors } from "../growth/referrals";
import { claimMemberShell } from "../portal/tenants";

export interface Member {
  id: number; whop_user_id: string | null; email: string | null; name: string | null; plan: "free" | "pro" | "agency" | "leads" | "leads_pro";
  status: string; audience: string | null; branding_json: string | null; ref_code: string | null;
  // Portal (/app) sign-in, migration 0007. whop_user_id is NULL for portal-only accounts: owner-comped ones and
  // teammates who joined a workspace by email invite (Sign in with Whop links them later by verified email).
  password_hash?: string | null; session_ver?: number; last_link_at?: number; comped?: number; comp_plan?: string | null;
}

export function planMap(env: Env): Record<string, string> {
  try { return JSON.parse(env.WHOP_PLAN_MAP || "{}"); } catch { return {}; }
}

export const effectivePlan = (m: Pick<Member, "plan" | "status"> | null): Plan =>
  !m ? "anon" : m.status === "active" || m.status === "trialing" || m.status === "past_due" ? m.plan : "free";

export async function memberByWhopUser(env: Env, userId: string): Promise<Member | null> {
  return first<Member>(env, "SELECT * FROM members WHERE whop_user_id = ?", userId);
}

/** App view: users with access but no webhook yet (race) get a free row. */
export async function ensureMember(env: Env, userId: string, profile?: { email?: string; name?: string }): Promise<Member> {
  const existing = await memberByWhopUser(env, userId);
  if (existing) return existing;
  // Pool first (flow 06 §6.3): a free shell claimed by Whop id; any miss runs today's INSERT OR IGNORE verbatim.
  const claim = await claimMemberShell(env, { tier: "free", whopUserId: userId, email: profile?.email ?? null, name: profile?.name ?? null });
  if (claim.ok) return claim.member as unknown as Member;
  await run(env, "INSERT OR IGNORE INTO members (whop_user_id, email, name, plan, status) VALUES (?, ?, ?, 'free', 'active')", userId, profile?.email ?? null, profile?.name ?? null);
  return (await memberByWhopUser(env, userId))!;
}

export async function entitlements(env: Env, m: Member) {
  const plan = effectivePlan(m);
  const lim = PLAN_LIMITS[plan];
  const used = await getUsage(env, `member:${m.id}:audit`, lim.period);
  const monitorsUsed = (await first<{ n: number }>(env, "SELECT COUNT(*) AS n FROM monitors WHERE member_id = ? AND active = 1", m.id))?.n ?? 0;
  const monitorsAllowed = lim.monitors + (await bonusMonitors(env, m.id));
  return { plan, ...lim, auditsUsed: used, auditsLeft: Math.max(0, lim.auditsPerPeriod - used), monitorsUsed, monitorsAllowed };
}
