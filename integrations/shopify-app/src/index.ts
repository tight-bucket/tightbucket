/**
 * TightBucket: Store Leak Audit (Shopify embedded app). Separate Worker; shares D1 with the main engine and calls the
 * engine through a Service Binding.
 *
 * App Store requirements this file implements:
 *  - Managed installation (scopes in shopify.app.toml) + session-token auth: App Bridge from Shopify's CDN puts an
 *    ID token on the first load (?id_token=) and on every fetch() (Authorization: Bearer). No OAuth redirect dance.
 *  - Token exchange for an EXPIRING offline token, stored AES-GCM encrypted with its expiry; re-exchanged when stale.
 *  - Billing only via the Shopify Billing API (appSubscriptionCreate); plan read from currentAppInstallation.
 *  - Webhooks (HMAC-verified): app/uninstalled, app_subscriptions/update, and the mandatory compliance topics.
 *  - Per-shop CSP frame-ancestors (https://{shop} https://admin.shopify.com).
 */
import { decryptString, encryptString } from "../../../worker/src/lib/crypto";
import { isShopDomain, verifyWebhookHmac } from "./hmac";
import { exchangeToken, isFresh, verifyIdToken } from "./session";

export interface Env {
  DB: D1Database;
  ENGINE: Fetcher;                 // service binding → main TightBucket Worker ("0x")
  SHOPIFY_API_KEY: string;         // client id (public; also in the page <meta>)
  SHOPIFY_API_SECRET: string;      // client secret (verifies ID tokens + webhooks)
  TOKEN_ENC_KEY: string;           // secret used to encrypt stored access tokens
  ENGINE_INTERNAL_KEY: string;     // shared secret: engine skips anonymous IP limits for this caller
  ENGINE_URL: string;              // https://tightbucket.pages.dev
  SHOPIFY_API_VERSION: string;     // e.g. "2025-10"
  PRO_PRICE_USD: string;           // "19.00"
  TRIAL_DAYS: string;              // "7"
  BILLING_TEST: string;            // "true" while testing on dev stores
}

const PLAN_NAME = "TightBucket Pro";
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

function htmlFor(shop: string | null, body: string, status = 200) {
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
      "content-security-policy": [
        "default-src 'self'", "script-src 'self' https://cdn.shopify.com", "style-src 'self' 'unsafe-inline' https://cdn.shopify.com",
        "img-src 'self' data: https:", "connect-src 'self' https://*.shopify.com", "object-src 'none'", "base-uri 'self'",
        `frame-ancestors ${shop ? `https://${shop} ` : ""}https://admin.shopify.com`,
      ].join("; "),
      "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin",
    },
  });
}

class AuthError extends Error {}

/** Resolve the session: verify the ID token, make sure we hold a fresh offline token (exchange if not). */
async function session(env: Env, idToken: string | null) {
  if (!idToken) throw new AuthError("missing session token");
  let shop: string;
  try { ({ shop } = await verifyIdToken(idToken, env.SHOPIFY_API_KEY, env.SHOPIFY_API_SECRET)); }
  catch (e) { throw new AuthError(e instanceof Error ? e.message : "invalid session token"); } // → 401 + App Bridge retry
  const row = await env.DB.prepare("SELECT access_token, token_expires_at, plan FROM shopify_shops WHERE shop = ? AND uninstalled_at IS NULL").bind(shop).first<{ access_token: string | null; token_expires_at: string | null; plan: string }>();
  let token: string | null = null;
  if (row?.access_token && isFresh(row.token_expires_at)) {
    // Unreadable (TOKEN_ENC_KEY rotated)? Not fatal: fall through and exchange the ID token for a new one.
    try { token = await decryptString(env.TOKEN_ENC_KEY, row.access_token); } catch { token = null; }
  }
  if (!token) {
    let t;
    try { t = await exchangeToken(shop, idToken, env.SHOPIFY_API_KEY, env.SHOPIFY_API_SECRET); }
    catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // An expired/used ID token is a session problem (App Bridge retries with a fresh one); anything else is ours.
      if (/invalid_subject_token|invalid_grant|expired/i.test(msg)) throw new AuthError(msg);
      throw e;
    }
    token = t.accessToken;
    await env.DB.prepare(`INSERT INTO shopify_shops (shop, access_token, token_expires_at, scope, installed_at) VALUES (?, ?, ?, ?, datetime('now'))
      ON CONFLICT(shop) DO UPDATE SET access_token = excluded.access_token, token_expires_at = excluded.token_expires_at, scope = excluded.scope,
      uninstalled_at = NULL, installed_at = COALESCE(shopify_shops.installed_at, excluded.installed_at)`)
      .bind(shop, await encryptString(env.TOKEN_ENC_KEY, token), t.expiresAt, t.scope).run();
  }
  return { shop, token, plan: row?.plan ?? "free" };
}

async function gql(env: Env, shop: string, token: string, query: string, variables: Record<string, unknown> = {}) {
  const r = await fetch(`https://${shop}/admin/api/${env.SHOPIFY_API_VERSION}/graphql.json`, {
    method: "POST", headers: { "content-type": "application/json", "x-shopify-access-token": token }, body: JSON.stringify({ query, variables }),
  });
  if (r.status === 401) {
    // Token revoked/expired early: forget it so the retry (with a fresh ID token) performs a new exchange.
    await env.DB.prepare("UPDATE shopify_shops SET access_token = NULL, token_expires_at = NULL WHERE shop = ?").bind(shop).run();
    throw new AuthError("Shopify rejected the access token");
  }
  if (!r.ok) throw new Error(`Shopify GraphQL ${r.status}`);
  const d: any = await r.json().catch(() => ({}));
  if (d.errors?.length) throw new Error(`Shopify GraphQL: ${d.errors[0].message}`);
  return d.data;
}

const bearer = (req: Request) => (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "") || null;

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    try {
      if (url.pathname === "/webhooks" && req.method === "POST") return await webhooks(req, env);
      if (url.pathname === "/app.js") return new Response(APP_JS, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=300" } });

      // Embedded app home. Shopify loads it with ?shop&host&embedded=1&id_token=… (managed install).
      if (url.pathname === "/" && req.method === "GET") {
        const shop = url.searchParams.get("shop");
        if (!isShopDomain(shop)) return htmlFor(null, landing(env));
        const idToken = url.searchParams.get("id_token");
        // No token yet (first paint without it): App Bridge will reload with one. Render the shell; JS does the rest.
        // A stale id_token (page reload after its ~1 min life) must not block the page: the shell's fetches carry fresh ones.
        if (idToken) await session(env, idToken).catch((e) => { if (!(e instanceof AuthError)) console.error(e); });
        return htmlFor(shop, appShell(env, shop));
      }

      // JSON API used by the embedded page. App Bridge adds the Bearer ID token to these fetches automatically.
      if (url.pathname === "/api/overview" && req.method === "GET") {
        const s = await session(env, bearer(req));
        const d = await gql(env, s.shop, s.token, `{ shop { name email primaryDomain { host } } currentAppInstallation { activeSubscriptions { id name status test } } }`);
        const sub = (d.currentAppInstallation?.activeSubscriptions || []).find((x: any) => x.name === PLAN_NAME && x.status === "ACTIVE");
        const plan = sub ? "pro" : "free";
        const domain = d.shop?.primaryDomain?.host || s.shop;
        await env.DB.prepare("UPDATE shopify_shops SET plan = ?, subscription_id = ?, email = ?, domain = ? WHERE shop = ?").bind(plan, sub?.id ?? null, d.shop?.email ?? null, domain, s.shop).run();
        const audit = await engineAudit(env, domain, s.shop);
        return json({ shop: d.shop?.name, domain, plan, audit, price: env.PRO_PRICE_USD, trialDays: Number(env.TRIAL_DAYS || 0) });
      }

      if (url.pathname === "/api/subscribe" && req.method === "POST") {
        const s = await session(env, bearer(req));
        const host = url.searchParams.get("host") || "";
        const d = await gql(env, s.shop, s.token, `mutation Sub($name: String!, $returnUrl: URL!, $test: Boolean, $trialDays: Int, $lineItems: [AppSubscriptionLineItemInput!]!) {
          appSubscriptionCreate(name: $name, returnUrl: $returnUrl, test: $test, trialDays: $trialDays, lineItems: $lineItems) { confirmationUrl userErrors { field message } } }`, {
          name: PLAN_NAME, test: env.BILLING_TEST === "true", trialDays: Number(env.TRIAL_DAYS || 0),
          returnUrl: `https://admin.shopify.com/store/${s.shop.replace(".myshopify.com", "")}/apps/${env.SHOPIFY_API_KEY}?billing=done${host ? `&host=${encodeURIComponent(host)}` : ""}`,
          lineItems: [{ plan: { appRecurringPricingDetails: { price: { amount: env.PRO_PRICE_USD, currencyCode: "USD" }, interval: "EVERY_30_DAYS" } } }],
        });
        const c = d.appSubscriptionCreate;
        if (!c?.confirmationUrl) return json({ error: c?.userErrors?.[0]?.message || "Billing error" }, 400);
        return json({ confirmationUrl: c.confirmationUrl });
      }

      if (url.pathname === "/privacy") return Response.redirect(`${env.ENGINE_URL}/privacy`, 302);
      return htmlFor(null, landing(env), 404);
    } catch (e) {
      const auth = e instanceof AuthError;
      if (url.pathname.startsWith("/api/")) {
        // 401 + this header tells App Bridge to fetch a fresh session token and retry.
        if (!auth) console.error(e);
        return new Response(JSON.stringify({ error: auth ? "Session expired" : "Something went wrong" }), {
          status: auth ? 401 : 500, headers: { "content-type": "application/json", ...(auth ? { "x-shopify-retry-invalid-session-request": "1" } : {}) },
        });
      }
      if (!auth) console.error(e);
      return htmlFor(null, `<p>Something went wrong. Please reopen the app from your Shopify admin.</p>`, auth ? 401 : 500);
    }
  },
};

/** Run (or reuse, within 24h) the Store Leak Audit on the engine. Internal key: engine skips anonymous IP limits. */
async function engineAudit(env: Env, domain: string, shop: string) {
  let r: Response;
  try {
    r = await env.ENGINE.fetch(`${env.ENGINE_URL}/api/audit`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-internal": env.ENGINE_INTERNAL_KEY, "x-tb-source": `shopify:${shop}` },
      body: JSON.stringify({ url: domain, module: "ecom" }),
    });
  } catch (e) {
    console.error(e);
    return { error: "Audit unavailable right now. Please try again in a few minutes." };
  }
  const d: any = await r.json().catch(() => ({}));
  if (!r.ok) return { error: d.error || "Audit unavailable right now" };
  return { score: d.score, url: d.url, summary: d.summary, findings: (d.findings || []).filter((f: any) => !f.pass).slice(0, 5) };
}

async function webhooks(req: Request, env: Env): Promise<Response> {
  const raw = await req.text();
  if (raw.length > 256 * 1024) return new Response("too large", { status: 413 });
  if (!(await verifyWebhookHmac(env.SHOPIFY_API_SECRET, raw, req.headers.get("x-shopify-hmac-sha256")))) return new Response("unauthorized", { status: 401 });
  const topic = req.headers.get("x-shopify-topic");
  const shop = req.headers.get("x-shopify-shop-domain");
  if (!isShopDomain(shop)) return new Response("ok");
  switch (topic) {
    case "app/uninstalled":
      await env.DB.prepare("UPDATE shopify_shops SET uninstalled_at = datetime('now'), access_token = NULL, token_expires_at = NULL, plan = 'free', subscription_id = NULL WHERE shop = ?").bind(shop).run();
      break;
    case "app_subscriptions/update": {
      let p: any = {};
      try { p = JSON.parse(raw)?.app_subscription ?? {}; } catch { return new Response("bad json", { status: 400 }); }
      const subId = p.admin_graphql_api_id ?? null;
      if (p.status === "ACTIVE" && p.name === PLAN_NAME) {
        await env.DB.prepare("UPDATE shopify_shops SET plan = 'pro', subscription_id = ? WHERE shop = ?").bind(subId, shop).run();
      } else {
        // Only the subscription we're tracking can downgrade the shop: a late "CANCELLED" for an older subscription
        // (e.g. replaced by a new one) must not cancel a live Pro plan.
        await env.DB.prepare("UPDATE shopify_shops SET plan = 'free', subscription_id = NULL WHERE shop = ? AND (subscription_id IS NULL OR subscription_id = ?)").bind(shop, subId).run();
      }
      break;
    }
    case "shop/redact": // 48h after uninstall: erase everything about the shop.
      await env.DB.prepare("DELETE FROM shopify_shops WHERE shop = ?").bind(shop).run();
      break;
    case "customers/data_request":
    case "customers/redact":
      break; // We never read or store customer data (scopes: read_themes only), so there is nothing to export or erase.
  }
  return new Response("ok");
}

function landing(env: Env) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TightBucket: Store Leak Audit for Shopify</title></head>
<body style="font:16px/1.55 system-ui,sans-serif;max-width:640px;margin:48px auto;padding:0 20px;color:#0B1324">
<h1 style="margin:0 0 8px">TightBucket: Store Leak Audit</h1><p>Find what's costing your Shopify store sales: mobile speed, shipping and returns clarity, reviews, product schema and email authentication. Install it from the Shopify App Store, or <a href="${esc(env.ENGINE_URL)}/store-audit" style="color:#0F766E">run a free audit on the web</a>.</p></body></html>`;
}

function appShell(env: Env, shop: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="shopify-api-key" content="${esc(env.SHOPIFY_API_KEY)}">
<script src="https://cdn.shopify.com/shopifycloud/app-bridge.js"></script>
<title>TightBucket: Store Leak Audit</title>
<style>
:root{--ink:#0B1324;--muted:#5B6778;--line:#E3E8EF;--brand:#0F766E;--tint:#E6F4F2;--leak:#EA580C;--leak-t:#FFF1E8}
*{box-sizing:border-box}body{margin:0;font:14px/1.5 -apple-system,BlinkMacSystemFont,"San Francisco","Segoe UI",Roboto,sans-serif;color:var(--ink);background:#F1F2F4}
main{max-width:880px;margin:0 auto;padding:20px 16px}.card{background:#fff;border-radius:12px;padding:20px;margin:0 0 16px;box-shadow:0 1px 0 rgba(0,0,0,.05),0 0 0 1px rgba(0,0,0,.04)}
h1{font-size:20px;margin:0 0 4px}h2{font-size:16px;margin:0 0 8px}.muted{color:var(--muted)}.score{font-size:48px;font-weight:800;line-height:1}
.band{display:inline-block;padding:3px 10px;border-radius:99px;font-weight:700;font-size:12px;color:#fff}
.leak{border-top:1px solid var(--line);padding:12px 0}.leak:first-of-type{border-top:0}.leak b{display:block}
.btn{display:inline-block;background:var(--brand);color:#fff;border:0;border-radius:8px;padding:9px 14px;font:inherit;font-weight:600;cursor:pointer;text-decoration:none}
.btn.alt{background:#fff;color:var(--ink);box-shadow:inset 0 0 0 1px var(--line)}.row{display:flex;gap:16px;align-items:center;flex-wrap:wrap}
.skel{height:14px;background:#EEF0F3;border-radius:6px;margin:8px 0}
</style></head><body><main id="app" data-shop="${esc(shop)}">
<div class="card"><h1>Store Leak Audit</h1><p class="muted">Checking your storefront. This takes about 20 seconds the first time.</p><div class="skel" style="width:60%"></div><div class="skel" style="width:85%"></div><div class="skel" style="width:40%"></div></div>
</main><script src="/app.js"></script></body></html>`;
}

/** Embedded page logic. fetch() inside an App Bridge app gets the session token attached automatically. */
const APP_JS = `(() => {
  const app = document.getElementById("app");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const band = (n) => n >= 90 ? ["Watertight", "#15803D"] : n >= 75 ? ["Tight", "#0F766E"] : n >= 50 ? ["Leaky", "#B45309"] : ["Pouring out", "#B91C1C"];
  async function load() {
    const r = await fetch("/api/overview");
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { app.innerHTML = '<div class="card"><h1>Store Leak Audit</h1><p>' + esc(d.error || "Something went wrong.") + '</p></div>'; return; }
    const a = d.audit || {};
    const [label, color] = a.score != null ? band(a.score) : ["", "#5B6778"];
    const leaks = (a.findings || []).map((f) => '<div class="leak"><b>' + esc(f.title) + ' <span class="muted" style="font-weight:400">' + esc(f.metric) + '</span></b>' + esc(f.fix) + '</div>').join("") || '<p>No leaks found on the checks we run. Nice work.</p>';
    app.innerHTML =
      '<div class="card"><div class="row"><div><div class="score">' + (a.score ?? "–") + '<span class="muted" style="font-size:18px">/100</span></div><div class="muted">Bucket Score</div></div>' +
      '<div style="flex:1;min-width:220px"><h1>' + esc(d.domain) + '</h1>' + (label ? '<span class="band" style="background:' + color + '">' + label + '</span>' : '') +
      '<p style="margin:8px 0 0">' + esc(a.summary || a.error || "") + '</p></div></div></div>' +
      '<div class="card"><h2>Leaks to plug, in order</h2>' + leaks + (a.url ? '<p style="margin:12px 0 0"><a class="btn alt" target="_blank" rel="noopener" href="' + esc(a.url) + '">Full report with evidence</a></p>' : '') + '</div>' +
      (d.plan === "pro"
        ? '<div class="card"><h2>Pro is active</h2><p class="muted">We re-check your store every week and email you when something breaks.</p></div>'
        : '<div class="card"><h2>Catch leaks before they cost you sales</h2><p class="muted">Pro re-checks your store every week and emails you the moment your score drops, with the fix for each new leak. $' + esc(d.price) + '/month' + (d.trialDays ? ', ' + d.trialDays + '-day free trial' : '') + ', billed by Shopify.</p><button class="btn" id="up">Start Pro</button></div>');
    const up = document.getElementById("up");
    if (up) up.addEventListener("click", async () => {
      up.disabled = true; up.textContent = "Opening…";
      const host = new URLSearchParams(location.search).get("host") || "";
      let d = {};
      try { const r = await fetch("/api/subscribe?host=" + encodeURIComponent(host), { method: "POST" }); d = await r.json().catch(() => ({})); }
      catch { d = { error: "Network error. Please try again." }; }
      if (typeof d.confirmationUrl === "string" && d.confirmationUrl.startsWith("https://")) open(d.confirmationUrl, "_top");
      else { up.disabled = false; up.textContent = "Start Pro"; alert(d.error || "Billing error"); }
    });
  }
  load().catch(() => { app.innerHTML = '<div class="card"><p>Couldn\\'t load. Please refresh.</p></div>'; });
})();`;
