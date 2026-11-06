import type { Env } from "./env";
import { first, getSetting, setSetting, all } from "./lib/db";
import { hashPick } from "./lib/util";

export const EXPERIMENTS = {
  cold_email_v1: ["A", "B"],
  linkedin_msg_v1: ["A", "B"],
} as const;
export type ExperimentId = keyof typeof EXPERIMENTS;

export const variantFor = (exp: ExperimentId, seed: string | number) => hashPick(`${exp}:${seed}`, [...EXPERIMENTS[exp]]);

export async function variantStats(env: Env) {
  return all(env, `SELECT channel, variant, COUNT(*) AS n,
      SUM(CASE WHEN status IN ('sent','accepted','replied','positive') THEN 1 ELSE 0 END) AS sent,
      SUM(CASE WHEN status = 'accepted' THEN 1 ELSE 0 END) AS accepted,
      SUM(CASE WHEN status IN ('replied','positive') THEN 1 ELSE 0 END) AS replied,
      SUM(CASE WHEN status = 'positive' THEN 1 ELSE 0 END) AS positive
    FROM touches WHERE step = 1 AND created_at > datetime('now','-60 days') GROUP BY channel, variant`);
}

export interface Gate { id: string; label: string; value: number | null; threshold: string; status: "ok" | "warn" | "stop" | "insufficient"; action: string }

/** Kill/scale gates from the plan (§9). Only safety gates act automatically; the rest inform the human. */
export async function evaluateGates(env: Env): Promise<Gate[]> {
  const n = async (sql: string) => (await first<{ n: number }>(env, sql))?.n ?? 0;
  const coldSent = await n("SELECT COUNT(*) AS n FROM outbox WHERE class = 'cold' AND status IN ('sent','failed') AND sent_at > datetime('now','-14 days')");
  // A rejected recipient (SMTP 550 at send time) is a bounce too: those rows are 'failed' with sent_at stamped.
  const coldBounced = await n("SELECT COUNT(*) AS n FROM outbox WHERE class = 'cold' AND status IN ('sent','failed') AND error LIKE 'bounced%' AND sent_at > datetime('now','-14 days')");
  const emailTouches = await n("SELECT COUNT(*) AS n FROM touches WHERE channel = 'email' AND step = 1 AND status != 'queued' AND created_at > datetime('now','-30 days')");
  const emailReplies = await n("SELECT COUNT(*) AS n FROM touches WHERE channel = 'email' AND step = 1 AND status IN ('replied','positive') AND created_at > datetime('now','-30 days')");
  const liSent = await n("SELECT COUNT(*) AS n FROM touches WHERE channel = 'linkedin' AND status IN ('sent','accepted','replied','positive') AND created_at > datetime('now','-30 days')");
  const liAcc = await n("SELECT COUNT(*) AS n FROM touches WHERE channel = 'linkedin' AND status IN ('accepted','replied','positive') AND created_at > datetime('now','-30 days')");
  const instant = await n("SELECT COUNT(*) AS n FROM audits WHERE source = 'instant' AND created_at > datetime('now','-30 days')");
  const captured = await n("SELECT COUNT(*) AS n FROM contacts WHERE email_source = 'optin' AND created_at > datetime('now','-30 days')");
  const members = await n("SELECT COUNT(*) AS n FROM members WHERE comped = 0 AND created_at > datetime('now','-60 days')");
  const paid = await n("SELECT COUNT(*) AS n FROM members WHERE plan IN ('pro','agency','leads','leads_pro') AND comped = 0 AND created_at > datetime('now','-60 days')");
  const errors = await n("SELECT COUNT(*) AS n FROM errors WHERE at > datetime('now','-1 day')");
  const gmail = await getSetting(env, "google_status");
  const postal = await getSetting(env, "postal_address");
  const liExp = await getSetting(env, "linkedin_expires");
  const liDays = liExp ? Math.floor((Date.parse(liExp) - Date.now()) / 86_400_000) : null;

  const pct = (a: number, b: number) => (b ? Math.round((1000 * a) / b) / 10 : null);
  const gate = (id: string, label: string, num: number, den: number, minDen: number, bad: (v: number) => boolean, warnOnly: boolean, threshold: string, action: string): Gate => {
    const v = pct(num, den);
    if (den < minDen || v === null) return { id, label, value: v, threshold, status: "insufficient", action: `Need ${minDen}+ samples (have ${den})` };
    return { id, label, value: v, threshold, status: bad(v) ? (warnOnly ? "warn" : "stop") : "ok", action: bad(v) ? action : "—" };
  };
  const gates: Gate[] = [
    { id: "gmail", label: "Gmail connected", value: null, threshold: "ok", status: gmail === "ok" ? "ok" : "stop", action: gmail === "ok" ? "—" : "Reconnect Gmail in Health" },
    gate("bounce", "Cold bounce rate (14d)", coldBounced, coldSent, 30, (v) => v > 5, false, "≤5%", "Cold email auto-paused. Clean list sources / verify emails."),
    gate("reply", "Cold reply rate (30d)", emailReplies, emailTouches, 100, (v) => v < 1, true, "≥1%", "Rewrite step-1 template or tighten targeting."),
    gate("li_accept", "LinkedIn acceptance (30d)", liAcc, liSent, 50, (v) => v < 20, true, "≥20%", "Target smaller companies / warmer roles; engage with posts before connecting."),
    gate("capture", "Instant audit → email capture", captured, instant, 200, (v) => v < 5, true, "≥5%", "Move email capture higher on report; sharpen the re-scan promise."),
    gate("paid_conv", "Free → paid (60d cohort)", paid, members, 100, (v) => v < 2, true, "≥2%", "Revisit Pro value (monitor frequency, competitor tracking) or price."),
    { id: "postal", label: "Postal address set (marketing email)", value: null, threshold: "set", status: postal ? "ok" : "stop", action: postal ? "—" : "Set it in Health; nurture and cold mail are held until then" },
    { id: "li_token", label: "LinkedIn token (days left)", value: liDays, threshold: ">7", status: liDays === null ? "insufficient" : liDays <= 0 ? "stop" : liDays <= 7 ? "warn" : "ok", action: liDays === null ? "Not connected (optional)" : liDays <= 7 ? "Reconnect LinkedIn in Health" : "—" },
    { id: "errors", label: "Errors (24h)", value: errors, threshold: "<50", status: errors >= 50 ? "warn" : "ok", action: errors >= 50 ? "Check Health → errors" : "—" },
  ];
  const bounce = gates.find((g) => g.id === "bounce")!;
  if (bounce.status === "stop" && (await getSetting(env, "kill_cold")) !== "1") await setSetting(env, "kill_cold", "1");
  return gates;
}
