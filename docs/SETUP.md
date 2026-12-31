# TightBucket setup: zero to live

About 4 hours of clicking. Everything runs on free tiers. The only unavoidable cost is the domain (about $10/yr). Optional store fees are listed where they apply: Chrome $5 once, Shopify $19 once.

> **Rule:** the site goes public only after the go-live checklist (step 12). `npm run deploy` runs `scripts/preflight.mjs`, which refuses to deploy while any `REPLACE_` placeholder is left, `DEV_MODE` isn't `"false"`, the build is stale, or a required secret is missing.

## 0. Run it locally first (10 min)
```bash
npm install
npm run dev        # builds the site, creates worker/.dev.vars, applies local D1 migrations, serves :8787
```
- Site at http://localhost:8787 and cockpit at http://localhost:8787/admin/. Locally `DEV_MODE` is on, so the admin API has no auth.
- Run the crons by hand: `curl "localhost:8787/__scheduled?cron=0+4+*+*+*"` runs the daily job and `curl "localhost:8787/__scheduled?cron=*+*+*+*+*"` runs the every-minute job (it rotates between the job queue, Gmail and the inbox; add `&time=<ms>` to pick a minute).
- See what each request costs in D1: `curl localhost:8787/__meter` (dev only; `?reset` clears it). Background: [QUOTAS.md](QUOTAS.md).
- Workers AI is remote-only. Local dev drops the `[ai]` binding and falls back to Gemini, then to templates. To use AI locally, run `npx wrangler login`, then `npm run dev:ai`.
- Before every push, run `npm run check` (typecheck, 114 tests, methodology drift) and `node scripts/smoke.mjs http://localhost:8787 --browser`.

## 1. Domain, Cloudflare zone, email address (30 min)
1. **Register `tightbucket.pages.dev`** at Cloudflare Registrar (Domain Registration → Register; at-cost pricing). It was unregistered on 2026-10-26, so do this first. Any registrar works if you then point its nameservers at Cloudflare.
2. **www → apex redirect.** Static pages are served before the Worker runs, so do this with a free rule rather than in code.
   - DNS → Add record: `AAAA`, name `www`, content `100::`, **Proxied**.
   - Rules → Redirect Rules → *Create from template* → **Redirect from WWW to root**. Use status 301 and keep the query string.
3. **hello@tightbucket.com.** Email → Email Routing → enable (it adds the MX/TXT records for you).
   - Add a custom address `hello` that forwards to your Gmail, and verify the destination address.
   - Gmail → Settings → Accounts → *Send mail as* → add `hello@tightbucket.com`. Use Gmail's own SMTP option ("Treat as alias"). Replies to customers can then come from the brand address.
4. **Web Analytics (cookieless, so no cookie banner):** Analytics & Logs → Web Analytics → Add site → copy the token. It becomes `CF_BEACON_TOKEN` (step 4).
5. SSL/TLS → Overview → **Full (strict)**. Edge Certificates → **Always Use HTTPS**: on.

## 2. Cloudflare resources (10 min)
```bash
cd worker
npx wrangler login
npx wrangler d1 create tightbucket            # → paste database_id into worker/wrangler.toml (and D1_DATABASE_ID)
npx wrangler d1 migrations apply tightbucket --remote
```
Fill in every `REPLACE_…` value in `worker/wrangler.toml` `[vars]`. Whop values come from step 6. Commit with them still in place if you need to; preflight blocks the deploy, not the commit.

| Var | Value |
|---|---|
| `OWNER_NAME` | Your first name. It signs outreach and replies ("Tendai, TightBucket"). |
| `OWNER_EMAIL` | The Gmail you'll connect in step 5. The daily digest goes here. |
| `CONTACT_EMAIL` | `hello@tightbucket.com` (already set) |
| `WHOP_*` | Step 6 |
| `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` | Optional. Only if you also put Cloudflare Access in front of the cockpit (step 12). |
| `WHOP_APP_URL`, `CHROME_STORE_URL`, `SHOPIFY_LISTING_URL` | Optional, commented out. Uncomment each once its listing is live. |

## 3. Secrets (10 min)
Set each one with `npx wrangler secret put NAME` (from `worker/`):

| Secret | Where from | Required? |
|---|---|---|
| `OWNER_PASSWORD_HASH` / `OWNER_TOTP_SECRET` | `node scripts/owner-login.mjs --set` (from the repo root) | **Yes** (the password hash; `OWNER_TOTP_SECRET` is optional). Cockpit sign-in: password, plus an authenticator code if you want one (`--no-totp` = password only). The script generates both, uploads them and writes `.owner-login/qr.png` to scan. Delete `.owner-login/` afterwards. |
| `APP_SECRET` | `openssl rand -hex 32` | **Yes.** Signs API keys (`tb_…`), unsubscribe/delete links and OAuth state. Changing it rotates every API key. |
| `WHOP_WEBHOOK_SECRET` | Whop → Developer → Webhooks (`ws_…`) | Yes |
| `WHOP_API_KEY` | Whop → Developer → API keys (company key) | Yes |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Step 5 | Yes (all email) |
| `PSI_API_KEY` | Google Cloud → enable *PageSpeed Insights API* → API key, restricted to that API | Strongly recommended. Without it the speed checks are skipped. |
| `GEMINI_API_KEY` | aistudio.google.com → Get API key | Optional LLM fallback |
| `HUNTER_API_KEY` | hunter.io free plan (50 credits/mo) | Optional (contact enrichment) |
| `LINKEDIN_CLIENT_ID` / `LINKEDIN_CLIENT_SECRET` | Step 7 | Optional (scheduled posts) |
| `CF_ANALYTICS_TOKEN` | Cloudflare → My Profile → API Tokens → Create → *Account Analytics: Read* (read-only) | Recommended. The quota governor cross-checks itself against Cloudflare's numbers ([QUOTAS.md](QUOTAS.md)). |
| `INTERNAL_API_KEY` | `openssl rand -hex 32` | Only if you ship the Shopify app. It must equal that Worker's `ENGINE_INTERNAL_KEY`. |

## 4. Deploy (5 min)
- **From your machine:** `npm run deploy`. It runs the build, preflight, remote migrations and `wrangler deploy`. Then run `npm run smoke`. Before launch (placeholders still in place), use `npm run deploy:preview`.
- **From GitHub:** push to `main` and `.github/workflows/deploy.yml` runs typecheck, tests, PHP lint, a full build, remote migrations, deploy and a production smoke test. It's one job of about 3 minutes, held under 400 Actions minutes a month. The headless-browser crawl runs weekly or on demand (Actions → Run workflow → e2e). Set these in the repo:
  - Secrets: `CLOUDFLARE_API_TOKEN` (template *Edit Cloudflare Workers*, plus D1:Edit) and `CLOUDFLARE_ACCOUNT_ID`.
  - Variables:
    - `SITE_URL`: currently `https://0x.tightbucket.workers.dev`; `https://tightbucket.pages.dev` once the domain is live.
    - `CF_BEACON_TOKEN`.
    - `PREFLIGHT_PREVIEW=1` while Whop and Gmail are still being set up. Delete it at launch so preflight enforces everything.
    - `DEPLOY_SHOPIFY=true` once step 10 is done.
    - Optional `ACTIONS_MINUTES_CAP` (default 400).
- Check `$SITE_URL/api/health`, which should return `{"ok":true}`.
- **Pre-launch on workers.dev:** the site is live at `https://0x.tightbucket.workers.dev` today.
  - Pricing buttons go to `/pricing?checkout=soon` until the Whop links are filled in.
  - The cockpit (`/admin/`) answers 503 until the owner login is set (step 3), then asks for your owner password (plus an authenticator code only if you enabled one). Walkthrough: [OWNER-MANUAL.md](OWNER-MANUAL.md).
  - To move to the domain: uncomment `routes` in `worker/wrangler.toml`, set `SITE_URL` there and in the repo variable, then push.
- **Rollback:** `cd worker && npx wrangler rollback` restores the previous version in seconds. D1 migrations are additive, so older code keeps working.

## 5. Email: personal Gmail with an app password (10 min, no Google Cloud account)

This is the default sending route for everything: account mail, receipts, replies, digest and cold email.
Full guide: [docs/GMAIL.md](GMAIL.md).

1. Use a Gmail account for TightBucket only (a fresh free one is fine). Turn on **2-Step Verification**
   (myaccount.google.com/security).
2. Open **myaccount.google.com/apppasswords**, name it "TightBucket worker", and copy the 16-character password.
3. From `worker/`: `npx wrangler secret put MAILBOX_GM1_USER` (the full Gmail address) and
   `npx wrangler secret put MAILBOX_GM1_PASS` (the app password; spaces are fine). `MAILBOXES` in wrangler.toml
   already describes lane `gm1` (display name "TightBucket", 15 cold/day → 40 after 14 clean days, ≤8/hour).
4. Deploy, open the cockpit → Health → Sending lanes → **Test** (send one test to the mailbox itself).
5. Cold email needs a **postal address** (Health) and a real **OWNER_NAME** in wrangler.toml; the cockpit shows
   "Cold email is on hold: …" until both are set.
6. Optional phone push: `npx wrangler secret put NTFY_TOPIC` (see RUNBOOKS → Mailboxes).

Limits: personal Gmail allows about 500 recipients per rolling 24 hours, shared with anything you send by hand.
A gmail lane is clamped to 18/hour, so no 24-hour window can pass 432.

## 5b. Optional: Gmail API lane (needs a Google Cloud project; skip unless you want label-based triage)
1. In Google Cloud Console, create a project called "TightBucket" and **enable the Gmail API**.
2. Set up the OAuth consent screen:
   - External. App name **TightBucket**, logo `release/art/whop-icon-512.png`, support email your Gmail.
   - Home page `https://tightbucket.pages.dev`, privacy `https://tightbucket.pages.dev/privacy`, terms `https://tightbucket.pages.dev/terms`.
   - Scopes: `openid`, `email`, `gmail.send`, and `gmail.modify` (only if `GMAIL_MODE="modify"`, which enables reply triage and drafts).
3. **Publish app → In production.** In *Testing*, refresh tokens expire after 7 days and silently kill all email. An unverified production app shows a warning screen during consent. That's fine, because you're the only person who ever connects.
4. Credentials → OAuth client ID → Web application. Redirect URI: `https://tightbucket.pages.dev/oauth/google/callback`.
5. Put the ID and secret into secrets (step 3). Then cockpit → Health → **Connect Gmail**, using the same account as `OWNER_EMAIL`.
6. Cockpit → Health → set your **postal address**. CAN-SPAM requires it in every marketing email, and the outbox refuses nurture and cold mail without it. A PO box or registered-agent address is fine.

Limits: personal Gmail allows about 500 recipients/day, shared with your manual sending, and `EMAIL_DAILY_CAP=400` leaves headroom. Mail goes out in priority order: transactional, then replies, then digest and nurture, then cold (capped at `EMAIL_CAP_COLD`).

## 6. Whop (45 min)
1. Create the company **TightBucket**. Use the art from `npm run package`: `release/art/whop-icon-512.png`, the store banner `release/art/whop-store-banner-1920x1080.jpg` and one cover per product (`release/art/whop-{free,pro,agency,sprint}-1920x1080.jpg`). When the store is live, put its URL in `WHOP_STORE_URL`. Until then every "Visit the store" link falls back to `/pricing`. Copy-paste listing text is in `release/LISTINGS.md`.
2. Products:
   - **TightBucket Free:** $0 access pass. Put its store URL in `WHOP_FREE_URL`.
   - **TightBucket Pro:** $39/mo. **TightBucket Agency:** $149/mo.
   - **Fix Sprint:** one-time, from $300. Add $300/$750/$1,500 plans if you like.
3. Copy the plan ids into `WHOP_PLAN_MAP` (`{"plan_xxx":"free","plan_yyy":"pro","plan_zzz":"agency"}`) and the checkout links into `WHOP_CHECKOUT_*`. The site only ever links to `/go/free`, `/go/pro` and so on, which redirect to Whop with UTM tags.
4. **Webhook:** Developer → Webhooks.
   - URL `https://tightbucket.pages.dev/webhooks/whop`, API version v1.
   - Events: `payment.succeeded`, `payment.failed`, `membership.activated`, `membership.deactivated`, `membership.updated`.
   - Copy the `ws_…` secret into `WHOP_WEBHOOK_SECRET`. **Send test event**, then check cockpit → Health → Webhooks.
5. **App (member area):** Developer → Apps → create app.
   - Base URL `https://tightbucket.pages.dev/whop`, Experience path `/experiences/[experienceId]`, Dashboard path `/dashboard/[companyId]`.
   - Put the app id in `WHOP_APP_ID`. Install the app in your company and attach it to every product.
   - Members get their monitors, API key (`tb_…`), CSV export and white-label settings here.
   - **Sign in with Whop on the customer portal (`/app`):** in the same app's OAuth section add the redirect URI
     `<SITE_URL>/app/auth/whop/callback` (exact match) and the scopes `openid profile email`. The "Sign in with Whop"
     button appears as soon as `WHOP_APP_ID` is a real `app_…` id. PKCE alone is enough; if Whop gives you a client
     secret you may also store it: `npx wrangler secret put WHOP_CLIENT_SECRET`. Email-link and password sign-in work
     without any of this.
6. **Affiliates:** turn on Whop's affiliate program (30% recurring matches the `/partners` page).
7. After the first real payment, check that `payments.amount_cents` looks right. Whop sends decimal dollars and the code converts them to cents, preferring `usd_total`.

## 7. LinkedIn posting (optional, 20 min)
1. Create a LinkedIn Company Page for TightBucket. Use `brand/` logos; the banner is `release/art/chrome-marquee-1400x560.png`, cropped.
2. At developer.linkedin.com, create an app tied to that page. Add **Sign In with LinkedIn using OpenID Connect** and **Share on LinkedIn**.
3. Redirect URL: `https://tightbucket.pages.dev/oauth/linkedin/callback`. Then cockpit → Health → Connect LinkedIn.

Tokens last about 60 days, and the Gates tab warns 7 days before expiry. The app is used **only** to publish posts you approved in the Content tab. Connection requests and DMs stay manual (the cockpit gives you copy-paste text), because LinkedIn forbids automating them.

## 8. Seed data (20 min)
Cockpit → Seeds:
- **ATS boards** (`greenhouse,companyslug,company.com,Company`): hiring for SDR, AE, RevOps or growth roles is a "why now" signal. Start with about 50 companies you'd love as customers.
- **Companies** (`domain,audience,Name`): 20–40 per audience. The daily cron audits them, builds report pages and queues touches.
- `COMMUNITY_FEEDS` in wrangler.toml holds the Reddit/HN search RSS feeds for each audience.

## 9. Chrome extension and WordPress plugin (1 hour, mostly waiting for review)
Run `SITE_URL=https://<your live origin> npm run package`. The extension and plugin are pointed at that origin (they default to `https://tightbucket.pages.dev` in source), and listing screenshots are cut from the real captures in `apps/web/static/shots`. The same zips are also offered on the site at `/downloads`. It writes:
```
release/chrome/tightbucket-chrome-1.0.0.zip
release/wordpress/tightbucket-leak-monitor-1.0.0.zip
release/wordpress/assets/   (banners, icons, screenshot-1/2.png for the WP.org SVN /assets folder)
release/art/                (promo tiles, banners, covers, social art, icons, store screenshots)
release/LISTINGS.md         (every store's listing text, permission justifications, data-use answers)
```
- **Chrome Web Store** ($5 one-time developer fee):
  - Developer Dashboard → New item → upload the zip.
  - Paste the summary, single-purpose statement and permission justifications from `LISTINGS.md`.
  - Privacy policy URL: `https://tightbucket.pages.dev/privacy`. Review takes a few days.
  - Once it's live, set `CHROME_STORE_URL` and redeploy.
- **WordPress.org** (free):
  - Submit the zip at wordpress.org/plugins/developers/add, then reply to the reviewer's email if they ask for anything.
  - Once approved, SVN-commit the plugin to `/trunk`, tag `1.0.0`, and put `release/wordpress/assets/*` in `/assets`.
  - The free audit works without a key, so there's no trialware. A Pro/Agency API key unlocks weekly monitoring.
- **New versions:** bump `manifest.json` `version`, or the plugin header `Version` *and* readme `Stable tag`. `package.mjs` refuses to package if they differ. Then re-run `npm run package`.

## 10. Shopify app (optional, 1–2 hours plus review)
See `integrations/shopify-app/README.md`. Summary: a separate Worker at `tightbucket-shopify.tightbucket.workers.dev` with managed install, token exchange and Shopify Billing at $19/mo. It calls the main Worker through a service binding authenticated with `INTERNAL_API_KEY`. Partner account: free. Listing fee: $19 once.

## 11. Search, methodology and listings (20 min)
- Add the domain to Google Search Console and Bing Webmaster Tools. Submit `/sitemap.xml` and `/p/sitemap.xml`.
- Publish `checks-oss/` as a public GitHub repo, **`tightbucket-checks`**, and link it from `/methodology`.
- List *TightBucket Free* publicly on Whop Discover.

## 12. Go-live checklist
- [ ] Every `REPLACE_` value filled in, and `DEV_MODE="false"` (preflight enforces both).
- [ ] *(Optional extra layer: the cockpit already has its own login)* **Cloudflare Zero Trust → Access → Applications → Self-hosted:**
  - Domain `tightbucket.pages.dev`, path `/admin`. This covers `/admin/*` and `/admin/api/*`.
  - Policy: Allow → emails = you.
  - Copy the **AUD tag** into `ACCESS_AUD` and your team domain into `ACCESS_TEAM_DOMAIN`, then redeploy. The Worker verifies the Access JWT itself too.
- [ ] `npm run smoke` passes. It checks that the admin API is protected and that www redirects to the apex.
- [ ] Gmail connected and postal address set. A test subscribe from a report page arrives with working unsubscribe and delete links.
- [ ] A Whop test event returns 200 in Health → Webhooks, and a $0 purchase of TightBucket Free creates a member.
- [ ] `brand/brand.json` → `legal.entity` and `legal.jurisdiction` are correct, then rebuild. **Have a lawyer review `/privacy` and `/terms`.** They are complete drafts built around what the code actually does, but they aren't legal advice.
- [ ] Kill switches (`kill_email`, `kill_cold`) are visible in Health and tested once.
- [ ] If Workers logs show `exceeded CPU` errors, upgrade to Workers Paid ($5/mo). It's the only paid upgrade this design may need.

## 13. Screenshots, covers, guides (regenerate after UI changes)
All marketing visuals and user guides are generated from the real product, so they never drift from what customers see.
```bash
npm run dev                                         # local engine on :8787 (separate shell)
node scripts/seed-demo.mjs                          # demo audits + members (refuses non-localhost)
SHOT_OWNER_PASSWORD=<local password> node scripts/screenshots.mjs --wp http://localhost:8090 [--only cockpit,whop]
node scripts/covers.mjs                             # apps/web/static/covers + promo (product covers, store/social art)
SITE_URL=http://localhost:8787 node scripts/build-web.mjs && node scripts/guides-pdf.mjs   # guide PDFs
node scripts/owner-manual-pdf.mjs                   # docs/OWNER-MANUAL.pdf
```
- Screenshots: 32 JPEGs in `apps/web/static/shots/` covering the site, reports, cockpit, Whop dashboard, Chrome, Shopify and WordPress. The WordPress shots need a local WordPress with the plugin active (`--wp`); skip that section with `--only` if you don't have one.
- Guides live in `apps/web/guides.mjs` (rendered at `/guides/<slug>`, printed to `/downloads/guides/<slug>.pdf` plus `manual.pdf`).
- Commit the regenerated files; CI deploys them with the site.

