import type { Env } from "./env";
import { all, batch, run } from "./lib/db";

export interface PriorityInput {
  icpFit: number;
  signals: { type: string; strength: number; ageDays: number }[];
  auditScore: number | null;
  hasEmail: boolean;
}

/** Priority = fit × (decayed signal strength + leak size) + reachability. Pure → unit-tested. */
export function priorityScore(i: PriorityInput): number {
  const sig = Math.min(2, i.signals.reduce((n, s) => n + s.strength * Math.exp(-Math.max(0, s.ageDays) / 30), 0));
  const leak = i.auditScore == null ? 0 : ((100 - i.auditScore) / 100) * 0.8;
  return Math.round((i.icpFit * (sig + leak) + (i.hasEmail ? 0.2 : 0)) * 1000) / 1000;
}

export async function recomputePriorities(env: Env, limit = 300): Promise<number> {
  await run(env, "UPDATE companies SET status = 'new', updated_at = datetime('now') WHERE status = 'retired' AND updated_at < datetime('now','-90 days')");
  const rows = await all<any>(env, `
    SELECT c.id, c.icp_fit, c.priority,
      (SELECT score FROM audits a WHERE a.company_id = c.id ORDER BY a.id DESC LIMIT 1) AS audit_score,
      EXISTS (SELECT 1 FROM contacts k WHERE k.company_id = c.id AND k.email IS NOT NULL AND k.verified >= 0
              AND NOT EXISTS (SELECT 1 FROM optouts o WHERE o.email = lower(k.email))) AS has_email,
      (SELECT json_group_array(json_object('type', s.type, 'strength', s.strength, 'age', julianday('now') - julianday(s.seen_at)))
         FROM signals s WHERE s.company_id = c.id) AS sigs
    FROM companies c WHERE c.status IN ('new','queued') ORDER BY c.updated_at DESC LIMIT ?`, limit);
  // Write only rows whose priority moved (each update also rewrites idx_companies_priority: 2 billed rows).
  const stmts: [string, ...unknown[]][] = [];
  for (const r of rows) {
    const signals = (JSON.parse(r.sigs || "[]") as any[]).map((s) => ({ type: s.type, strength: s.strength, ageDays: s.age }));
    const p = priorityScore({ icpFit: r.icp_fit ?? 0.5, signals, auditScore: r.audit_score, hasEmail: !!r.has_email });
    if (Math.abs((Number(r.priority) || 0) - p) >= 0.01) stmts.push(["UPDATE companies SET priority = ? WHERE id = ?", p, r.id]);
  }
  for (let i = 0; i < stmts.length; i += 100) await batch(env, stmts.slice(i, i + 100));
  return stmts.length;
}
