import { LEADS_QUOTA } from "../leads/plan";
import type { Plan } from "../lib/usage";
import type { Env, Module } from "../env";
import { MODULES } from "../env";
import { all, first, logError, run } from "../lib/db";
import { json } from "../lib/http";
import { verifyStandardWebhook } from "./verify";
import { readTextLimited } from "../lib/security";
import { planMap } from "../whop/entitlements";
import { sendTransactional, startOnboarding } from "../mail/sequences";
import { activateReferral, bonusMonitors, recordReferral } from "../growth/referrals";
import { PLAN_LIMITS } from "../lib/usage";
import { ensureWorkspace, sendHandover, defaultName, slugify, randomSuffix } from "../portal/workspaces";
import { claimMemberShell, claimShellPair, type ClaimResult } from "../portal/tenants";

/** POST /webhooks/whop — verify, dedupe on webhook-id, process fast (DB only), mail goes via outbox. */
export async function whopWebhook(req: Request, env: Env): Promise<Response> {
  const raw = await readTextLimited(req); // streamed, capped at 256 KB
  const h = { id: req.headers.get("webhook-id"), timestamp: req.headers.get("webhook-timestamp"), signature: req.headers.get("webhook-signature") };
  if (!(await verifyStandardWebhook(env.WHOP_WEBHOOK_SECRET, h, raw))) return json({ error: "invalid signature" }, 401);

  let evt: any;
  try { evt = JSON.parse(raw); } catch { return json({ error: "bad json" }, 400); }
  if (!evt || typeof evt !== "object") return json({ error: "bad json" }, 400);
  await run(env, "INSERT OR IGNORE INTO events (webhook_id, type, payload_json) VALUES (?, ?, ?)", h.id, String(evt.type ?? ""), raw.slice(0, 50000));
  // Atomic claim, so a slow first delivery and Whop's retry can't both process (double welcome emails).
  // A claim older than 2 minutes is treated as a crashed attempt and can be re-taken.
  const claimed = await first(env,
    `UPDATE events SET processed_at = 'claim:' || datetime('now') WHERE webhook_id = ?
       AND (processed_at IS NULL OR (processed_at LIKE 'claim:%' AND processed_at < 'claim:' || datetime('now','-2 minutes')))
     RETURNING webhook_id`, h.id);
  if (!claimed) {
    const row = await first<{ processed_at: string | null }>(env, "SELECT processed_at FROM events WHERE webhook_id = ?", h.id);
    if (row?.processed_at && !row.processed_at.startsWith("claim:")) return json({ ok: true, duplicate: true });
    return json({ error: "in progress" }, 409); // another attempt is mid-flight; Whop will retry later
  }

  try {
    await handleEvent(env, evt);
    await run(env, "UPDATE events SET processed_at = datetime('now'), error = NULL WHERE webhook_id = ?", h.id);
    return json({ ok: true });
  } catch (e) {
    await run(env, "UPDATE events SET processed_at = NULL, error = ? WHERE webhook_id = ?", String(e).slice(0, 500), h.id);
    await logError(env, "whop_webhook", e);
    return json({ error: "processing failed" }, 500); // Whop retries (at-least-once)
  }
}

/** Defensive field extraction: payload shapes differ slightly across event types / API versions. */
export function extract(evt: any) {
  const d = evt?.data ?? {};
  const isMembership = String(evt?.type || "").startsWith("membership.");
  return {
    type: String(evt?.type || ""),
    userId: d.user?.id ?? d.user_id ?? d.member?.user?.id ?? null,
    email: (d.user?.email ?? d.email ?? d.member?.email ?? null)?.toLowerCase?.() ?? null,
    name: d.user?.name ?? d.user?.username ?? d.member?.name ?? null,
    membershipId: isMembership ? d.id : d.membership?.id ?? d.membership_id ?? null,
    planId: d.plan?.id ?? d.plan_id ?? d.membership?.plan?.id ?? null,
    status: d.status ?? null,
    paymentId: isMembership ? null : d.id ?? null,
    amount: d.usd_total ?? d.total ?? d.final_amount ?? d.amount ?? null, // Whop sends decimal dollars (e.g. total: 6.9); usd_total normalises currency
    currency: d.currency ?? "usd",
    metadata: d.metadata ?? d.membership?.metadata ?? {},
  };
}

const RANK: Record<string, number> = { free: 0, pro: 1, leads: 2, agency: 3, leads_pro: 4 };
const PLAN_TITLE: Record<string, string> = { pro: "Pro", agency: "Agency", leads: "Leads", leads_pro: "Leads Pro" };
const LIVE = ["active", "trialing", "past_due"];
type MemberRow = { id: number; plan: string; status: string; email: string | null; audience: string | null; whop_membership_id: string | null; comped: number; comp_plan: string | null };
const MEMBER_COLS = "id, plan, status, email, audience, whop_membership_id, comped, comp_plan";
const getMember = (env: Env, userId: string) =>
  first<MemberRow>(env, `SELECT ${MEMBER_COLS} FROM members WHERE whop_user_id = ?`, userId);
/** Owner-comped accounts keep their comp plan whatever Whop says (see migration 0008). */
const compFloor = (m: Pick<MemberRow, "comped" | "comp_plan">) => (m.comped && m.comp_plan && RANK[m.comp_plan] !== undefined ? m.comp_plan : null);
const higher = (a: string | null | undefined, b: string | null | undefined) => ((RANK[a ?? ""] ?? -1) >= (RANK[b ?? ""] ?? -1) ? a : b) ?? "free";

/** Make sure the member row exists and has fresh contact details, WITHOUT touching plan or status.
 *  A first-touch birth first tries a tenant-pool shell (flow 06 §6.1): 'paid' tier (member + workspace
 *  pair, slug regenerated) only when the caller passes it (paid grant / sprint), otherwise a 'free'
 *  member shell. Any claim miss runs today's INSERT ... ON CONFLICT upsert verbatim. */
async function touchMember(env: Env, x: ReturnType<typeof extract>, opts: { tier?: "free" | "paid" } = {}): Promise<{ m: MemberRow; claimedShell: boolean; claimedWorkspace: boolean }> {
  if (!x.userId) throw new Error("event without user id");
  const audience = MODULES.includes(x.metadata?.audience) ? x.metadata.audience : null;
  const ref = typeof x.metadata?.ref === "string" ? x.metadata.ref.slice(0, 40) : null;
  const before = await getMember(env, x.userId);
  let m: MemberRow | null = null;
  let claimedShell = false;
  let claimedWorkspace = false;
  // For the referral: "existed" means the member row already had a life (real row, reused claim, or a
  // legacy row found by email) — only a fresh shell claim or a fresh INSERT records it.
  let existed = !!before;
  if (!before) {
    const base = { whopUserId: x.userId, email: x.email, name: x.name, audience, referredBy: ref };
    let claim: ClaimResult;
    if ((opts.tier ?? "free") === "paid") {
      const wsName = defaultName(x.email, x.name);
      claim = await claimShellPair(env, { ...base, workspaceName: wsName, workspaceSlug: `${slugify(wsName)}-${randomSuffix()}` });
    } else {
      claim = await claimMemberShell(env, { ...base, tier: "free" });
    }
    if (claim.ok) {
      m = claim.member as unknown as MemberRow;
      claimedShell = !claim.reused;
      claimedWorkspace = claim.claimedWorkspace ?? false;
      existed = !!claim.reused;
    } else {
      existed = claim.reason === "exists_not_pool";
    }
  }
  if (!m) {
    await run(env,
      `INSERT INTO members (whop_user_id, email, name, plan, status, audience, referred_by) VALUES (?, ?, ?, 'free', 'active', ?, ?)
       ON CONFLICT(whop_user_id) DO UPDATE SET email = COALESCE(excluded.email, members.email), name = COALESCE(excluded.name, members.name),
         audience = COALESCE(members.audience, excluded.audience), updated_at = datetime('now')`,
      x.userId, x.email, x.name, audience, ref);
    m = (await getMember(env, x.userId))!;
  }
  // A brand-new member who arrived through a referral link: record the referral row (referred_by alone never
  // credited the referrer). It activates, and the referrer gets +1 monitor, on this member's first paid payment.
  if (ref && !existed) await recordReferral(env, ref, m.id).catch((e) => logError(env, "whop_webhook:referral", e));
  return { m, claimedShell, claimedWorkspace };
}

/** Record one membership's state. Returns false for events that carry no membership id (legacy fallback path). */
async function setMembership(env: Env, memberId: number, x: ReturnType<typeof extract>, plan: string | null, live: boolean): Promise<boolean> {
  if (!x.membershipId) return false;
  await run(env,
    `INSERT INTO memberships (whop_membership_id, member_id, plan, status, updated_at) VALUES (?, ?, COALESCE(?, 'free'), ?, datetime('now'))
     ON CONFLICT(whop_membership_id) DO UPDATE SET member_id = excluded.member_id, plan = COALESCE(?, memberships.plan),
       status = excluded.status, updated_at = datetime('now')`,
    String(x.membershipId), memberId, plan, live ? "active" : "ended", plan);
  return true;
}

/** Derive the member's plan from the highest-ranked live membership; pause monitors beyond the new allowance. */
async function recompute(env: Env, m: MemberRow, reactivate: boolean): Promise<MemberRow> {
  const live = await all<{ whop_membership_id: string; plan: string }>(env,
    "SELECT whop_membership_id, plan FROM memberships WHERE member_id = ? AND status = 'active'", m.id);
  const best = live.sort((p, q) => (RANK[q.plan] ?? 0) - (RANK[p.plan] ?? 0))[0];
  const floor = compFloor(m);
  if (floor) {
    // Comped: the better of the comp and any live purchase; always active (there's no payment state to track).
    await run(env, "UPDATE members SET plan = ?, status = 'active', whop_membership_id = ?, updated_at = datetime('now') WHERE id = ?",
      higher(best?.plan, floor), best?.whop_membership_id ?? m.whop_membership_id, m.id);
  } else if (best) {
    // A membership (re)becoming valid means it's paid up: clear past_due. Otherwise keep the payment state we know.
    const status = reactivate || best.plan !== m.plan || !LIVE.includes(m.status) ? "active" : m.status;
    await run(env, "UPDATE members SET plan = ?, status = ?, whop_membership_id = ?, updated_at = datetime('now') WHERE id = ?", best.plan, status, best.whop_membership_id, m.id);
  } else {
    await run(env, "UPDATE members SET plan = 'free', status = 'inactive', updated_at = datetime('now') WHERE id = ?", m.id);
  }
  const plan = floor ? higher(best?.plan, floor) : best?.plan ?? "free";
  if ((RANK[plan] ?? 0) < (RANK[m.plan] ?? 0)) await pauseExtraMonitors(env, m.id, plan);
  return (await first<MemberRow>(env, `SELECT ${MEMBER_COLS} FROM members WHERE id = ?`, m.id))!;
}

/** Keep the plan's allowance (+ referral bonus) of monitors, oldest first; pause the rest. */
async function pauseExtraMonitors(env: Env, memberId: number, plan: string) {
  const keep = (PLAN_LIMITS[plan as Plan] ?? PLAN_LIMITS.free).monitors + (await bonusMonitors(env, memberId));
  await run(env,
    `UPDATE monitors SET active = 0 WHERE member_id = ? AND active = 1 AND id NOT IN (SELECT id FROM monitors WHERE member_id = ? AND active = 1 ORDER BY id LIMIT ?)`,
    memberId, memberId, keep);
}

/** A membership for `plan` became valid. */
async function grant(env: Env, x: ReturnType<typeof extract>, plan: string): Promise<{ before: MemberRow | null; after: MemberRow; changed: boolean; claimedShell: boolean }> {
  if (!x.userId) throw new Error("event without user id");
  const before = await getMember(env, x.userId);
  const { m, claimedShell } = await touchMember(env, x, { tier: (RANK[plan] ?? 0) > 0 ? "paid" : "free" });
  let after: MemberRow;
  if (await setMembership(env, m.id, x, plan, true)) {
    after = await recompute(env, m, true);
  } else {
    // No membership id: we can't tell memberships apart, so never let this event lower a live plan.
    if (before && LIVE.includes(before.status) && (RANK[plan] ?? 0) < (RANK[before.plan] ?? 0)) return { before, after: m, changed: false, claimedShell };
    await run(env, "UPDATE members SET plan = ?, status = 'active', updated_at = datetime('now') WHERE id = ?", higher(plan, compFloor(m)), m.id);
    after = (await getMember(env, x.userId))!;
  }
  return { before, after, changed: !before || before.plan !== after.plan || !LIVE.includes(before.status), claimedShell };
}

/** A membership ended. Only that membership is ended; the plan falls back to whatever else is still live. */
async function revoke(env: Env, x: ReturnType<typeof extract>, plan: string | null): Promise<void> {
  if (!x.userId) throw new Error("event without user id");
  const { m } = await touchMember(env, x);
  if (await setMembership(env, m.id, x, plan, false)) { await recompute(env, m, false); return; }
  // No membership id (shouldn't happen with Whop's payloads): fall back to ending the current plan (comped → the comp).
  const floor = compFloor(m);
  if (floor) {
    await run(env, "UPDATE members SET plan = ?, status = 'active', updated_at = datetime('now') WHERE id = ?", floor, m.id);
    if ((RANK[floor] ?? 0) < (RANK[m.plan] ?? 0)) await pauseExtraMonitors(env, m.id, floor);
    return;
  }
  await run(env, "UPDATE members SET plan = 'free', status = 'inactive', updated_at = datetime('now') WHERE id = ?", m.id);
  if (m.plan !== "free") await pauseExtraMonitors(env, m.id, "free");
}

export async function handleEvent(env: Env, evt: any) {
  const x = extract(evt);
  const map = planMap(env);
  const mapped = x.planId && Object.prototype.hasOwnProperty.call(map, x.planId) ? map[x.planId] : null;

  switch (x.type) {
    case "membership.activated":
    case "membership.went_valid": {
      if (mapped === "sprint") { // one-time service purchase: never changes the subscription plan or status
        const { m } = await touchMember(env, x, { tier: "paid" });
        // The sprint gets a project workspace (the member's own one, if they already have it), handed over in the intake email.
        const { ws } = await ensureWorkspace(env, m.id, { sprint: true });
        await sendHandover(env, ws, "sprint_intake", { name: x.name || "there" });
        return;
      }
      const plan = mapped && RANK[mapped] !== undefined ? mapped : "free";
      const { after, changed, claimedShell } = await grant(env, x, plan);
      if (RANK[after.plan] > 0 && LIVE.includes(after.status)) {
        // Paid: the tenant workspace is created now, and handed over in the welcome email.
        const { ws, created } = await ensureWorkspace(env, after.id);
        if (changed || created || claimedShell) await sendHandover(env, ws, "welcome_paid", { name: x.name || "there", plan: PLAN_TITLE[after.plan] ?? "Pro", perks: perks(after.plan) });
      } else if (changed && after.email && plan === "free") {
        await startOnboarding(env, (after.audience as Module) || "saas", after.email, { name: x.name || "there" }, after.id);
      }
      return;
    }
    case "membership.updated": {
      if (!mapped || mapped === "sprint" || RANK[mapped] === undefined) return;
      if (x.status === "canceled" || x.status === "expired" || x.status === "completed") await revoke(env, x, mapped);
      else if (!x.status || LIVE.includes(x.status)) {
        const { after, claimedShell } = await grant(env, x, mapped);
        if (RANK[after.plan] > 0 && LIVE.includes(after.status)) {
          const { ws, created } = await ensureWorkspace(env, after.id);
          if (created || claimedShell) await sendHandover(env, ws, "welcome_paid", { name: x.name || "there", plan: PLAN_TITLE[after.plan] ?? "Pro", perks: perks(after.plan) });
        }
      }
      return;
    }
    case "membership.deactivated":
    case "membership.went_invalid": {
      if (mapped === "sprint") return;
      await revoke(env, x, mapped && RANK[mapped] !== undefined ? mapped : null);
      return;
    }
    case "payment.succeeded":
    case "payment.failed": {
      // A payment can arrive before its membership event: create the member row so the payment is linked.
      const member = x.userId ? (await touchMember(env, x)).m : null;
      const cents = x.amount == null || !Number.isFinite(Number(x.amount)) ? null : Math.round(Number(x.amount) * 100);
      // Without a payment id the row can't be deduplicated (NULL never conflicts), so Whop's retries would double it.
      if (x.paymentId) await run(env,
        "INSERT INTO payments (whop_payment_id, member_id, amount_cents, currency, status, plan_id) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(whop_payment_id) DO UPDATE SET status = excluded.status, member_id = COALESCE(payments.member_id, excluded.member_id)",
        x.paymentId, member?.id ?? null, cents, String(x.currency || "usd").slice(0, 8), x.type === "payment.succeeded" ? "succeeded" : "failed", x.planId);
      if (!member) return;
      // Only a payment for the plan the member is actually on affects that plan (a failed Sprint charge doesn't).
      // Comped accounts have no payment state: a failed charge for something else never marks them past due.
      const forCurrentPlan = member.plan !== "free" && (!mapped || mapped === member.plan) && !compFloor(member);
      if (x.type === "payment.succeeded") {
        if (cents == null || cents > 0) await activateReferral(env, member.id); // a $0 "payment" (free plan) isn't a paid conversion
        if (forCurrentPlan && member.status === "past_due") await run(env, "UPDATE members SET status = 'active' WHERE id = ?", member.id);
      } else if (forCurrentPlan && LIVE.includes(member.status)) {
        await run(env, "UPDATE members SET status = 'past_due' WHERE id = ?", member.id);
        if (member.email) await sendTransactional(env, "payment_failed", member.email, { name: x.name || "there", plan: PLAN_TITLE[member.plan] ?? "Pro" }, { memberId: member.id });
      }
      return;
    }
    default:
      return; // ignore other events (still recorded in `events`)
  }
}

function perks(plan: string) {
  const l = PLAN_LIMITS[plan as Plan];
  const q = LEADS_QUOTA[plan];
  return [...(q ? [`- ${q.perMonth} evidence leads a month (a weekly pack), CSV and ready openers`, ...(q.claims ? [`- 30-day exclusive claims on up to ${q.claims} stores`, "- Warm requests: store owners in your countries who asked for help on their report"] : []), "- First step: open Leads in your workspace and choose your country and the work you do. Your first pack follows straight away."] : []),`- ${l.monitors} monitored sites (weekly re-scans + alerts)`, `- ${l.auditsPerPeriod} on-demand audits / month`, "- Full history + CSV export", ...(l.whiteLabel ? ["- White-label reports with your logo"] : [])].join("\n");
}
