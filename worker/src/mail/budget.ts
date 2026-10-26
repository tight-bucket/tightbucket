import type { Env } from "../env";
import { all } from "../lib/db";

export type MailClass = "transactional" | "reply" | "digest" | "nurture" | "cold";
export const CLASS_PRIORITY: Record<MailClass, number> = { transactional: 1, reply: 2, digest: 3, nurture: 3, cold: 4 };

/** Limits for one SMTP lane (see mailboxes.ts). The Gmail lane uses the EMAIL_* vars. */
export interface LaneLimits { coldDaily: number; hourly: number }

/** Per-run mail budget: ONE grouped query over the last 24h (served by idx_outbox_sent), then tracked in memory.
 *  Counts are per lane: Gmail's caps never borrow from an SMTP mailbox's, and vice versa. */
export async function mailBudget(env: Env) {
  const rows = await all<{ class: MailClass; lane: string; n: number; h: number; last: string | null }>(env,
    `SELECT class, COALESCE(mailbox,'gmail') AS lane, COUNT(*) AS n,
       SUM(CASE WHEN sent_at > datetime('now','-1 hour') THEN 1 ELSE 0 END) AS h, MAX(sent_at) AS last
     FROM outbox WHERE status = 'sent' AND sent_at > datetime('now','-1 day') GROUP BY class, lane`);
  const day = new Map<string, number>(); // `${lane}|${class}`
  const hour = new Map<string, number>(); // lane
  const last = new Map<string, number>(); // `${lane}|${class}` → epoch ms
  for (const r of rows) {
    day.set(`${r.lane}|${r.class}`, Number(r.n) || 0);
    hour.set(r.lane, (hour.get(r.lane) ?? 0) + (Number(r.h) || 0));
    const t = r.last ? Date.parse(`${r.last.replace(" ", "T")}Z`) : 0;
    last.set(`${r.lane}|${r.class}`, t);
  }
  const sumLane = (lane: string, cls?: MailClass[]) =>
    [...day.entries()].filter(([k]) => k.startsWith(`${lane}|`) && (!cls || cls.includes(k.split("|")[1] as MailClass))).reduce((n, [, v]) => n + v, 0);

  const cap = Number(env.EMAIL_DAILY_CAP || 400);
  const bulkCap = Math.floor(cap * 0.9); // Gmail: transactional + replies get the last 10%

  return {
    check(cls: MailClass, lane = "gmail", limits?: LaneLimits): { ok: boolean; reason?: string } {
      if (lane !== "gmail") {
        if (!limits) return { ok: false, reason: "unknown lane" };
        // Hourly ceiling covers everything the mailbox sends (the provider counts every message).
        if ((hour.get(lane) ?? 0) >= limits.hourly) return { ok: false, reason: "hourly cap" };
        if (cls === "cold" || cls === "nurture") {
          if (sumLane(lane, ["cold", "nurture"]) >= limits.coldDaily) return { ok: false, reason: "lane daily cap" };
        }
        return { ok: true };
      }
      const total = sumLane("gmail");
      if (total >= cap) return { ok: false, reason: "daily cap" };
      if (cls === "transactional" || cls === "reply") return { ok: true };
      if (total >= bulkCap) return { ok: false, reason: "reserved for transactional" };
      if (cls === "cold" && sumLane("gmail", ["cold"]) >= Number(env.EMAIL_CAP_COLD || 40)) return { ok: false, reason: "cold cap" };
      if ((cls === "nurture" || cls === "digest") && sumLane("gmail", ["nurture", "digest"]) >= Number(env.EMAIL_CAP_NURTURE || 300)) return { ok: false, reason: "nurture cap" };
      return { ok: true };
    },
    record(cls: MailClass, lane = "gmail") {
      day.set(`${lane}|${cls}`, (day.get(`${lane}|${cls}`) ?? 0) + 1);
      hour.set(lane, (hour.get(lane) ?? 0) + 1);
      last.set(`${lane}|${cls}`, Date.now());
    },
    /** Epoch ms of the lane's most recent send (of these classes) in the last 24h; 0 = none. */
    lastSent(lane: string, cls: MailClass[] = ["transactional", "reply", "digest", "nurture", "cold"]) {
      return Math.max(0, ...cls.map((c) => last.get(`${lane}|${c}`) ?? 0));
    },
    sentToday(lane: string, cls?: MailClass[]) { return sumLane(lane, cls); },
  };
}

export async function budgetFor(env: Env, cls: MailClass): Promise<{ ok: boolean; reason?: string }> {
  return (await mailBudget(env)).check(cls);
}
