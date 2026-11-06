import type { Env } from "../env";
import { all, first, run } from "../lib/db";
import { CHECK_TITLE } from "../audit/registry";

/** Monthly "State of …" data report from aggregate (anonymised) audit stats → PR/newsletter/LinkedIn fuel. */
export async function buildDataReport(env: Env, period: string) {
  const [from, to] = [`${period}-01`, `${period}-31 23:59:59`];
  const byModule = await all<{ module: string; n: number; avg: number }>(env,
    "SELECT module, COUNT(*) AS n, ROUND(AVG(score),1) AS avg FROM audits WHERE created_at BETWEEN ? AND ? GROUP BY module", from, to);
  const failRates = (await all<{ check_id: string; n: number; fails: number }>(env,
    `SELECT j.key AS check_id, COUNT(*) AS n, SUM(CASE WHEN j.value = 0 THEN 1 ELSE 0 END) AS fails
     FROM audits a, json_each(a.checks) j WHERE a.created_at BETWEEN ? AND ? AND a.checks IS NOT NULL
     GROUP BY j.key HAVING n >= 20 ORDER BY (fails * 1.0 / n) DESC LIMIT 15`, from, to))
    .map((r) => ({ ...r, title: CHECK_TITLE.get(r.check_id) ?? r.check_id }));
  const dmarc = await first<{ n: number; none: number }>(env,
    // Published as "% with no DMARC record": count only audits whose DNS lookup worked, and only a missing record
    // (rows from checks 2026.11.1 on carry dns.dmarc; older rows fall back to "no policy parsed").
    `SELECT COUNT(*) AS n, SUM(CASE WHEN json_type(facts_json,'$.dns.dmarc') IS NOT NULL
         THEN json_extract(facts_json,'$.dns.dmarc') = 0 ELSE json_extract(facts_json,'$.dns.dmarcPolicy') IS NULL END) AS none
     FROM audits WHERE created_at BETWEEN ? AND ? AND json_type(facts_json,'$.dns') = 'object'
       AND json_type(facts_json,'$.dns.failed') IS NULL`, from, to);
  const stats = {
    period, byModule,
    topFailures: failRates.map((r) => ({ check: r.check_id, title: r.title, sample: r.n, failRate: Math.round((100 * r.fails) / r.n) })),
    noDmarcPct: dmarc?.n ? Math.round((100 * (dmarc.none ?? 0)) / dmarc.n) : null,
    sample: byModule.reduce((n, m) => n + m.n, 0),
  };
  await run(env, "INSERT INTO data_reports (period, stats_json) VALUES (?, ?) ON CONFLICT(period) DO UPDATE SET stats_json = excluded.stats_json", period, JSON.stringify(stats));
  return stats;
}
