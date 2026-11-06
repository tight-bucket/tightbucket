import type { Env } from "../env";
import { BRAND } from "../brand";
import { HttpError, clientIp, readBodyText } from "./http";
import { timingSafeEqual } from "./crypto";

/** Max request body we will read anywhere (webhooks, forms, JSON). Payloads above this are rejected with 413. */
export const MAX_BODY_BYTES = 256 * 1024;

const CF_BEACON = "https://static.cloudflareinsights.com";

/** CSP for Worker-rendered HTML. Mirrors dist/_headers (written by scripts/build-web.mjs) so static + dynamic pages
 *  behave identically. No inline scripts anywhere: behaviour lives in /assets/*.js. */
export function cspFor(path: string, frameAncestors?: string | null): string {
  const embeddable = path === "/whop" || path.startsWith("/whop/");
  return [
    "default-src 'self'",
    `script-src 'self' ${CF_BEACON}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    "font-src 'self'",
    "connect-src 'self' https://cloudflareinsights.com",
    "object-src 'none'",
    "base-uri 'self'",
    // Whop renders apps inside an iframe on whop.com; everything else refuses framing (clickjacking).
    // /embed/* (the Leads Pro widget) passes its own list: only the agency's sites, never "*".
    `frame-ancestors ${frameAncestors && path.startsWith("/embed/") ? frameAncestors : embeddable ? "'self' https://whop.com https://*.whop.com" : "'none'"}`,
    `form-action 'self'${path.startsWith("/oauth/") ? " https:" : ""}`,
    "upgrade-insecure-requests",
  ].join("; ");
}

/** Adds security headers to every Worker response (static assets get theirs from _headers). */
export function secure(res: Response, path: string): Response {
  // Responses from fetch()/ASSETS can be immutable; copy before editing. Skip websockets/redirect-only bodies.
  if (res.status === 101) return res;
  const h = new Headers(res.headers);
  const ct = h.get("content-type") || "";
  const anc = h.get("x-frame-ancestors"); // internal: set by the widget's iframe page, never sent to the browser
  h.delete("x-frame-ancestors");
  h.set("x-content-type-options", "nosniff");
  h.set("referrer-policy", "strict-origin-when-cross-origin");
  h.set("permissions-policy", "camera=(), microphone=(), geolocation=(), interest-cohort=()");
  h.set("strict-transport-security", "max-age=31536000; includeSubDomains");
  if (ct.includes("text/html")) {
    h.set("content-security-policy", cspFor(path, anc));
    if (!(path === "/whop" || path.startsWith("/whop/") || (anc && path.startsWith("/embed/")))) h.set("x-frame-options", "DENY");
  }
  if (ct.includes("image/svg")) h.set("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  // Per-user pages and anything carrying tokens/cookies must never be stored by a browser or shared cache.
  if (path.startsWith("/admin/") || path.startsWith("/embed/") || path.startsWith("/whop") || path.startsWith("/u/") || path.startsWith("/oauth/") || path === "/app" || path.startsWith("/app/")) h.set("cache-control", "no-store");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

/** Reject oversized bodies before reading them. Content-Length can be absent (chunked); readText enforces the cap too. */
export function assertBodySize(req: Request, max = MAX_BODY_BYTES) {
  const len = Number(req.headers.get("content-length") || "0");
  if (len > max) throw new HttpError(413, "Payload too large");
}
/** Streams the body and stops at `max` bytes (req.text() would buffer a chunked upload of any size first). */
export async function readTextLimited(req: Request, max = MAX_BODY_BYTES): Promise<string> {
  assertBodySize(req, max);
  return readBodyText(req, max);
}

/** CSRF defence for cookie-authenticated (Cloudflare Access) admin endpoints:
 *  state-changing requests must come from our own origin AND carry the custom header the cockpit always sends
 *  (a cross-site form cannot set custom headers without a CORS preflight, which we never grant). */
export function assertSameOrigin(req: Request, env: Env) {
  if (req.method === "GET" || req.method === "HEAD") return;
  const origin = req.headers.get("origin");
  const self = new URL(req.url).origin;
  const site = safeOrigin(env.SITE_URL);
  if (origin && origin !== self && origin !== site) throw new HttpError(403, "Cross-origin request refused");
  if (req.headers.get("x-requested-with") !== "tightbucket-cockpit") throw new HttpError(403, "Missing x-requested-with header");
}

/** True when the request is for the production hostname. Dev conveniences (auth bypass, fake Whop user) are
 *  force-disabled there even if DEV_MODE was accidentally left "true". */
export function isProdHost(url: URL): boolean {
  const h = url.hostname.toLowerCase();
  return h === BRAND.domain || h.endsWith(`.${BRAND.domain}`) || h.endsWith(".workers.dev");
}

function safeOrigin(u: string): string | null { try { return new URL(u).origin; } catch { return null; } }

/** Trusted first-party caller (Shopify app Worker via service binding) proven by the shared internal key. */
export function isInternalCaller(req: Request, env: Env): boolean {
  return !!env.INTERNAL_API_KEY && timingSafeEqual(req.headers.get("x-tb-internal") || "", env.INTERNAL_API_KEY);
}

/** Edge rate limit (per IP + bucket) checked BEFORE any D1 work, so floods can't burn the 100k/day write quota.
 *  Returns true when the caller is over the limit. Fails open if the binding is absent or errors. */
export async function edgeLimited(env: Env, req: Request, bucket: string): Promise<boolean> {
  if (!env.EDGE_RL || isInternalCaller(req, env)) return false;
  try {
    const { success } = await env.EDGE_RL.limit({ key: `${bucket}:${clientIp(req)}` });
    return !success;
  } catch { return false; }
}
