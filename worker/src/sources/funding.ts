import type { Env, Module } from "../env";
import { MODULES } from "../env";
import { domainOf } from "../lib/util";
import { NOT_PROSPECTS, addSignal, upsertCompany } from "./companies";
import { fetchFeed } from "./rss";
import { BRAND } from "../brand";

/** Funding-news RSS feeds (configure FUNDING_FEEDS). Only items that link to the company's own site are used. */
export async function pollFunding(env: Env): Promise<number> {
  let feeds: { url: string; module?: Module }[] = [];
  try { feeds = JSON.parse(env.FUNDING_FEEDS || "[]"); } catch { return 0; }
  let n = 0;
  for (const f of feeds.slice(0, 5)) {
    const publisher = (() => { try { return domainOf(f.url); } catch { return ""; } })();
    for (const it of await fetchFeed(f.url, `${BRAND.name}Bot/1.0`)) {
      if (!/\b(raises?|raised|funding|seed|series [a-c])\b/i.test(it.title)) continue;
      const urls = [...it.summary.matchAll(/href="(https?:\/\/[^"]+)"/g)].map((m) => m[1]);
      const site = urls.map((u) => { try { return domainOf(u); } catch { return ""; } }).find((d) => d && d !== publisher && !NOT_PROSPECTS.test(d));
      if (!site) continue;
      const cid = await upsertCompany(env, site, { audience: f.module && MODULES.includes(f.module) ? f.module : "saas", source: "funding" });
      await addSignal(env, cid, "funded", 0.7, it.title.slice(0, 150), it.link);
      n++;
    }
  }
  return n;
}
