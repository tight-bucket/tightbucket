// Tenant pools (flow 06): two-level member/workspace shells claimed by the webhook
// funnels (touchMember/grant, ensureMember, acceptInvite), slug regeneration at claim,
// the membership.updated handover flag, tier isolation, and the reap rules.
import { beforeEach, describe, expect, it } from "vitest";
import { makeD1 } from "./helpers/d1";
import { first, run } from "../src/lib/db";
import { handleEvent } from "../src/webhooks/whop";
import { ensureMember } from "../src/whop/entitlements";
import { acceptInvite } from "../src/portal/workspaces";
import { claimMemberShell, claimShellPair, poolCount, poolCounts, provisionShells, reapShells } from "../src/portal/tenants";

const SITE = "https://tightbucket.pages.dev";
const PLAN_MAP = JSON.stringify({ plan_FREE: "free", plan_LEADS: "leads", plan_PRO: "pro", plan_SPRINT: "sprint" });
let env: any, q: (sql: string, ...b: unknown[]) => any[];

beforeEach(async () => {
  const d = await makeD1();
  q = d.q;
  env = { DB: d.DB, SITE_URL: SITE, OWNER_NAME: "Sam", OWNER_EMAIL: "sam@example.org", APP_SECRET: "s".repeat(32), DEV_MODE: "false",
    WHOP_APP_ID: "REPLACE_WITH_WHOP_APP_ID", WHOP_PLAN_MAP: PLAN_MAP, WHOP_FREE_URL: "https://whop.com/x/free", EMAIL_DAILY_CAP: "400" };
});

const buy = (user: string, email: string, plan: string, id = `mem_${user}_${plan}`, type = "membership.activated") =>
  handleEvent(env, { type, data: { id, user: { id: user, email, name: "Alex Doe" }, plan: { id: plan } } });
const outboxTo = (email: string) => q("SELECT id, to_email FROM outbox WHERE to_email = ?", email);

describe("pool module", () => {
  it("free shell claims by Whop id, flips live, and retries reuse the same row", async () => {
    await provisionShells(env, { tier: "free", count: 1 });
    expect(await poolCount(env, "free")).toBe(1);
    const claim = await claimMemberShell(env, { tier: "free", whopUserId: "user_1", email: "Buyer@Acme.com", name: "Alex" });
    expect(claim.ok).toBe(true);
    if (!claim.ok) return;
    expect(claim.reused).toBe(false);
    expect(claim.member.status).toBe("active");
    expect(claim.member.pool_state).toBe("claimed");
    expect(claim.member.whop_user_id).toBe("user_1");
    expect(claim.member.email).toBe("buyer@acme.com");
    expect(await poolCount(env, "free")).toBe(0);

    const retry = await claimMemberShell(env, { tier: "free", whopUserId: "user_1", email: "buyer@acme.com" });
    expect(retry.ok && retry.reused && retry.member.id === claim.member.id).toBe(true);
  });

  it("free shell claims by email (invite shape): whop id stays NULL", async () => {
    await provisionShells(env, { tier: "free", count: 1 });
    const claim = await claimMemberShell(env, { tier: "free", email: "Teammate@Acme.com" });
    expect(claim.ok).toBe(true);
    if (!claim.ok) return;
    expect(claim.member.whop_user_id).toBeNull();
    expect(claim.member.email).toBe("teammate@acme.com");
    expect(claim.member.pool_claim_ref).toBe("teammate@acme.com");
  });

  it("tier isolation: a paid pair claim never consumes a free shell and vice versa", async () => {
    await provisionShells(env, { tier: "free", count: 1 });
    const pair = await claimShellPair(env, { whopUserId: "user_p", email: "p@acme.com", workspaceName: "Acme", workspaceSlug: "acme-abc123" });
    expect(pair).toMatchObject({ ok: false, reason: "pool_empty" });
    expect(await poolCount(env, "free")).toBe(1);

    await provisionShells(env, { tier: "paid", count: 1 });
    const free = await claimMemberShell(env, { tier: "free", whopUserId: "user_f", email: "f@acme.com" });
    expect(free.ok).toBe(true); // consumes the free shell, not the paid pair
    if (!free.ok) return;
    expect(free.member.pool_tier).toBe("free");
    expect(await poolCounts(env)).toEqual({ paid: 1 });
  });

  it("paid pair claim regenerates the slug and keeps the owner row", async () => {
    await provisionShells(env, { tier: "paid", count: 1 });
    const before = q("SELECT slug, pool_state FROM workspaces")[0];
    expect(before.slug).toMatch(/^pool-/);
    expect(before.pool_state).toBe("unclaimed");

    const claim = await claimShellPair(env, {
      whopUserId: "user_9", email: "owner@acme.com", name: "Alex Doe",
      workspaceName: "Acme", workspaceSlug: "acme-x9k2p8",
    });
    expect(claim.ok).toBe(true);
    if (!claim.ok) return;
    expect(claim.claimedWorkspace).toBe(true);
    expect(claim.workspace?.slug).toBe("acme-x9k2p8");
    expect(claim.workspace?.pool_state).toBe("claimed");
    const ownerRow = q("SELECT role FROM workspace_members WHERE member_id = ?", claim.member.id);
    expect(ownerRow).toHaveLength(1);
    expect(ownerRow[0].role).toBe("owner");
    expect(await poolCount(env, "paid")).toBe(0);
  });

  it("broken pair (member-only paid orphan) claims the member without a workspace", async () => {
    await run(env, "INSERT INTO members (email, plan, status, pool_tier, pool_state, pool_precreated_at) VALUES ('pool-orphan@invalid', 'free', 'pool', 'paid', 'unclaimed', ?)", new Date().toISOString());
    const claim = await claimShellPair(env, { whopUserId: "user_o", email: "o@acme.com", workspaceName: "Acme", workspaceSlug: "acme-zz9999" });
    expect(claim.ok).toBe(true);
    if (!claim.ok) return;
    expect(claim.claimedWorkspace).toBe(false);
    expect(claim.workspace).toBeNull();
  });

  it("reap: free shells at 30d by default; paid only with an explicit age; pairs delete in order", async () => {
    const old = Date.now() - 40 * 864e5;
    await provisionShells(env, { tier: "free", count: 1, now: old });
    await provisionShells(env, { tier: "free", count: 1 }); // fresh: survives
    await provisionShells(env, { tier: "paid", count: 1, now: old });

    const paidDefault = await reapShells(env, { tier: "paid" });
    expect(paidDefault).toMatchObject({ reaped: 0, skipped: "paid_pool_no_auto_reap" });
    expect(await poolCount(env, "paid")).toBe(1);

    const free = await reapShells(env, { tier: "free" });
    expect(free).toMatchObject({ reapedMembers: 1 });
    expect(await poolCount(env, "free")).toBe(1);

    const paid = await reapShells(env, { tier: "paid", maxAgeDays: 30 });
    expect(paid).toMatchObject({ reapedMembers: 1, reapedWorkspaces: 1 });
    expect(await poolCount(env, "paid")).toBe(0);
    expect(q("SELECT id FROM workspaces")).toHaveLength(0);
    expect(q("SELECT member_id FROM workspace_members")).toHaveLength(0);
    expect(q("SELECT id FROM members WHERE pool_state = 'unclaimed'")).toHaveLength(1); // the fresh free shell
  });
});

describe("claim funnels", () => {
  it("ensureMember claims a free shell; pool-empty falls back to today's INSERT OR IGNORE", async () => {
    await provisionShells(env, { tier: "free", count: 1 });
    const claimed = await ensureMember(env, "user_e1", { email: "e1@acme.com", name: "E One" });
    expect(claimed.whop_user_id).toBe("user_e1");
    expect(await poolCount(env, "free")).toBe(0);
    const row1 = q("SELECT pool_state FROM members WHERE id = ?", claimed.id)[0];
    expect(row1.pool_state).toBe("claimed");

    const legacy = await ensureMember(env, "user_e2", { email: "e2@acme.com", name: "E Two" });
    const row2 = q("SELECT pool_state, status FROM members WHERE id = ?", legacy.id)[0];
    expect(row2.pool_state).toBe("");
    expect(row2.status).toBe("active");
  });

  it("acceptInvite claims a free shell by the invite email; pool-empty inserts a portal-only member", async () => {
    const owner = await first<{ id: number }>(env, "INSERT INTO members (whop_user_id, email, name, plan, status) VALUES ('owner_1', 'owner@acme.com', 'Owner', 'leads', 'active') RETURNING id");
    const ws = await first<{ id: number }>(env, "INSERT INTO workspaces (slug, name, owner_member_id) VALUES ('acme-team', 'Acme', ?) RETURNING id", owner!.id);
    await run(env, "INSERT INTO workspace_members (workspace_id, member_id, role) VALUES (?, ?, 'owner')", ws!.id, owner!.id);
    const inv = await first<{ id: number }>(env, "INSERT INTO workspace_invites (workspace_id, email, invited_by) VALUES (?, 'teammate@acme.com', ?) RETURNING id", ws!.id, owner!.id);

    await provisionShells(env, { tier: "free", count: 1 });
    const joined = await acceptInvite(env, inv!.id, ws!.id);
    expect("error" in joined).toBe(false);
    if ("error" in joined) return;
    const m = q("SELECT email, whop_user_id, pool_state FROM members WHERE id = ?", joined.memberId)[0];
    expect(m.email).toBe("teammate@acme.com");
    expect(m.whop_user_id).toBeNull();
    expect(m.pool_state).toBe("claimed");
    expect(await poolCount(env, "free")).toBe(0);

    // Pool empty now: the next invite creates a portal-only member the legacy way.
    const inv2 = await first<{ id: number }>(env, "INSERT INTO workspace_invites (workspace_id, email, invited_by) VALUES (?, 'second@acme.com', ?) RETURNING id", ws!.id, owner!.id);
    const joined2 = await acceptInvite(env, inv2!.id, ws!.id);
    expect("error" in joined2).toBe(false);
    if ("error" in joined2) return;
    const m2 = q("SELECT email, whop_user_id, pool_state FROM members WHERE id = ?", joined2.memberId)[0];
    expect(m2.email).toBe("second@acme.com");
    expect(m2.pool_state).toBe("");
  });

  it("membership.updated on a fresh buyer claims the pair AND sends welcome_paid (handover trap)", async () => {
    await provisionShells(env, { tier: "paid", count: 1 });
    await handleEvent(env, {
      type: "membership.updated",
      data: { id: "mem_up1", user: { id: "user_up", email: "up@acme.com", name: "Alex Doe" }, plan: { id: "plan_LEADS" }, status: "active" },
    });
    const m = q("SELECT id, plan, pool_state FROM members WHERE whop_user_id = 'user_up'")[0];
    expect(m).toBeTruthy();
    expect(m.plan).toBe("leads");
    expect(m.pool_state).toBe("claimed");
    const ws = q("SELECT slug, name, pool_state FROM workspaces WHERE owner_member_id = ?", m.id)[0];
    expect(ws.slug).toMatch(/^acme-/);
    expect(ws.slug).not.toMatch(/^pool-/);
    expect(ws.pool_state).toBe("claimed");
    // The trap: ensureWorkspace reports created=false for a pre-bound shell, so without the
    // claimedShell flag this welcome handover would be silently skipped.
    expect(outboxTo("up@acme.com").length).toBeGreaterThan(0);
    expect(await poolCount(env, "paid")).toBe(0);
  });

  it("sprint purchase claims a paid pair and starts sprint intake", async () => {
    await provisionShells(env, { tier: "paid", count: 1 });
    await buy("user_sprint", "sprint@acme.com", "plan_SPRINT");
    const m = q("SELECT id, pool_state FROM members WHERE whop_user_id = 'user_sprint'")[0];
    expect(m.pool_state).toBe("claimed");
    const ws = q("SELECT slug, sprint_status FROM workspaces WHERE owner_member_id = ?", m.id)[0];
    expect(ws.slug).toMatch(/^acme-/);
    expect(ws.sprint_status).toBe("intake");
    expect(outboxTo("sprint@acme.com").length).toBeGreaterThan(0);
  });

  it("free-claimed member who later pays keeps their row and consumes no paid shell", async () => {
    await provisionShells(env, { tier: "free", count: 1 });
    await provisionShells(env, { tier: "paid", count: 1 });
    const free = await ensureMember(env, "user_conv", { email: "conv@acme.com", name: "Alex Doe" });
    expect(await poolCount(env, "paid")).toBe(1);

    await buy("user_conv", "conv@acme.com", "plan_LEADS");
    const m = q("SELECT id, plan, status, pool_tier FROM members WHERE whop_user_id = 'user_conv'")[0];
    expect(m.id).toBe(free.id);
    expect(m.plan).toBe("leads");
    expect(m.pool_tier).toBe("free");
    expect(await poolCount(env, "paid")).toBe(1); // untouched: tier isolation is at birth only
    const ws = q("SELECT slug FROM workspaces WHERE owner_member_id = ?", m.id)[0];
    expect(ws.slug).toMatch(/^acme-/); // lazily created by ensureWorkspace, as today
  });

  it("paid grant with an empty pool falls back to today's creation path verbatim", async () => {
    await buy("user_np", "np@acme.com", "plan_LEADS");
    const m = q("SELECT id, plan, pool_state FROM members WHERE whop_user_id = 'user_np'")[0];
    expect(m.plan).toBe("leads");
    expect(m.pool_state).toBe("");
    const ws = q("SELECT slug FROM workspaces WHERE owner_member_id = ?", m.id)[0];
    expect(ws.slug).toMatch(/^acme-/);
    expect(outboxTo("np@acme.com").length).toBeGreaterThan(0);
  });
});
