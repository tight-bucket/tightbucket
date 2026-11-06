import type { Env } from "./env";
import { apiFix, coveredCountries, fixCard, fixConfirm } from "./leads/warm";
import { pressHook } from "./press/hooks";
import { isDev } from "./env";
import { CORS_HEADERS, HttpError, html, json, Router, svg } from "./lib/http";
import { first, logError, meter } from "./lib/db";
import { escapeHtml } from "./lib/util";
import { loadAudit, markOpened } from "./audit/runner";
import { topLeaks } from "./audit/registry";
import { renderReport, MODULE_LABEL } from "./render/report";
import { layout, type Branding } from "./render/layout";
import { badgeSvg } from "./growth/badge";
import { shareCardSvg } from "./growth/sharecard";
import { renderPage, pagesSitemap } from "./growth/pages";
import { apiLeakIndex, leakIndexRoute } from "./growth/leakIndex";
import { embedGet, embedPost } from "./leads/widget";
import { readForm } from "./whop/view";
import { apiAudit, apiCompare, apiDmarc, apiReport, apiRewrite, apiShare, apiSpeed, apiSubscribe, goRedirect } from "./api/public";
import { apiV1 } from "./api/v1";
import { adminApi } from "./admin/routes";
import { whopWebhook } from "./webhooks/whop";
import { whopApp } from "./whop/view";
import { portalApp } from "./portal/routes";
import { googleCallback } from "./mail/oauth";
import { linkedinCallback } from "./social/linkedin";
import { unsubscribeHandler } from "./mail/unsubscribe";
import { scheduled } from "./cron";
import { flushMeter } from "./lib/quota";
const url_ = (req: Request) => new URL(req.url);
import { assertBodySize, edgeLimited, isProdHost, secure } from "./lib/security";
import { safeJson } from "./lib/util";
import { effectivePlan, type Member } from "./whop/entitlements";
import { PLAN_LIMITS } from "./lib/usage";
import { BRAND } from "./brand";

const router = new Router<Env>()
  .post("/api/audit", (q, e) => apiAudit(q, e))
  .get("/api/report/:slug", (q, e, _c, p) => apiReport(q, e, p.slug))
  .post("/api/compare", (q, e) => apiCompare(q, e))
  .post("/api/subscribe", (q, e) => apiSubscribe(q, e))
  .post("/api/fix", (q, e) => apiFix(q, e))
  .get("/fix/confirm", (q, e) => fixConfirm(q, e))
  .post("/fix/confirm", (q, e) => fixConfirm(q, e))
  .post("/api/share", (q, e) => apiShare(q, e))
  .get("/api/tools/dmarc", (q, e) => apiDmarc(q, e))
  .get("/api/tools/speed", (q, e) => apiSpeed(q, e))
  .post("/api/tools/rewrite", (q, e) => apiRewrite(q, e))
  .get("/api/health", () => json({ ok: true, time: new Date().toISOString() }))
  .get("/r/:slug", reportPage)
  .get("/r/:slug/badge.svg", async (_q, env, _c, p) => {
    const a = await first<{ score: number }>(env, "SELECT score FROM audits WHERE slug = ?", p.slug);
    if (!a) throw new HttpError(404, "Not found"); // never cache a fake "0" badge for a typo'd slug
    return svg(badgeSvg(BRAND.name, a.score), 86400);
  })
  .get("/r/:slug/card.svg", async (_q, env, _c, p) => {
    const a = await loadAudit(env, p.slug);
    if (!a) throw new HttpError(404, "Not found");
    return svg(shareCardSvg({ brand: BRAND.name, domain: a.domain, score: a.score, label: MODULE_LABEL[a.module], leaks: topLeaks(a.findings, 3).map((f) => f.title) }), 86400);
  })
  .get("/api/leak-index", (_q, e) => apiLeakIndex(e))
  .get("/embed/:key", (q, e, _c, p) => embedGet(q, e, p.key))
  .post("/embed/:key", async (q, e, _c, p) => embedPost(q, e, p.key, await readForm(q)))
  .get("/leak-index", (_q, e) => leakIndexRoute(e))
  .get("/leak-index/:period", (_q, e, _c, p) => leakIndexRoute(e, p.period))
  .get("/p/sitemap.xml", async (_q, env) => new Response(await pagesSitemap(env), { headers: { "content-type": "application/xml" } }))
  .get("/p/:slug", async (_q, env, _c, p) => { const h = await renderPage(env, p.slug); if (!h) throw new HttpError(404, "Not found"); return html(h); })
  .post("/webhooks/whop", (q, e) => whopWebhook(q, e))
  .get("/oauth/google/callback", (q, e) => googleCallback(q, e))
  .get("/oauth/linkedin/callback", (q, e) => linkedinCallback(q, e))
  .get("/u/:token", (q, e, _c, p) => unsubscribeHandler(q, e, p.token))
  .post("/u/:token", (q, e, _c, p) => unsubscribeHandler(q, e, p.token))
  .get("/go/:key", (q, e, _c, p) => goRedirect(q, e, p.key));

/** Branding stored on an agency sample report (growth/agencies.ts sampleReportUrl): a name, and a logo only if it is https. */
export function sampleBranding(facts: unknown): Branding | null {
  const b = (facts as { branding?: { name?: unknown; logoUrl?: unknown; website?: unknown } } | null)?.branding;
  if (!b || typeof b.name !== "string" || !b.name.trim()) return null;
  const logo = typeof b.logoUrl === "string" && /^https:\/\//.test(b.logoUrl) ? b.logoUrl : undefined;
  const website = typeof b.website === "string" && /^https:\/\//.test(b.website) ? b.website : undefined;
  return { name: b.name.trim().slice(0, 60), ...(logo ? { logoUrl: logo } : {}), ...(website ? { website } : {}) };
}

async function reportPage(req: Request, env: Env, ctx: ExecutionContext, p: Record<string, string>): Promise<Response> {
  const a = await loadAudit(env, p.slug);
  if (!a) throw new HttpError(404, "Report not found");
  const u = new URL(req.url);
  const vs = u.searchParams.get("vs");
  const compare = vs ? await loadAudit(env, vs) : null;
  // White-label: audits requested by an active member on a white-label plan (Agency, Leads) render with their branding.
  let branding: Branding | null = null;
  if (a.memberId) {
    const m = await first<{ plan: Member["plan"]; status: string; branding_json: string | null }>(env, "SELECT plan, status, branding_json FROM members WHERE id = ?", a.memberId);
    if (m && PLAN_LIMITS[effectivePlan(m)].whiteLabel) { const b = safeJson<Branding | null>(m.branding_json, null); if (b && typeof b.name === "string" && b.name) branding = b; }
  }
  // Agency outreach sample (build step 4): one store's evidence under the agency's own name and logo, as their prospect would see it.
  if (!branding && a.source === "sample") branding = sampleBranding(a.facts);
  // Open tracking writes to D1, so it is skipped for bots and for anyone hammering report pages.
  if (!/bot|crawl|spider|preview|slack|whatsapp|linkedin/i.test(req.headers.get("user-agent") || "") && !(await edgeLimited(env, req, "open"))) ctx.waitUntil(markOpened(env, a.slug));
  // "Get this fixed" (build step 5): store reports under our brand, only where a Leads Pro subscriber covers the store's country.
  let fix = "";
  if (!branding && a.module === "ecom" && !["leads", "sample"].includes(a.source)) {
    const covered = await coveredCountries(env);
    if (covered.length || u.searchParams.get("fix") === "sent") {
      const st = await first<{ country: string | null }>(env, "SELECT country FROM stores WHERE domain = ?", a.domain);
      fix = fixCard(a, covered, st?.country ?? null, u.searchParams.get("fix"));
    }
  }
  return html(renderReport(env, a, { branding, print: u.searchParams.has("print"), compare, subscribed: u.searchParams.has("subscribed"), fix }));
}

function errorResponse(env: Env, req: Request, e: unknown): Response {
  const status = e instanceof HttpError ? e.status : 500;
  const message = e instanceof HttpError ? e.message : "Something went wrong";
  const path = new URL(req.url).pathname;
  const wantsJson = path.startsWith("/api/") || path.startsWith("/admin/api/") || path.startsWith("/webhooks/") || (req.headers.get("accept") || "").includes("application/json");
  // Admin hints only (e.g. {login, totp} on 401 so the cockpit draws the right sign-in form); never public API.
  const extra = e instanceof HttpError && path.startsWith("/admin/api/") ? e.extra : undefined;
  if (wantsJson) return json({ ...extra, error: message }, status, path.startsWith("/api/") ? CORS_HEADERS : {});
  return html(layout(env, { title: "Error", noindex: true, body: `<div class="card" style="text-align:center;padding:40px 24px"><h1 style="font-size:32px;margin:0 0 8px">${status === 404 ? "Nothing here" : status === 429 ? "Slow down a little" : "That didn't work"}</h1><p class="muted">${escapeHtml(message)}</p><p><a class="btn" href="/">Run a free audit</a></p></div>` }), status);
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    // Safety net: dev conveniences can never be active on the production hostname.
    if (env.DEV_MODE === "true" && isProdHost(url)) env = { ...env, DEV_MODE: "false" };
    // Canonical host: www → apex (keeps one set of URLs for SEO and cookies).
    if (url.hostname === `www.${BRAND.domain}`) { url.hostname = BRAND.domain; return Response.redirect(url.toString(), 301); }
    const res = secure(await handle(req, env, ctx, path), path);
    ctx.waitUntil(flushMeter(env).catch(() => {})); // batched: writes only when enough usage has accumulated
    return res;
  },
  scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(scheduled(controller, env));
  },
} satisfies ExportedHandler<Env>;

async function handle(req: Request, env: Env, ctx: ExecutionContext, path: string): Promise<Response> {
    try {
      if (req.method !== "GET" && req.method !== "HEAD") assertBodySize(req);
      if (req.method === "OPTIONS" && path.startsWith("/api/")) return new Response(null, { status: 204, headers: CORS_HEADERS });
      // Press mesh hooks: bearer-authed machine traffic (one card upload per post), so they sit before the shared
      // per-IP limiter; the token check runs before any D1 access.
      const press = await pressHook(req, env, path);
      if (press) { const h = new Headers(press.headers); for (const [k, v] of Object.entries(CORS_HEADERS)) if (!h.has(k)) h.set(k, v); return new Response(press.body, { status: press.status, headers: h }); }
      // Abuse backstop before any D1 read/write: API writes, tool calls (PSI/DNS fetches) and tracked redirects.
      const limited = (req.method === "POST" && (path.startsWith("/api/") || path.startsWith("/embed/"))) || path.startsWith("/api/tools/") || path.startsWith("/go/");
      if (limited && (await edgeLimited(env, req, path.startsWith("/go/") ? "go" : "api"))) throw new HttpError(429, "Too many requests. Please wait a minute and try again.");
      // Dev only (forced off on production hosts): per-statement D1 cost breakdown for tuning the quota governor.
      if (path === "/__meter" && isDev(env)) {
        if (url_(req).searchParams.has("reset")) { meter.byStmt.clear(); meter.reads = 0; meter.writes = 0; meter.neurons = 0; }
        meter.trace = true;
        return json({ reads: meter.reads, writes: meter.writes, neurons: meter.neurons, byStmt: [...meter.byStmt.entries()].sort((a, b) => b[1].w - a[1].w || b[1].r - a[1].r).map(([sql, v]) => ({ sql, ...v })) });
      }
      if (path.startsWith("/api/v1/")) return await apiV1(req, env, path);
      if (path.startsWith("/admin/api/")) return await adminApi(req, env, ctx);
      if (path === "/whop" || path.startsWith("/whop/")) return await whopApp(req, env, path);
      if (path === "/app" || path.startsWith("/app/")) return await portalApp(req, env, ctx, path);
      const m = router.match(req.method, path);
      if (m) {
        const res = await m.handler(req, env, ctx, m.params);
        if (path.startsWith("/api/")) { const h = new Headers(res.headers); for (const [k, v] of Object.entries(CORS_HEADERS)) h.set(k, v); return new Response(res.body, { status: res.status, headers: h }); }
        return res;
      }
      return env.ASSETS.fetch(req);
    } catch (e) {
      if (!(e instanceof HttpError) || e.status >= 500) ctx.waitUntil(logError(env, `http:${path}`, e));
      return errorResponse(env, req, e);
    }
}
