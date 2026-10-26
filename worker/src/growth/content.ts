import type { Env, Module } from "../env";
import { all, run } from "../lib/db";
import { generate, parseJsonLoose } from "../llm";
import { MODULE_LABEL } from "../render/report";
import { BRAND } from "../brand";
import { signer } from "../lib/identity";
import { CHECK_TITLE } from "../audit/registry";

/** Weekly content drafts from REAL aggregate audit data (anonymised). Human approves → scheduler posts. */
export async function weeklyContentDrafts(env: Env): Promise<number> {
  const rows = await all<{ module: Module; check_id: string; n: number; fails: number }>(env, `
    SELECT a.module, j.key AS check_id, COUNT(*) AS n, SUM(CASE WHEN j.value = 0 THEN 1 ELSE 0 END) AS fails
    FROM audits a, json_each(a.checks) j WHERE a.created_at > datetime('now','-7 days') AND a.checks IS NOT NULL
    GROUP BY a.module, j.key HAVING n >= 10 ORDER BY (fails * 1.0 / n) DESC LIMIT 6`);
  const stats = rows.map((r) => ({ ...r, title: CHECK_TITLE.get(r.check_id) ?? r.check_id }));
  if (!stats.length) return 0;
  const facts = stats.map((s) => `${MODULE_LABEL[s.module]}: ${Math.round((100 * s.fails) / s.n)}% of ${s.n} sites fail "${s.title}"`).join("\n");
  const out = parseJsonLoose<{ linkedin: string[]; x: string[] }>(await generate(env, {
    system: `You write data-led posts for ${signer(env)}, founder of ${BRAND.name}. Use ONLY the stats provided; never invent numbers. Hook in line 1, one practical fix, no hashtags spam (max 2), no emojis walls. Return JSON {"linkedin":[2 posts ≤1200 chars],"x":[2 posts ≤270 chars]}.`,
    prompt: `This week's anonymised audit stats:\n${facts}\n\nThe free tool lives at ${env.SITE_URL}.`,
    maxTokens: 900, temperature: 0.6,
  }));
  const posts = out ?? {
    linkedin: stats.slice(0, 2).map((s) => `${Math.round((100 * s.fails) / s.n)}% of the ${s.n} ${MODULE_LABEL[s.module].replace(" Report", "")} audits we ran this week failed one check: "${s.title}".\n\nIt's usually a quick fix. Check yours free: ${env.SITE_URL}`),
    x: stats.slice(0, 2).map((s) => `${Math.round((100 * s.fails) / s.n)}% of ${s.n} sites we scanned this week fail "${s.title}". Free check: ${env.SITE_URL}`),
  };
  let n = 0;
  // LLM output is untrusted JSON: keep only non-empty strings, capped to each channel's length.
  const clean = (v: unknown, max: number) => (Array.isArray(v) ? v : []).filter((x): x is string => typeof x === "string" && x.trim().length > 0).slice(0, 4).map((x) => x.trim().slice(0, max));
  for (const body of clean(posts.linkedin, 2900)) { await run(env, "INSERT INTO content_items (channel, body, source_ref) VALUES ('linkedin', ?, 'weekly_stats')", body); n++; }
  for (const body of clean(posts.x, 280)) { await run(env, "INSERT INTO content_items (channel, body, source_ref) VALUES ('x', ?, 'weekly_stats')", body); n++; }
  return n;
}
