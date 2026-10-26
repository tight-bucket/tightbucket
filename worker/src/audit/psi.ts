import type { Env } from "../env";
import type { PsiFacts } from "./types";

/** Google PageSpeed Insights (mobile). Free; an API key raises the quota. */
export async function runPsi(env: Env, url: string, strategy: "mobile" | "desktop" = "mobile"): Promise<PsiFacts | null> {
  const qs = new URLSearchParams({ url, strategy, category: "performance" });
  if (env.PSI_API_KEY) qs.set("key", env.PSI_API_KEY);
  // Partial response: the full PSI JSON is ~1MB and parsing it would blow the free plan's 10ms CPU budget.
  qs.set("fields", "lighthouseResult(categories/performance/score,audits/largest-contentful-paint/numericValue,audits/cumulative-layout-shift/numericValue,audits/total-blocking-time/numericValue,audits/total-byte-weight/numericValue)");
  const reportUrl = `https://pagespeed.web.dev/analysis?url=${encodeURIComponent(url)}&form_factor=${strategy}`;
  try {
    const res = await fetch(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${qs}`, { signal: AbortSignal.timeout(35000) });
    if (!res.ok) return null;
    const data: any = await res.json();
    const lh = data.lighthouseResult;
    const audit = (k: string) => lh?.audits?.[k]?.numericValue ?? null;
    const perf = lh?.categories?.performance?.score;
    return {
      performance: typeof perf === "number" ? Math.round(perf * 100) : null,
      lcpMs: audit("largest-contentful-paint"),
      cls: audit("cumulative-layout-shift"),
      tbtMs: audit("total-blocking-time"),
      totalBytes: audit("total-byte-weight"),
      reportUrl,
    };
  } catch {
    return null;
  }
}
