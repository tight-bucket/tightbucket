import type { Env, Module } from "../env";
import { all, logError, run } from "../lib/db";
import { addSignal, upsertCompany } from "./companies";

/** Hiring signals from PUBLIC job-board APIs (no auth, no scraping):
 *  Greenhouse boards-api, Lever postings API, Ashby posting-api. Boards are seeded in the cockpit. */
export const ROLE_SIGNALS: { re: RegExp; type: string; module: Module; strength: number }[] = [
  { re: /\b(sdr|bdr|sales development|business development rep|account executive|head of sales|vp sales|revops|revenue operations)\b/i, type: "hiring_sales", module: "sales", strength: 0.8 },
  { re: /\b(customer success|onboarding|implementation manager|support engineer|retention)\b/i, type: "hiring_cs", module: "saas", strength: 0.6 },
  { re: /\b(e-?commerce|shopify|cro\b|conversion rate|growth market|performance market|dtc|d2c)\b/i, type: "hiring_ecom", module: "ecom", strength: 0.7 },
  { re: /\b(account manager|client services|new business|agency growth)\b/i, type: "hiring_agency", module: "agency", strength: 0.4 },
];

interface Job { title: string; url: string }

export async function fetchBoard(provider: string, slug: string): Promise<Job[]> {
  const s = encodeURIComponent(slug);
  const get = async (u: string) => { const r = await fetch(u, { signal: AbortSignal.timeout(8000) }); if (!r.ok) throw new Error(`${provider}/${slug} ${r.status}`); return r.json() as Promise<any>; };
  if (provider === "greenhouse") return ((await get(`https://boards-api.greenhouse.io/v1/boards/${s}/jobs`)).jobs ?? []).map((j: any) => ({ title: j.title, url: j.absolute_url }));
  if (provider === "lever") return ((await get(`https://api.lever.co/v0/postings/${s}?mode=json`)) ?? []).map((j: any) => ({ title: j.text, url: j.hostedUrl }));
  if (provider === "ashby") return ((await get(`https://api.ashbyhq.com/posting-api/job-board/${s}`)).jobs ?? []).map((j: any) => ({ title: j.title, url: j.jobUrl }));
  throw new Error(`unknown provider ${provider}`);
}

export function classifyJobs(jobs: Job[]) {
  const hits: { type: string; module: Module; strength: number; job: Job }[] = [];
  for (const sig of ROLE_SIGNALS) {
    const job = jobs.find((j) => sig.re.test(j.title));
    if (job) hits.push({ type: sig.type, module: sig.module, strength: sig.strength, job });
  }
  return hits;
}

export async function pollAts(env: Env, maxBoards = 15): Promise<number> {
  const boards = await all<any>(env, "SELECT * FROM ats_boards WHERE active = 1 AND domain IS NOT NULL ORDER BY COALESCE(last_polled, '1970') LIMIT ?", maxBoards);
  let n = 0;
  for (const b of boards) {
    try {
      const hits = classifyJobs(await fetchBoard(b.provider, b.slug));
      if (hits.length) {
        const cid = await upsertCompany(env, b.domain, { name: b.company_name, audience: hits[0].module, source: "ats" });
        for (const h of hits) await addSignal(env, cid, h.type, h.strength, h.job.title, h.job.url);
        n += hits.length;
      }
      await run(env, "UPDATE ats_boards SET last_polled = datetime('now') WHERE id = ?", b.id);
    } catch (e) {
      await run(env, "UPDATE ats_boards SET last_polled = datetime('now'), active = CASE WHEN ? LIKE '%404%' THEN 0 ELSE active END WHERE id = ?", String(e), b.id);
      await logError(env, "ats", e);
    }
  }
  return n;
}
