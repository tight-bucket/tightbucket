import type { Env } from "../env";
import { first } from "../lib/db";

export type MailClass = "transactional" | "reply" | "digest" | "nurture" | "cold";
export const CLASS_PRIORITY: Record<MailClass, number> = { transactional: 1, reply: 2, digest: 3, nurture: 3, cold: 4 };

/** Rolling-24h budget shared with the owner's manual Gmail use (personal Gmail ≈ 500/day). */
export async function sentLast24h(env: Env, classes?: MailClass[]): Promise<number> {
  const where = classes?.length ? `AND class IN (${classes.map(() => "?").join(",")})` : "";
  const r = await first<{ n: number }>(env, `SELECT COUNT(*) AS n FROM outbox WHERE status = 'sent' AND sent_at > datetime('now','-1 day') ${where}`, ...(classes ?? []));
  return r?.n ?? 0;
}

export async function budgetFor(env: Env, cls: MailClass): Promise<{ ok: boolean; reason?: string }> {
  const total = await sentLast24h(env);
  const cap = Number(env.EMAIL_DAILY_CAP || 400);
  // Transactional + replies get the last 10% reserved; bulk classes stop earlier.
  const bulkCap = Math.floor(cap * 0.9);
  if (total >= cap) return { ok: false, reason: "daily cap" };
  if (cls === "transactional" || cls === "reply") return { ok: true };
  if (total >= bulkCap) return { ok: false, reason: "reserved for transactional" };
  if (cls === "cold" && (await sentLast24h(env, ["cold"])) >= Number(env.EMAIL_CAP_COLD || 40)) return { ok: false, reason: "cold cap" };
  if ((cls === "nurture" || cls === "digest") && (await sentLast24h(env, ["nurture", "digest"])) >= Number(env.EMAIL_CAP_NURTURE || 300)) return { ok: false, reason: "nurture cap" };
  return { ok: true };
}
