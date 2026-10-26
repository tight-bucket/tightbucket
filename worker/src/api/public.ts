import type { Env, Module } from "../env";
import { MODULES } from "../env";
import { first, run } from "../lib/db";
import { HttpError, clientIp, json, readJson, redirect } from "../lib/http";
import { bumpUsage, PLAN_LIMITS } from "../lib/usage";
import { domainOf, normalizeUrl } from "../lib/util";
import { isBotOptedOut } from "../lib/privacy";
import { safeTarget } from "../audit/fetchPage";
import { timingSafeEqual } from "../lib/crypto";
import { loadAudit, runAudit } from "../audit/runner";
import { compareAudit } from "../growth/compare";
import { enqueue } from "../mail/outbox";
import { sendTransactional } from "../mail/sequences";
import { MODULE_LABEL } from "../render/report";
import { topLeaks } from "../audit/registry";
import { dmarcCheck } from "../tools/dmarc";
import { speedTest } from "../tools/speed";
import { aiRewrite } from "../tools/rewrite";

async function body(req: Request): Promise<Record<string, string>> {
  const ct = req.headers.get("content-type") || "";
  if (ct.includes("application/json")) return readJson(req);
  if (Number(req.headers.get("content-length") || "0") > 64 * 1024) throw new HttpError(413, "Payload too large");
  if (ct.includes("form")) { const f = await req.formData(); const o: Record<string, string> = {}; f.forEach((v, k) => { if (typeof v === "string") o[k] = v; }); return o; }
  return {};
}
const wantsHtml = (req: Request) => !(req.headers.get("content-type") || "").includes("application/json");

async function ipLimit(env: Env, req: Request, bucket: string, max: number) {
  const n = await bumpUsage(env, `ip:${clientIp(req)}:${bucket}`, "day");
  if (n > max) throw new HttpError(429, `Daily limit reached (${max}/day). Join free for more: ${env.SITE_URL}/go/free`);
}

/** POST /api/audit {url, module, hp?} — the free instant audit (the core lead magnet). */
export async function apiAudit(req: Request, env: Env) {
  const b = await body(req);
  if (b.hp) throw new HttpError(400, "Bad request"); // honeypot field
  const module = (MODULES.includes(b.module as Module) ? b.module : "saas") as Module;
  // Validate before charging the daily quota, so a typo doesn't cost a free audit.
  let target: URL;
  try { target = safeTarget(env, b.url || ""); } catch (e) { throw new HttpError(400, e instanceof Error ? e.message : "Invalid URL"); }
  if (await isBotOptedOut(env, domainOf(target))) throw new HttpError(403, "This site's owner has opted out of automated audits.");
  // Trusted first-party callers (Shopify app via service binding) skip the anonymous per-IP limit.
  const internal = !!env.INTERNAL_API_KEY && timingSafeEqual(req.headers.get("x-tb-internal") || "", env.INTERNAL_API_KEY);
  if (!internal) await ipLimit(env, req, "audit", PLAN_LIMITS.anon.auditsPerPeriod);
  const a = await runAudit(env, { url: b.url, module, source: internal ? "shopify" : "instant", reuseHours: 24, withLlm: true });
  if (wantsHtml(req)) return redirect(`/r/${a.slug}`, 303);
  return json({ slug: a.slug, score: a.score, url: `${env.SITE_URL}/r/${a.slug}`, summary: a.summary, findings: a.findings.slice(0, 5) });
}

export async function apiReport(_req: Request, env: Env, slug: string) {
  const a = await loadAudit(env, slug);
  if (!a) throw new HttpError(404, "Not found");
  return json({ slug: a.slug, domain: a.domain, module: a.module, score: a.score, summary: a.summary, createdAt: a.createdAt, findings: a.findings });
}

/** POST /api/compare {slug, competitor} → /r/:slug?vs=:other */
export async function apiCompare(req: Request, env: Env) {
  const b = await body(req);
  await ipLimit(env, req, "compare", 5);
  const { base, other } = await compareAudit(env, b.slug, b.competitor);
  if (wantsHtml(req)) return redirect(`/r/${base.slug}?vs=${other.slug}`, 303);
  return json({ base: base.slug, other: other.slug, url: `${env.SITE_URL}/r/${base.slug}?vs=${other.slug}` });
}

/** POST /api/subscribe {slug, email, consent} — email capture on the report ("send me this + re-scan in 30 days"). */
export async function apiSubscribe(req: Request, env: Env) {
  const b = await body(req);
  const email = (b.email || "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(email)) throw new HttpError(400, "Please enter a valid email");
  if (!b.consent) throw new HttpError(400, "Please tick the box so we can email you");
  await ipLimit(env, req, "subscribe", 10);
  const a = await loadAudit(env, b.slug);
  if (!a) throw new HttpError(404, "Report not found");
  const company = await first<{ id: number }>(env, "SELECT company_id AS id FROM audits WHERE slug = ?", a.slug);
  const existing = await first<{ id: number }>(env, "SELECT id FROM contacts WHERE email = ?", email);
  const contactId = existing?.id ?? (await first<{ id: number }>(env,
    "INSERT INTO contacts (company_id, email, email_source, verified) VALUES (?, ?, 'optin', 1) RETURNING id", email.endsWith(a.domain) ? company?.id ?? null : null, email))?.id;
  await run(env, "DELETE FROM optouts WHERE email = ? AND source = 'link'", email); // explicit re-opt-in
  const top = topLeaks(a.findings, 1)[0];
  await sendTransactional(env, "report_delivery", email, {
    label: MODULE_LABEL[a.module], score: a.score, domain: a.domain, reportUrl: `${env.SITE_URL}/r/${a.slug}`, summary: a.summary,
    topFix: top ? `${top.title}: ${top.fix}` : "Nothing urgent. Nice work.",
  }, { contactId });
  await enqueue(env, {
    to: email, cls: "nurture", contactId, sendAfter: new Date(Date.now() + 30 * 86400_000),
    subject: `30 days on: has ${a.domain} changed?`,
    text: `Hi,\n\nA month ago ${a.domain} scored ${a.score}/100. Re-run it in one click: ${env.SITE_URL}/?rescan=${encodeURIComponent(a.domain)}&m=${a.module}\n\nWant this automatic? Monitoring is free for one site on Whop: ${env.WHOP_FREE_URL}\n\n${env.OWNER_NAME}`,
  });
  if (wantsHtml(req)) return redirect(`/r/${a.slug}?subscribed=1`, 303);
  return json({ ok: true });
}

export async function apiDmarc(req: Request, env: Env) {
  await ipLimit(env, req, "dns", 30);
  const d = new URL(req.url).searchParams.get("domain") || "";
  let domain: string;
  try { domain = domainOf(normalizeUrl(d)); } catch (e) { throw new HttpError(400, "Enter a domain like example.com"); }
  return json(await dmarcCheck(domain));
}

export async function apiSpeed(req: Request, env: Env) {
  await ipLimit(env, req, "speed", 10);
  let url: URL;
  try { url = normalizeUrl(new URL(req.url).searchParams.get("url") || ""); } catch { throw new HttpError(400, "Enter a store URL"); }
  return json(await speedTest(env, url.toString()));
}

export async function apiRewrite(req: Request, env: Env) {
  const b = await body(req);
  await ipLimit(env, req, "rewrite", 10);
  const out = await aiRewrite(env, b.kind, b.text || "");
  if (!out) throw new HttpError(503, "AI suggestions are unavailable right now. The score above is still accurate.");
  return json({ suggestion: out });
}

/** POST /api/share {slug, channel} — fire-and-forget share click logging (viral loop metric). */
export async function apiShare(req: Request, env: Env) {
  const b = await body(req);
  const a = await first<{ id: number }>(env, "SELECT id FROM audits WHERE slug = ?", b.slug || "");
  if (a) await run(env, "INSERT INTO shares (audit_id, channel) VALUES (?, ?)", a.id, (b.channel || "unknown").slice(0, 20));
  return json({ ok: true });
}

/** GET /go/:key?src= — tracked redirects for posts, partners, directories (UTM + click count). */
export async function goRedirect(req: Request, env: Env, key: string) {
  const targets: Record<string, string> = {
    free: env.WHOP_FREE_URL, app: env.WHOP_APP_URL || env.WHOP_FREE_URL, pro: env.WHOP_CHECKOUT_PRO, agency: env.WHOP_CHECKOUT_AGENCY, sprint: env.WHOP_CHECKOUT_SPRINT,
    store: `${env.SITE_URL}/store-audit`, saas: `${env.SITE_URL}/saas-audit`, pipeline: `${env.SITE_URL}/pipeline-audit`, agencyaudit: `${env.SITE_URL}/agency-audit`,
    dmarc: `${env.SITE_URL}/dmarc-checker`, partners: `${env.SITE_URL}/partners`, pricing: `${env.SITE_URL}/pricing`,
    chrome: env.CHROME_STORE_URL || `${env.SITE_URL}/`, wordpress: "https://wordpress.org/plugins/tightbucket-leak-monitor/", shopify: env.SHOPIFY_LISTING_URL || `${env.SITE_URL}/store-audit`,
  };
  const t = targets[key];
  if (!t) return redirect("/");
  const src = (new URL(req.url).searchParams.get("src") || "direct").replace(/[^a-z0-9_-]/gi, "").slice(0, 30);
  await bumpUsage(env, `go:${key}:${src}`, "month");
  const u = new URL(t);
  u.searchParams.set("utm_source", src);
  u.searchParams.set("utm_medium", "go");
  return redirect(u.toString());
}
