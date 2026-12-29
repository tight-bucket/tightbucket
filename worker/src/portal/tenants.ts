// TightBucket tenant-pool module — venture-specific adaptation of the shared
// pool pattern (TENANT-DESIGN.md §§1–2; flow doc: tenant-flows/06-tightbucket-flow.md).
// Wired 2026-12-29 (drop-in source of truth: tenant-flows/code/tightbucket-tenants.mjs;
// SQL kept identical, adapted to this repo's lib/db helpers). Callers, in
// precedence order:
//   1. webhooks/whop.ts touchMember() — paid tier (grant/sprint paths pass
//      the tier in) or free tier (payment/revoke touches), replacing the
//      INSERT ... ON CONFLICT creation when getMember() missed.
//   2. whop/entitlements.ts ensureMember() — free tier (Whop app-view race).
//   3. portal/workspaces.ts acceptInvite() — free tier, email-keyed
//      (portal-only member, whop_user_id stays NULL), replacing its INSERT.
// On pool_empty every caller runs today's creation path unchanged.
//
// TightBucket-specific decisions baked in here:
//   - TWO-LEVEL shells. workspaces.owner_member_id is NOT NULL UNIQUE, so a
//     workspace cannot pre-exist its owner member. 'free' shells are member
//     rows only (workspace still created lazily by ensureWorkspace, as
//     today); 'paid' shells are a member + workspace + owner-row triple
//     pre-bound at provision, claimed together at a paid grant/sprint.
//   - The workspace slug is REGENERATED at claim (caller passes the new
//     slug/name from defaultName+slugify+randomSuffix). Unlike STPi client
//     ids, this rename is safe: it happens inside the purchase webhook
//     BEFORE sendHandover emails any link, so no external reference to the
//     pool slug ever exists. After handover, slugs are permanent as today.
//   - Claim precedence mirrors the venture's existing conversions: an
//     already-claimed member (by whop_user_id, then email) is never
//     re-claimed; a free-claimed member who later pays keeps their row and
//     ensureWorkspace creates the workspace lazily (no paid shell consumed
//     mid-lifecycle — the STPi trial→paid shape). Paid shells are consumed
//     only when the member row itself is born at a paid grant/sprint.
//   - Handover-on-updated-events trap: handleEvent's membership.updated
//     branch sends welcome_paid only when ensureWorkspace reports created.
//     With a pre-bound shell, created=false, so the wiring treats
//     "workspace claimed during this event" (claimShellPair.claimedWorkspace)
//     as created for that check. grant() propagates the flag. See flow §6.2.
//   - Consented nurture/onboarding (startOnboarding in the free-grant path)
//     attaches AFTER claim exactly as today — pool code sends no mail and
//     touches no sequences.
//   - Member shell status='pool' is a non-live status: effectivePlan maps
//     it to 'free' capabilities for an unclaimed placeholder identity that
//     cannot be reached anyway (unguessable @invalid email, whop_user_id
//     NULL). Claim flips status to 'active' (today's INSERT values); the
//     caller's recompute then sets the real plan/status.
import type { Env } from "../env";
import { all, changes, first, run } from "../lib/db";

const iso = (ms: number) => new Date(ms).toISOString();
const randHex = (nBytes: number) =>
  [...crypto.getRandomValues(new Uint8Array(nBytes))].map((b) => b.toString(16).padStart(2, "0")).join("");

export const POOL_TIERS = ["free", "paid"] as const;
export type PoolTier = (typeof POOL_TIERS)[number];

export interface PoolMemberRow {
  id: number;
  whop_user_id: string | null;
  email: string | null;
  name: string | null;
  plan: string;
  status: string;
  audience: string | null;
  referred_by: string | null;
  pool_tier: string;
  pool_state: string;
  pool_claim_ref: string;
  pool_precreated_at: string;
  created_at: string;
  updated_at: string;
  [key: string]: unknown;
}

export interface PoolWorkspaceRow {
  id: number;
  slug: string;
  name: string;
  owner_member_id: number;
  pool_tier: string;
  pool_state: string;
  pool_precreated_at: string;
  [key: string]: unknown;
}

export type ClaimResult =
  | { ok: true; reused: boolean; member: PoolMemberRow; claimedWorkspace?: boolean; workspace?: PoolWorkspaceRow | null }
  | { ok: false; reason: "pool_empty" | "exists_not_pool" | "unknown_tier" | "missing_ref"; member?: PoolMemberRow | null };

export async function poolCount(env: Env, tier: string): Promise<number> {
  const r = await first<{ n: number }>(
    env,
    "SELECT COUNT(*) AS n FROM members WHERE pool_state = 'unclaimed' AND pool_tier = ?",
    tier
  );
  return Number(r?.n || 0);
}

export async function poolCounts(env: Env): Promise<Record<string, number>> {
  const rows = await all<{ tier: string; n: number }>(
    env,
    "SELECT pool_tier AS tier, COUNT(*) AS n FROM members WHERE pool_state = 'unclaimed' GROUP BY pool_tier"
  );
  return Object.fromEntries(rows.map((x) => [x.tier, Number(x.n)]));
}

/**
 * Create `count` shells of one tier. 'free': member rows only. 'paid':
 * member + workspace + owner row triples (slug 'pool-<6hex>' until claim
 * regenerates it). Provisioning is batch/admin work behind requireAdmin.
 * (RETURNING id instead of meta.last_row_id: the sql.js test D1 has no
 * last_row_id; identical semantics on real D1.)
 */
export async function provisionShells(
  env: Env,
  { tier, count = 25, now = Date.now(), rand = randHex }: { tier: string; count?: number; now?: number; rand?: (n: number) => string }
): Promise<{ tier: string; made: number[]; pool: number }> {
  if (!(POOL_TIERS as readonly string[]).includes(tier)) throw new Error("unknown TightBucket pool tier: " + tier);
  const at = iso(now);
  const made: number[] = [];
  for (let i = 0; i < count; i++) {
    try {
      const m = await first<{ id: number }>(
        env,
        "INSERT INTO members (whop_user_id, email, name, plan, status, audience, referred_by, pool_tier, pool_state, pool_claim_ref, pool_precreated_at, created_at, updated_at) " +
          "VALUES (NULL, ?, NULL, 'free', 'pool', NULL, NULL, ?, 'unclaimed', '', ?, ?, ?) RETURNING id",
        "pool-" + rand(16) + "@invalid",
        tier,
        at,
        at,
        at
      );
      if (!m) continue;
      const memberId = m.id;
      if (tier === "paid") {
        const w = await first<{ id: number }>(
          env,
          "INSERT INTO workspaces (slug, name, owner_member_id, pool_tier, pool_state, pool_precreated_at, created_at, updated_at) " +
            "VALUES (?, 'Pool workspace (unclaimed)', ?, 'paid', 'unclaimed', ?, ?, ?) RETURNING id",
          "pool-" + rand(3),
          memberId,
          at,
          at,
          at
        );
        if (w) {
          await run(env, "INSERT INTO workspace_members (workspace_id, member_id, role) VALUES (?, ?, 'owner')", w.id, memberId);
        }
      }
      made.push(memberId);
    } catch {
      // UNIQUE collision or mid-pair failure: a member-only orphan shell is
      // safe — paid claims require the bound workspace (see claimShellPair),
      // and the reaper removes orphans. Continue the batch.
    }
  }
  return { tier, made, pool: await poolCount(env, tier) };
}

/**
 * Bind the oldest unclaimed shell of `tier` to a real identity.
 * whopUserId set → Whop-keyed claim (touchMember/ensureMember);
 * whopUserId null + email → portal/invite claim (acceptInvite), whop stays NULL.
 * Returns { ok:true, reused, member } |
 *         { ok:false, reason:'pool_empty'|'exists_not_pool'|'unknown_tier'|'missing_ref', member? }
 * 'exists_not_pool' means a legacy/claimed member already owns the key: the
 * caller must NOT insert a second row — today's ON CONFLICT / lookup path
 * owns it from there.
 */
export async function claimMemberShell(
  env: Env,
  { tier, whopUserId = null, email = null, name = null, audience = null, referredBy = null, now = Date.now() }:
    { tier: string; whopUserId?: string | null; email?: string | null; name?: string | null; audience?: string | null; referredBy?: string | null; now?: number }
): Promise<ClaimResult> {
  if (!(POOL_TIERS as readonly string[]).includes(tier)) return { ok: false, reason: "unknown_tier" };
  const claimRef = whopUserId || (email ? String(email).toLowerCase() : "");
  if (!claimRef) return { ok: false, reason: "missing_ref" };
  const at = iso(now);

  let prior: PoolMemberRow | null = null;
  if (whopUserId) {
    prior = await first<PoolMemberRow>(env, "SELECT * FROM members WHERE whop_user_id = ?", whopUserId);
  }
  if (!prior && email) {
    prior = await first<PoolMemberRow>(env, "SELECT * FROM members WHERE lower(email) = ? ORDER BY id LIMIT 1", String(email).toLowerCase());
  }
  if (prior) {
    if (prior.pool_state === "claimed") return { ok: true, reused: true, member: prior };
    return { ok: false, reason: "exists_not_pool", member: prior };
  }

  for (let attempt = 0; attempt < 10; attempt++) {
    const cand = await first<{ id: number }>(
      env,
      "SELECT id FROM members WHERE pool_state = 'unclaimed' AND pool_tier = ? ORDER BY pool_precreated_at ASC, created_at ASC LIMIT 1",
      tier
    );
    if (!cand) return { ok: false, reason: "pool_empty" };
    let res;
    try {
      res = await run(
        env,
        "UPDATE members SET whop_user_id = ?, email = ?, name = ?, audience = COALESCE(?, audience), referred_by = COALESCE(?, referred_by), " +
          "status = 'active', plan = 'free', pool_state = 'claimed', pool_claim_ref = ?, updated_at = ? " +
          "WHERE id = ? AND pool_state = 'unclaimed' AND pool_tier = ?",
        whopUserId || null,
        email ? String(email).toLowerCase() : null,
        name || null,
        audience || null,
        referredBy || null,
        claimRef,
        at,
        cand.id,
        tier
      );
    } catch (err) {
      if (/UNIQUE/i.test(err instanceof Error ? err.message : String(err))) {
        const winner = whopUserId
          ? await first<PoolMemberRow>(env, "SELECT * FROM members WHERE whop_user_id = ?", whopUserId)
          : null;
        return { ok: false, reason: "exists_not_pool", member: winner };
      }
      throw err;
    }
    if (changes(res) === 1) {
      const member = await first<PoolMemberRow>(env, "SELECT * FROM members WHERE id = ?", cand.id);
      return member ? { ok: true, reused: false, member } : { ok: false, reason: "pool_empty" };
    }
  }
  return { ok: false, reason: "pool_empty" };
}

/**
 * Paid-tier claim: claimMemberShell('paid') + stamp the pre-bound workspace
 * with the buyer's real name/slug (computed by the caller via workspaces.ts
 * defaultName/slugify/randomSuffix, exactly as ensureWorkspace does today).
 * The workspace row already exists, so ensureWorkspace's create branch is
 * skipped and only its sprint branch can still fire — unchanged. Returns
 * claimedWorkspace=true so handleEvent can treat a shell-claimed workspace
 * as `created` for the welcome_paid handover (see header note).
 * If the pair is broken (member shell without workspace — provision orphan),
 * returns claimedWorkspace=false and the caller falls through to today's
 * ensureWorkspace creation; the member claim itself still stands.
 */
export async function claimShellPair(
  env: Env,
  { whopUserId, email, name, audience, referredBy, workspaceName, workspaceSlug, now = Date.now() }:
    { whopUserId: string | null; email?: string | null; name?: string | null; audience?: string | null; referredBy?: string | null; workspaceName: string; workspaceSlug: string; now?: number }
): Promise<ClaimResult> {
  const claim = await claimMemberShell(env, { tier: "paid", whopUserId, email, name, audience, referredBy, now });
  if (!claim.ok) return claim;
  if (claim.reused) return { ...claim, claimedWorkspace: false };
  const at = iso(now);
  const res = await run(
    env,
    "UPDATE workspaces SET slug = ?, name = ?, pool_state = 'claimed', updated_at = ? " +
      "WHERE owner_member_id = ? AND pool_state = 'unclaimed'",
    workspaceSlug,
    workspaceName,
    at,
    claim.member.id
  );
  const claimedWorkspace = changes(res) === 1;
  const workspace = claimedWorkspace
    ? await first<PoolWorkspaceRow>(env, "SELECT * FROM workspaces WHERE owner_member_id = ?", claim.member.id)
    : null;
  return { ok: true, reused: false, member: claim.member, workspace, claimedWorkspace };
}

/**
 * Reap stale unclaimed shells. 'free' shells reap at maxAgeDays=30 by
 * default. 'paid' shells never auto-reap unless the caller passes maxAgeDays
 * explicitly (operator decision). Deletion order for pairs:
 * workspace_members → workspace → member; every step guarded by
 * pool_state='unclaimed' + NOT EXISTS on memberships/monitors/payments
 * (member) and workspace_invites (workspace). Claimed rows are untouchable.
 */
export async function reapShells(
  env: Env,
  { tier = "free", now = Date.now(), maxAgeDays }: { tier?: string; now?: number; maxAgeDays?: number } = {}
): Promise<{ tier: string; reapedMembers: number; reapedWorkspaces: number; remaining: number } | { reaped: 0; skipped: string }> {
  const age = maxAgeDays === undefined ? (tier === "paid" ? null : 30) : maxAgeDays;
  if (!Number.isFinite(age)) return { reaped: 0, skipped: "paid_pool_no_auto_reap" };
  const cutoff = iso(now - (age as number) * 864e5);
  const rows = await all<{ id: number }>(
    env,
    "SELECT id FROM members WHERE pool_state = 'unclaimed' AND pool_tier = ? AND pool_precreated_at <> '' AND pool_precreated_at < ?",
    tier,
    cutoff
  );
  let reapedMembers = 0;
  let reapedWorkspaces = 0;
  for (const row of rows) {
    const wsRows = await all<{ id: number }>(env, "SELECT id FROM workspaces WHERE owner_member_id = ?", row.id);
    let blocked = false;
    for (const ws of wsRows) {
      const inv = await first(env, "SELECT 1 AS x FROM workspace_invites WHERE workspace_id = ? LIMIT 1", ws.id);
      if (inv) {
        blocked = true;
        break;
      }
    }
    if (blocked) continue;
    // Member-level guards first (a shell with real activity is never deleted).
    const busy = await first(
      env,
      "SELECT 1 AS x FROM memberships WHERE member_id = ? UNION SELECT 1 FROM monitors WHERE member_id = ? UNION SELECT 1 FROM payments WHERE member_id = ? LIMIT 1",
      row.id,
      row.id,
      row.id
    );
    if (busy) continue;
    for (const ws of wsRows) {
      await run(env, "DELETE FROM workspace_members WHERE workspace_id = ?", ws.id);
      const delWs = await run(env, "DELETE FROM workspaces WHERE id = ? AND pool_state = 'unclaimed'", ws.id);
      reapedWorkspaces += changes(delWs);
    }
    const delM = await run(env, "DELETE FROM members WHERE id = ? AND pool_state = 'unclaimed' AND pool_tier = ?", row.id, tier);
    reapedMembers += changes(delM);
  }
  return { tier, reapedMembers, reapedWorkspaces, remaining: await poolCount(env, tier) };
}
