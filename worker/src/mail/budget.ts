import type { Env } from "../env";
import { all } from "../lib/db";

export type MailClass = "transactional" | "reply" | "digest" | "nurture" | "cold";
export const CLASS_PRIORITY: Record<MailClass, number> = { transactional: 1, reply: 2, digest: 3, nurture: 3, cold: 4 };

/** Per-run mail budget: ONE grouped count over the last 24h (served by idx_outbox_sent), then tracked in memory.
 *  (Counting per message cost up to 3 range scans per email: ~2.6M billed reads/day at 400 emails/day.) */
export async function mailBudget(env: Env) {
  const rows = await all<{ class: MailClass; n: number }>(env,
    "SELECT class, COUNT(*) AS n FROM outbox WHERE status = 'sent' AND sent_at > datetime('now','-1 day') GROUP BY class");
  const by = new Map<string, number>(rows.map((r) => [r.class, Number(r.n) || 0]));
  const sum = (cls: MailClass[]) => cls.reduce((n, c) => n + (by.get(c) ?? 0), 0);
  const cap = Number(env.EMAIL_DAILY_CAP || 400);
  // Transactional + replies get the last 10% reserved; bulk classes stop earlier.
  const bulkCap = Math.floor(cap * 0.9);
  return {
    check(cls: MailClass): { ok: boolean; reason?: string } {
      const total = [...by.values()].reduce((a, b) => a + b, 0);
      if (total >= cap) return { ok: false, reason: "daily cap" };
      if (cls === "transactional" || cls === "reply") return { ok: true };
      if (total >= bulkCap) return { ok: false, reason: "reserved for transactional" };
      if (cls === "cold" && sum(["cold"]) >= Number(env.EMAIL_CAP_COLD || 40)) return { ok: false, reason: "cold cap" };
      if ((cls === "nurture" || cls === "digest") && sum(["nurture", "digest"]) >= Number(env.EMAIL_CAP_NURTURE || 300)) return { ok: false, reason: "nurture cap" };
      return { ok: true };
    },
    record(cls: MailClass) { by.set(cls, (by.get(cls) ?? 0) + 1); },
  };
}

export async function budgetFor(env: Env, cls: MailClass): Promise<{ ok: boolean; reason?: string }> {
  return (await mailBudget(env)).check(cls);
}
