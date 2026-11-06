import type { Env, Module } from "../env";
import { contactEmail } from "../lib/identity";
import { MODULES } from "../env";
import { first, run } from "../lib/db";
import { HttpError, clientIp, json, readBodyText, readObject, redirect, str } from "../lib/http";
import { bumpUsage, getUsage, PLAN_LIMITS } from "../lib/usage";
import { domainOf, emailOnDomain, normalizeUrl } from "../lib/util";
import { isBotOptedOut } from "../lib/privacy";
import { safeTarget } from "../audit/fetchPage";
import { isInternalCaller } from "../lib/security";
import { loadAudit, runAudit } from "../audit/runner";
import { compareAudit } from "../growth/compare";
import { enqueue, isOptedOut } from "../mail/outbox";
import { sendTransactional, signature } from "../mail/sequences";
import { MODULE_LABEL } from "../render/report";
import { topLeaks } from "../audit/registry";
import { dmarcCheck } from "../tools/dmarc";
import { speedTest } from "../tools/speed";
import { aiRewrite } from "../tools/rewrite";

/** Request body as a flat map of STRINGS whatever the client sent: JSON numbers become strings, objects/arrays/null
 *  become "", and non-object JSON bodies are a 400. Form bodies are read through the same 64 KB byte cap. */
export async function body(req: Request): Promise<Record<string, string>> {
  const ct = req.headers.get("content-type") || "";
  const out: Record<string, string> = {};
  if (ct.includes("application/json")) {
    const o = await readObject(req, 64 * 1024);
    for (const [k, v] of Object.entries(o)) out[k] = typeof v === "boolean" ? (v ? "1" : "") : str(v, 5000);
    return out;
  }
  if (ct.includes("application/x-www-form-urlencoded")) {
    new URLSearchParams(await readBodyText(req, 64 * 1024)).forEach((v, k) => { out[k] = v.slice(0, 5000); });
    return out;
  }
  if (ct.includes("multipart/form-data")) {
    const text = await readBodyText(req, 64 * 1024);
    let f: FormData;
    try { f = await new Response(text, { headers: { "content-type": ct } }).formData(); } catch { throw new HttpError(400, "Invalid form body"); }
    f.forEach((v, k) => { if (typeof v === "string") out[k] = v.slice(0, 5000); });
  }
  return out;
}
const wantsHtml = (req: Request) => !(req.headers.get("content-type") || "").includes("application/json");

/** Per-IP daily quota in D1. Reads first and refuses WITHOUT writing once the caller is over, so a flood of
 *  rejected requests costs reads (5M/day free) rather than writes (100k/day). */
export async function ipLimit(env: Env, req: Request, bucket: string, max: number) {
  const key = `ip:${clientIp(req)}:${bucket}`;
  const over = () => new HttpError(429, `Daily limit reached (${max}/day). Join free for more: ${env.SITE_URL}/go/free`);
  if ((await getUsage(env, key, "day")) >= max) throw over();
  if ((await bumpUsage(env, key, "day")) > max) throw over();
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
  const internal = isInternalCaller(req, env);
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
  if (!b.slug) throw new HttpError(400, "Missing report");
  if (!b.competitor) throw new HttpError(400, "Enter a competitor's website");
  // compareAudit validates the report and the competitor URL before any network work; quota is charged only then.
  const { base, other } = await compareAudit(env, b.slug, b.competitor, null, () => ipLimit(env, req, "compare", 5));
  if (wantsHtml(req)) return redirect(`/r/${base.slug}?vs=${other.slug}`, 303);
  return json({ base: base.slug, other: other.slug, url: `${env.SITE_URL}/r/${base.slug}?vs=${other.slug}` });
}

/** POST /api/subscribe {slug, email, consent} — email capture on the report ("send me this + re-scan in 30 days"). */
export async function apiSubscribe(req: Request, env: Env) {
  const b = await body(req);
  const email = (b.email || "").trim().toLowerCase();
  if (email.length > 254 || !/^[^@\s<>"]+@[^@\s<>"]+\.[a-z]{2,}$/i.test(email)) throw new HttpError(400, "Please enter a valid email");
  if (!b.consent) throw new HttpError(400, "Please tick the box so we can email you");
  if (!b.slug) throw new HttpError(400, "Missing report");
  const a = await loadAudit(env, b.slug);
  if (!a) throw new HttpError(404, "Report not found");
  // Never lift an opt-out from a web form: anyone can type anyone's address, so that would let a stranger
  // re-subscribe someone who unsubscribed or asked for deletion. Re-subscribing goes through a human.
  if (await isOptedOut(env, email)) {
    const contact = contactEmail(env);
    throw new HttpError(409, `That address unsubscribed earlier, so we won't email it. To opt back in, email ${contact} from that address.`);
  }
  await ipLimit(env, req, "subscribe", 10);
  const company = await first<{ id: number }>(env, "SELECT company_id AS id FROM audits WHERE slug = ?", a.slug);
  const existing = await first<{ id: number }>(env, "SELECT id FROM contacts WHERE lower(email) = ?", email);
  const contactId = existing?.id ?? (await first<{ id: number }>(env,
    "INSERT INTO contacts (company_id, email, email_source, verified) VALUES (?, ?, 'optin', 1) RETURNING id", emailOnDomain(email, a.domain) ? company?.id ?? null : null, email))?.id;
  const top = topLeaks(a.findings, 1)[0];
  await sendTransactional(env, "report_delivery", email, {
    label: MODULE_LABEL[a.module], score: a.score, domain: a.domain, reportUrl: `${env.SITE_URL}/r/${a.slug}`, summary: a.summary,
    topFix: top ? `${top.title}: ${top.fix}` : "Nothing urgent. Nice work.",
  }, { contactId });
  const rescanSubject = `30 days on: has ${a.domain} changed?`;
  // Subscribing twice to the same report must not queue two reminders.
  if (!(await first(env, "SELECT 1 FROM outbox WHERE to_email = ? AND subject = ? AND status = 'pending'", email, rescanSubject))) await enqueue(env, {
    to: email, cls: "nurture", contactId, sendAfter: new Date(Date.now() + 30 * 86400_000),
    subject: rescanSubject,
    text: `Hi,\n\nA month ago ${a.domain} scored ${a.score}/100. Re-run it in one click: ${env.SITE_URL}/?rescan=${encodeURIComponent(a.domain)}&m=${a.module}\n\nWant this automatic? Monitoring is free for one site on Whop: ${env.SITE_URL}/go/free\n\n${signature(env)}`,
  });
  if (wantsHtml(req)) return redirect(`/r/${a.slug}?subscribed=1`, 303);
  return json({ ok: true });
}

export async function apiDmarc(req: Request, env: Env) {
  const d = new URL(req.url).searchParams.get("domain") || "";
  let domain: string;
  try { domain = domainOf(normalizeUrl(d)); } catch { throw new HttpError(400, "Enter a domain like example.com"); }
  await ipLimit(env, req, "dns", 30);
  return json(await dmarcCheck(domain));
}

export async function apiSpeed(req: Request, env: Env) {
  let url: URL;
  try { url = safeTarget(env, new URL(req.url).searchParams.get("url") || ""); } catch (e) { throw new HttpError(400, e instanceof HttpError ? e.message : "Enter a store URL"); }
  if (await isBotOptedOut(env, domainOf(url))) throw new HttpError(403, "This site's owner has opted out of automated audits.");
  await ipLimit(env, req, "speed", 10);
  try {
    return json(await speedTest(env, url.toString()));
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(422, `We couldn't load ${domainOf(url)}. Is the store up and public?`);
  }
}

export async function apiRewrite(req: Request, env: Env) {
  const b = await body(req);
  if (!b.text) throw new HttpError(400, "Paste some text first");
  await ipLimit(env, req, "rewrite", 10);
  const out = await aiRewrite(env, b.kind, b.text || "");
  if (!out) throw new HttpError(503, "AI suggestions are unavailable right now. The score above is still accurate.");
  return json({ suggestion: out });
}

/** POST /api/share {slug, channel} — fire-and-forget share click logging (viral loop metric). */
export async function apiShare(req: Request, env: Env) {
  const b = await body(req);
  const channel = ["linkedin", "x", "email", "copy"].includes(b.channel) ? b.channel : null;
  if (!b.slug || !channel) return json({ ok: true }); // beacon: never error, but don't write junk
  const a = await first<{ id: number }>(env, "SELECT id FROM audits WHERE slug = ?", b.slug);
  if (a) await run(env, "INSERT INTO shares (audit_id, channel) VALUES (?, ?)", a.id, channel);
  return json({ ok: true });
}

/** GET /go/:key?src= — tracked redirects for posts, partners, directories (UTM + click count). */
export async function goRedirect(req: Request, env: Env, key: string) {
  // A Whop link that's still a placeholder (pre-launch preview) goes to the pricing page, not a broken checkout.
  const whop = (u?: string) => (u && !u.includes("REPLACE") ? u : `${env.SITE_URL}/pricing?checkout=soon`);
  // app = the customer portal (/app: sign in with Whop, an email link or a password).
  const targets: Record<string, string> = {
    free: whop(env.WHOP_FREE_URL), whop: whop(env.WHOP_STORE_URL || env.WHOP_APP_URL), app: `${env.SITE_URL}/app/`,
    leads: whop(env.WHOP_CHECKOUT_LEADS), leads_pro: whop(env.WHOP_CHECKOUT_LEADS_PRO), agencies: `${env.SITE_URL}/leads`,
    // Retired 2026-11-06: links already out in posts and old emails land on the page that replaced the plan.
    pro: `${env.SITE_URL}/pricing`, agency: `${env.SITE_URL}/leads`, sprint: `${env.SITE_URL}/pricing`,
    store: `${env.SITE_URL}/store-audit`, saas: `${env.SITE_URL}/saas-audit`, pipeline: `${env.SITE_URL}/pipeline-audit`, agencyaudit: `${env.SITE_URL}/agency-audit`,
    home: `${env.SITE_URL}/`, tools: `${env.SITE_URL}/tools`,
    dmarc: `${env.SITE_URL}/dmarc-checker`, partners: `${env.SITE_URL}/partners`, pricing: `${env.SITE_URL}/pricing`,
    leak: `${env.SITE_URL}/leak-index`,
    // Until a store listing is live (var unset), install links go to the direct download on /downloads.
    chrome: env.CHROME_STORE_URL || `${env.SITE_URL}/downloads#chrome`, wordpress: env.WORDPRESS_PLUGIN_URL || `${env.SITE_URL}/downloads#wordpress`, shopify: env.SHOPIFY_LISTING_URL || `${env.SITE_URL}/store-audit`,
  };
  // Own keys only: "/go/constructor" must not resolve to Object.prototype.constructor.
  const t = Object.prototype.hasOwnProperty.call(targets, key) ? targets[key] : "";
  let u: URL;
  try { u = new URL(t); } catch { return redirect("/"); } // unset/invalid WHOP_* var → home, never a 500
  if (u.protocol !== "https:" && u.protocol !== "http:") return redirect("/");
  const src = (new URL(req.url).searchParams.get("src") || "direct").replace(/[^a-z0-9_-]/gi, "").slice(0, 30) || "direct";
  await bumpUsage(env, `go:${key}:${src}`, "month").catch(() => 0); // click counting must never block the redirect
  u.searchParams.set("utm_source", src);
  u.searchParams.set("utm_medium", "go");
  return redirect(u.toString());
}
