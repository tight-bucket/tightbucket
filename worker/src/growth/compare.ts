import type { Env } from "../env";
import { run } from "../lib/db";
import { HttpError } from "../lib/http";
import { domainOf, normalizeUrl } from "../lib/util";
import { loadAudit, runAudit, type StoredAudit } from "../audit/runner";

/** Competitor comparison: audits the competitor with the same module (reusing a <7-day-old audit),
 *  records the pair, and the competitor becomes a new inbound-sourced company (compare loop). */
export async function compareAudit(env: Env, slug: string, competitor: string, memberId: number | null = null, charge?: () => Promise<void>): Promise<{ base: StoredAudit; other: StoredAudit }> {
  const base = await loadAudit(env, slug);
  if (!base) throw new HttpError(404, "Report not found");
  // Validate cheaply BEFORE spending an audit (and the caller's quota): bad URL or the same site → 400.
  if (domainOf(normalizeUrl(competitor)) === base.domain) throw new HttpError(400, "That's the same site");
  if (charge) await charge();
  const other = await runAudit(env, { url: competitor, module: base.module, source: "compare", memberId, reuseHours: 24 * 7 });
  if (other.domain === base.domain) throw new HttpError(400, "That's the same site");
  await run(env, "INSERT INTO compares (audit_id, competitor_domain, competitor_slug) VALUES (?, ?, ?)", base.id, other.domain, other.slug);
  return { base, other };
}
