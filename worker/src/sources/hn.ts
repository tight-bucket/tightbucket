import type { Env } from "../env";
import { logError } from "../lib/db";
import { domainOf } from "../lib/util";
import { NOT_PROSPECTS, addSignal, upsertCompany } from "./companies";

/** Show HN / Launch HN posts with a product URL → fresh SaaS launches (public Algolia API). */
export async function pollHn(env: Env): Promise<number> {
  const since = Math.floor(Date.now() / 1000) - 26 * 3600;
  try {
    const res = await fetch(`https://hn.algolia.com/api/v1/search_by_date?tags=show_hn&numericFilters=created_at_i>${since}&hitsPerPage=50`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return 0;
    const data: any = await res.json();
    let n = 0;
    for (const h of data.hits ?? []) {
      if (!h.url || (h.points ?? 0) < 3) continue;
      let d: string;
      try { d = domainOf(h.url); } catch { continue; }
      if (NOT_PROSPECTS.test(d)) continue;
      const cid = await upsertCompany(env, d, { name: String(h.title || "").replace(/^Show HN:\s*/i, "").slice(0, 80), audience: "saas", source: "hn" });
      await addSignal(env, cid, "launched", 0.5, `Show HN (${h.points} pts)`, `https://news.ycombinator.com/item?id=${h.objectID}`);
      n++;
    }
    return n;
  } catch (e) { await logError(env, "hn", e); return 0; }
}
