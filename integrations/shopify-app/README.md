# TightBucket: Store Leak Audit (Shopify app)

An embedded Shopify admin app served by its own small Worker (`tightbucket-shopify`) at **https://tightbucket-shopify.tightbucket.workers.dev**. It runs TightBucket's Store Leak Audit on the merchant's live storefront, shows the Bucket Score with leaks ranked by impact, and sells a **$19/mo Pro plan through Shopify Billing**, with weekly re-checks and email alerts.

> **Shopify Pro ($19) is not web Pro ($39).** Shopify's rules require billing through Shopify, so the app has its own narrower plan: the Store Leak Audit for that one store, weekly monitoring and email alerts. Web Pro on Whop covers 500 audits/mo across any sites, 5 monitors, CSV export and the API. Don't promise web-Pro features inside the Shopify listing, and don't link to Whop checkout from inside the app (Shopify forbids off-platform billing).

## How it works
| Piece | Implementation |
|---|---|
| Install | **Managed installation.** Scopes, URLs and webhooks come from `shopify.app.toml` (`shopify app deploy`). There are no OAuth redirect routes. |
| Auth | App Bridge (CDN script) gives the page a session **ID token**. `src/session.ts` verifies it (HS256 with the API secret, `aud` = API key, `exp`/`nbf` with 10 s leeway, `iss` host == `dest` host == a `*.myshopify.com` shop). |
| Access token | **Token exchange** for an *expiring offline* token (`expiring=1`, required for new public apps). It's stored AES-GCM-encrypted with `TOKEN_ENC_KEY` in D1 `shopify_shops`. No refresh tokens: when the token is within 5 min of expiry, the next request re-exchanges using the merchant's current ID token. |
| Audit | Calls the main Worker through the **`ENGINE` service binding** (`POST /api/audit`, module `ecom`) with header `x-tb-internal: ENGINE_INTERNAL_KEY`. The engine then skips its anonymous IP limit and still applies its SSRF guard and bot opt-outs. Results are reused for 24 h. |
| Billing | `appSubscriptionCreate` "TightBucket Pro", $19 every 30 days, `TRIAL_DAYS` trial, `test` = `BILLING_TEST`. The plan syncs on every app load (`activeSubscriptions`) and from the `app_subscriptions/update` webhook. |
| Monitoring | The main Worker's daily cron enqueues `shopify_monitor` jobs for Pro shops (weekly). It re-audits the store and emails the shop owner the top 3 leaks whenever the score moves by 5 or more points. |
| Webhooks (`/webhooks`, HMAC-verified) | `app/uninstalled`: token wiped, plan → free. `app_subscriptions/update`: plan sync. `shop/redact`: row deleted. `customers/data_request` and `customers/redact`: acknowledged, because the app stores no customer data. |
| Security | The embedded page sends CSP `frame-ancestors https://{shop} https://admin.shopify.com` and `script-src 'self' https://cdn.shopify.com`. No inline scripts. |

## Setup (about 1–2 hours plus review)
Prerequisites: the main Worker is deployed (docs/SETUP.md steps 1–4) and migrations 0002 and 0003 are applied to D1.

1. **Partner account** (free) at partners.shopify.com, plus a **development store** for testing.
2. **Create the app:** Partners → Apps → Create app → *Create app manually*, name **TightBucket: Store Leak Audit**. Copy the **Client ID** and **Client secret**.
3. **Config:** put the Client ID in `shopify.app.toml` → `client_id`, and the D1 `database_id` in `wrangler.toml` (the same database as the main Worker).
4. **Secrets** (run from `worker/`, so wrangler resolves):
   ```bash
   npx wrangler secret put SHOPIFY_API_KEY      -c ../integrations/shopify-app/wrangler.toml   # Client ID
   npx wrangler secret put SHOPIFY_API_SECRET   -c ../integrations/shopify-app/wrangler.toml   # Client secret
   npx wrangler secret put TOKEN_ENC_KEY        -c ../integrations/shopify-app/wrangler.toml   # openssl rand -hex 32
   npx wrangler secret put ENGINE_INTERNAL_KEY  -c ../integrations/shopify-app/wrangler.toml   # = main worker INTERNAL_API_KEY
   npx wrangler secret put INTERNAL_API_KEY                                                    # main worker, same value
   ```
5. **Deploy the Worker:** `npm run deploy:shopify` from the repo root. Or set the GitHub variable `DEPLOY_SHOPIFY=true` and CI deploys it after the main Worker. The custom domain `tightbucket-shopify.tightbucket.workers.dev` is created automatically, because the zone is on your account.
6. **Push the app config** (scopes, URLs, webhooks) with the Shopify CLI:
   ```bash
   cd integrations/shopify-app
   npx @shopify/cli@latest app deploy      # reads shopify.app.toml; log in when prompted
   ```
7. **Test on the dev store:** Partners → your app → *Test on development store*. Then check:
   - The app opens inside the admin and shows a score.
   - **Upgrade** opens Shopify's approval page; after approving, you land back in the app and see the Pro badge.
   - Uninstall, then confirm `npx wrangler d1 execute tightbucket --remote --command "SELECT shop, plan, access_token IS NULL FROM shopify_shops"` shows the token wiped.
8. **Listing:**
   - Pay the one-time $19 developer registration.
   - Copy text from `release/LISTINGS.md` and use the icon `release/art/shopify-icon-1200.png`.
   - Take 3 screenshots at 1600×900 of the app inside the dev store admin.
   - Privacy policy: `https://tightbucket.pages.dev/privacy`. Support email: `hello@tightbucket.com`.
   - Submit for review.
9. **After approval:** set `BILLING_TEST = "false"` in `wrangler.toml`, redeploy, and set `SHOPIFY_LISTING_URL` in the main `worker/wrangler.toml` so the site links to the listing.

## Local testing
`worker/test/` covers the ID-token verifier (good, expired, wrong audience, mismatched `dest`), token exchange request shape, freshness logic and webhook HMAC. Run `npx vitest run` from `worker/`. A full embedded run needs a dev store and a public URL (`cloudflared tunnel --url http://localhost:8788`, with the tunnel URL set temporarily as `application_url`).

## Review checklist (common rejection reasons)
- [ ] Opens immediately after install, with no extra login screen (managed install plus token exchange does this).
- [ ] All billing goes through Shopify, and there are no links to Whop or external checkout inside the app.
- [ ] Compliance webhooks respond 200 and are HMAC-verified.
- [ ] Minimum scopes only (`read_themes`).
- [ ] Listing screenshots show the real app UI, and the pricing in the listing matches `PRO_PRICE_USD` and `TRIAL_DAYS`.
