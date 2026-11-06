import { leakIndexSitemapUrls } from "./leakIndex";
import type { Env, Module } from "../env";
import { MODULES } from "../env";
import { all, first, run } from "../lib/db";
import { escapeHtml } from "../lib/util";
import { layout } from "../render/layout";
import { MODULE_LABEL } from "../render/report";

/** Programmatic benchmark pages ("State of SaaS signup forms — 2026-10") from monthly data reports.
 *  Drafted automatically, published only after human approval (quality gate against thin content). */
export async function draftBenchmarkPages(env: Env, stats: any) {
  for (const m of MODULES) {
    const mod = (stats.byModule ?? []).find((x: any) => x.module === m);
    if (!mod || mod.n < 30) continue;
    const slug = `state-of-${m}-${stats.period}`;
    await run(env, "INSERT OR IGNORE INTO pages (type, slug, template_id, title, data_json) VALUES ('benchmark', ?, 'benchmark_v1', ?, ?)",
      slug, `${MODULE_LABEL[m].replace(" Report", "")} Benchmarks, ${stats.period}`, JSON.stringify({ module: m, ...stats }));
  }
}

export async function renderPage(env: Env, slug: string): Promise<string | null> {
  const p = await first<any>(env, "SELECT * FROM pages WHERE slug = ? AND status = 'published'", slug);
  if (!p) return null;
  const d = JSON.parse(p.data_json || "{}");
  const mod = (d.byModule ?? []).find((x: any) => x.module === d.module) ?? {};
  const rows = (d.topFailures ?? []).map((f: any) => `<tr><td>${escapeHtml(f.title)}</td><td align="right">${f.failRate}%</td><td align="right" class="muted">${f.sample}</td></tr>`).join("");
  const body = `<div class="card"><h1>${escapeHtml(p.title)}</h1>
<p>We ran <b>${mod.n ?? "–"}</b> automated audits in ${escapeHtml(d.period)}. Average score: <b>${mod.avg ?? "–"}/100</b>.${d.noDmarcPct != null ? ` ${d.noDmarcPct}% of audited domains had no DMARC record at all.` : ""}</p>
<table style="width:100%;border-collapse:collapse"><tr><th align="left">Most-failed check</th><th align="right">Fail rate</th><th align="right">Sample</th></tr>${rows}</table>
<p class="small muted">Method: public pages + DNS, automated checks, sites self-submitted or discovered via public signals. Aggregated, no site named.</p>
<p><a class="btn" href="/${d.module === "ecom" ? "store-audit" : d.module === "saas" ? "saas-audit" : d.module === "sales" ? "pipeline-audit" : "agency-audit"}">Check your own site free</a></p></div>`;
  return layout(env, { title: p.title, description: `Benchmarks from ${mod.n ?? ""} audits: most common leaks and fail rates.`, body, canonical: `${env.SITE_URL}/p/${slug}` });
}

export async function pagesSitemap(env: Env): Promise<string> {
  const rows = await all<{ slug: string; published_at: string }>(env, "SELECT slug, published_at FROM pages WHERE status = 'published' AND indexable = 1");
  return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${rows.map((r) => `<url><loc>${env.SITE_URL}/p/${r.slug}</loc>${r.published_at ? `<lastmod>${r.published_at.slice(0, 10)}</lastmod>` : ""}</url>`).join("")}${await leakIndexSitemapUrls(env)}</urlset>`;
}
export const isModule = (m: string): m is Module => (MODULES as string[]).includes(m);
