import type { Env, Module } from "../env";
import { MODULES } from "../env";
import { first, logError, run } from "../lib/db";
import { json } from "../lib/http";
import { verifyStandardWebhook } from "./verify";
import { planMap } from "../whop/entitlements";
import { sendTransactional, startOnboarding } from "../mail/sequences";
import { activateReferral } from "../growth/referrals";
import { PLAN_LIMITS } from "../lib/usage";

/** POST /webhooks/whop — verify, dedupe on webhook-id, process fast (DB only), mail goes via outbox. */
export async function whopWebhook(req: Request, env: Env): Promise<Response> {
  const raw = await req.text();
  const h = { id: req.headers.get("webhook-id"), timestamp: req.headers.get("webhook-timestamp"), signature: req.headers.get("webhook-signature") };
  if (!(await verifyStandardWebhook(env.WHOP_WEBHOOK_SECRET, h, raw))) return json({ error: "invalid signature" }, 401);

  let evt: any;
  try { evt = JSON.parse(raw); } catch { return json({ error: "bad json" }, 400); }
  await run(env, "INSERT OR IGNORE INTO events (webhook_id, type, payload_json) VALUES (?, ?, ?)", h.id, evt.type ?? "", raw.slice(0, 50000));
  const row = await first<{ processed_at: string | null }>(env, "SELECT processed_at FROM events WHERE webhook_id = ?", h.id);
  if (row?.processed_at) return json({ ok: true, duplicate: true });

  try {
    await handleEvent(env, evt);
    await run(env, "UPDATE events SET processed_at = datetime('now'), error = NULL WHERE webhook_id = ?", h.id);
    return json({ ok: true });
  } catch (e) {
    await run(env, "UPDATE events SET error = ? WHERE webhook_id = ?", String(e).slice(0, 500), h.id);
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

async function upsertMember(env: Env, x: ReturnType<typeof extract>, plan: string | null, status: string) {
  if (!x.userId) throw new Error("event without user id");
  const before = await first<{ id: number; plan: string; status: string }>(env, "SELECT id, plan, status FROM members WHERE whop_user_id = ?", x.userId);
  const audience = MODULES.includes(x.metadata?.audience) ? x.metadata.audience : null;
  await run(env,
    `INSERT INTO members (whop_user_id, whop_membership_id, email, name, plan, status, audience, referred_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(whop_user_id) DO UPDATE SET
       whop_membership_id = COALESCE(excluded.whop_membership_id, members.whop_membership_id),
       email = COALESCE(excluded.email, members.email), name = COALESCE(excluded.name, members.name),
       plan = excluded.plan, status = excluded.status, audience = COALESCE(members.audience, excluded.audience), updated_at = datetime('now')`,
    x.userId, x.membershipId, x.email, x.name, plan ?? before?.plan ?? "free", status, audience, x.metadata?.ref ?? null);
  const after = (await first<{ id: number; plan: string; email: string | null; audience: string | null }>(env, "SELECT id, plan, email, audience FROM members WHERE whop_user_id = ?", x.userId))!;
  return { before, after };
}

export async function handleEvent(env: Env, evt: any) {
  const x = extract(evt);
  const mapped = x.planId ? planMap(env)[x.planId] ?? null : null;

  switch (x.type) {
    case "membership.activated":
    case "membership.went_valid": {
      if (mapped === "sprint") { // one-time service purchase
        const { after } = await upsertMember(env, x, null, "active");
        if (after.email) await sendTransactional(env, "sprint_intake", after.email, { name: x.name || "there" }, { memberId: after.id });
        return;
      }
      const plan = mapped ?? "free";
      const { before, after } = await upsertMember(env, x, plan, "active");
      const upgraded = !before || before.plan !== plan || before.status !== "active";
      if (upgraded && after.email) {
        if (plan === "free") await startOnboarding(env, (after.audience as Module) || "saas", after.email, { name: x.name || "there" }, after.id);
        else await sendTransactional(env, "welcome_paid", after.email, { name: x.name || "there", plan: plan === "pro" ? "Pro" : "Agency", perks: perks(plan) }, { memberId: after.id });
      }
      return;
    }
    case "membership.updated": {
      if (mapped && mapped !== "sprint") await upsertMember(env, x, mapped, x.status === "canceled" || x.status === "expired" ? "inactive" : "active");
      return;
    }
    case "membership.deactivated":
    case "membership.went_invalid": {
      if (mapped === "sprint") return;
      const { after } = await upsertMember(env, x, "free", "inactive");
      // Keep the free allowance of monitors, pause the rest (oldest kept).
      await run(env,
        `UPDATE monitors SET active = 0 WHERE member_id = ? AND id NOT IN (SELECT id FROM monitors WHERE member_id = ? AND active = 1 ORDER BY id LIMIT ?)`,
        after.id, after.id, PLAN_LIMITS.free.monitors);
      return;
    }
    case "payment.succeeded":
    case "payment.failed": {
      const member = x.userId ? await first<{ id: number; email: string | null; plan: string }>(env, "SELECT id, email, plan FROM members WHERE whop_user_id = ?", x.userId) : null;
      const cents = x.amount == null ? null : Math.round(Number(x.amount) * 100);
      await run(env,
        "INSERT INTO payments (whop_payment_id, member_id, amount_cents, currency, status, plan_id) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(whop_payment_id) DO UPDATE SET status = excluded.status",
        x.paymentId, member?.id ?? null, cents, x.currency, x.type === "payment.succeeded" ? "succeeded" : "failed", x.planId);
      if (x.type === "payment.succeeded" && member) await activateReferral(env, member.id);
      if (x.type === "payment.failed" && member?.email) {
        await run(env, "UPDATE members SET status = 'past_due' WHERE id = ?", member.id);
        await sendTransactional(env, "payment_failed", member.email, { name: x.name || "there", plan: member.plan }, { memberId: member.id });
      }
      return;
    }
    default:
      return; // ignore other events (still recorded in `events`)
  }
}

function perks(plan: string) {
  const l = PLAN_LIMITS[plan as "pro" | "agency"];
  return [`- ${l.monitors} monitored sites (weekly re-scans + alerts)`, `- ${l.auditsPerPeriod} on-demand audits / month`, "- Full history + CSV export", ...(l.whiteLabel ? ["- White-label reports with your logo"] : [])].join("\n");
}
