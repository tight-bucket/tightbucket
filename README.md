# TightBucket

**Stop pouring traffic into a leaky bucket.** [tightbucket.pages.dev](https://tightbucket.pages.dev)

TightBucket finds where a website leaks revenue (speed, pricing clarity, forms, proof, email deliverability), scores it out of 100, and ranks the fixes by impact. One brand serves four audiences, each with its own audit, free tools and upgrade path:

| Audience | Audit | Free tools |
|---|---|---|
| E-commerce | `/store-audit` | Shopify speed test, cart-abandonment calculator |
| SaaS founders | `/saas-audit` | Pricing-page grader, churn-risk scorer, SaaS churn calculator |
| Sales directors | `/pipeline-audit` | DMARC checker, cold-email grader, demo-form grader, lead-list prioritiser, pipeline-velocity calculator |
| Agencies | `/agency-audit` | Cold-email grader, lead-list prioritiser, plus white-label reports and a 30% recurring partner programme |

Everything runs on **one Cloudflare Worker on the free tier**: static site, API, report pages, Whop member app, admin cockpit, webhooks and cron. A built-in **quota governor** keeps it at ≤ 20% of every free quota (D1, Workers AI, requests; no KV), and CI at ≤ 20% of GitHub's free Actions minutes; see [docs/QUOTAS.md](docs/QUOTAS.md). Live (pre-launch): https://0x.tightbucket.workers.dev (its own Cloudflare account and GitHub account, `tight-bucket`). Checkout is on **Whop**, and email goes through **Gmail with an app password** (SMTP/IMAP; no Google Cloud project, see [docs/GMAIL.md](docs/GMAIL.md)). A human is needed for about 25 minutes a day, through a phone-installable cockpit.

```
                ┌──────────────────── inbound "flower" ─────────────────────┐
  SEO landers · 10 free tools · share cards + score badges · open methodology
  Chrome extension · WordPress plugin · Shopify app · data reports · Whop Discover
                └──────────────────────────┬────────────────────────────────┘
                                           ▼
  instant audit (/api/audit) ──► report /r/:slug ──► email capture ──► nurture (Gmail API)
                                           │                                │
  cron 04:00 UTC: hiring/community signals ──► audits ──► touches (cockpit; LinkedIn stays manual)
                                           ▼                                ▼
                     /go/pro → Whop checkout ──► webhook ──► member + Whop app (monitors, API key, white-label)
```

## Products
| Plan | Price | Includes | Sold on |
|---|---|---|---|
| Anonymous | free | 5 instant audits/day, all browser tools and calculators | |
| TightBucket Free | $0 | 3 audits/mo, 1 monthly monitor, report history | Whop |
| TightBucket Leads | $49/mo (founding $29/mo for life, first 50, code FOUNDING29) | 100 evidence leads/mo in weekly packs, 1 country + 1 niche, white-label reports, CSV + API, 3 seats | Whop |
| TightBucket Leads Pro | $99/mo | 300 leads/mo, 5 countries + 5 niches, 25 exclusive 30-day claims, warm requests, 10 seats | Whop |
| ~~Pro $39 · Agency $149 · Fix Sprint $300+~~ | retired 2026-11-06 | Hidden on Whop; still mapped in `WHOP_PLAN_MAP` so anyone on them keeps their plan | Whop |
| Shopify Pro | $19/mo | Weekly store re-checks and alerts, inside Shopify admin | Shopify Billing |

Referrals: +1 monitor per activated referral (max 10).

![Leads](apps/web/static/covers/leads-card.jpg) ![Leads Pro](apps/web/static/covers/leads_pro-card.jpg)

Every product has a cover, an OG image and a square in `apps/web/static/covers/`; store and social art is in `apps/web/static/promo/`; 32 real screenshots are in `apps/web/static/shots/`. All three are generated from the running product (see SETUP §13). Customers find them at `/products`, `/downloads` and `/guides` (8 guides plus a complete PDF manual). The owner's cockpit tour is **[docs/OWNER-MANUAL.md](docs/OWNER-MANUAL.md)** (PDF alongside).

## Quick start
```bash
npm install
npm run dev          # http://localhost:8787 · cockpit /admin/ · no Cloudflare login needed
npm run check        # typecheck + the full worker test suite + methodology drift
node scripts/smoke.mjs http://localhost:8787 --browser   # HTTP checks + headless crawl for JS/CSP errors
npm run package      # store-ready zips + art + listing copy → release/
npm run deploy       # build → preflight → migrations → deploy (or push to main)
```
Going live: **[docs/SETUP.md](docs/SETUP.md)**. Daily and weekly loops and incident playbooks: **[docs/RUNBOOKS.md](docs/RUNBOOKS.md)**. Brand rules: **[docs/BRAND.md](docs/BRAND.md)**. Cockpit walkthrough: **[docs/OWNER-MANUAL.md](docs/OWNER-MANUAL.md)**.

## Repo map
| Path | What |
|---|---|
| `brand/` | `brand.json` is the single source of truth: name, colours, bands, modules, products, store names. Also holds the logo SVGs and generators. |
| `worker/src/index.ts` | Router: public API, reports, Whop app, webhooks, OAuth, admin API, `/go/*`, `/p/*`. Static assets are the fallback. |
| `worker/src/audit/` | Fetch (SSRF-guarded) → extract → weighted checks in 4 modules, plus PageSpeed and DNS. Honours bot opt-outs. |
| `worker/src/api/` | `/api/audit` (anonymous, IP-limited) and `/api/v1` (API key: `GET /me`, `POST /audits`, `GET /audits/:slug`) |
| `worker/src/mail/` | Gmail OAuth, MIME, priority outbox with budgets, reply triage, sequences, digest, unsubscribe and delete links |
| `worker/src/growth/` | Share cards, badges, compare, programmatic pages, data report, referrals, content drafts |
| `worker/src/growth/leakIndex.ts`, `scripts/leak-index/`, `press/leak_index.py` | The monthly **Shopify Leak Index**: the harvest workflow builds one edition a month from the audited stores (proven checks only) into D1 `leak_index`; the Worker serves `/leak-index`, `/leak-index/YYYY-MM` (+ `.csv`, `.json`) and `/api/leak-index`; the press posts each edition once per armed rail with a chart card, following the same `topic_max_rails` daily limit as every post (the rest go out on later days). |
| `worker/src/leads/widget.ts`, `apps/web/static/w.js`, `apps/web/assets/embed.js` | The Leads Pro **audit widget**: agencies paste a two-line snippet on their own site; `w.js` frames `/embed/KEY` (CSP `frame-ancestors` = only the sites the agency lists), visitors audit their store and see the result white-labelled, and the lead lands in the app (`leads/widget`, CSV) and the owner's inbox. Widget audits never feed our own prospecting; capped at 300 a month per workspace and 5 a day per visitor IP. |
| `worker/src/whop/`, `webhooks/` | Whop app iframe (ES256 JWT via JWKS), entitlements, Standard-Webhooks verification and dedupe |
| `worker/src/lib/` | Security headers/CSP, SSRF guard, body limits, privacy (deletion, opt-outs, retention), crypto |
| `worker/src/admin/` | Cockpit API behind the built-in owner login (password only by default; an authenticator code is required only if `OWNER_TOTP_SECRET` is set; lockout, session cookie). Cloudflare Access is optional on top. |
| `worker/migrations/` | D1 schema 0001–0018 (applied by the deploy workflow) |
| `apps/web/` | Static site: hub, 4 audit landers, 7 tools, 3 calculators, products, downloads (Chrome/WP zips built at deploy), guides help centre, pricing, partners, benchmarks, methodology, privacy, terms, bot. `static/` holds shots, covers, promo and guide PDFs |
| `apps/cockpit/` | PWA at `/admin/`: Today, Outreach, Inbox, Community, Content, Gates, Seeds, Privacy, Health |
| `integrations/chrome-extension/` | MV3 "TightBucket: Website Leak Checker" |
| `integrations/wordpress-plugin/tightbucket-leak-monitor/` | WordPress.org plugin "TightBucket Leak Monitor" |
| `integrations/shopify-app/` | "TightBucket: Store Leak Audit", a separate Worker using managed install, token exchange and Shopify Billing |
| `checks-oss/` | Generated public methodology, published as `tightbucket-checks`. CI fails if it drifts from the code. |
| `scripts/` | `build-web`, `dev`, `preflight`, `smoke`, `package`, `brand-assets` |

## Production hardening (what's in place)
- **Security:**
  - Strict CSP with no inline scripts, enforced by preflight. HSTS, `frame-ancestors 'none'` (Whop and Shopify views allow only their hosts), and `nosniff` with a referrer policy.
  - SSRF guard on every fetch: no private, loopback or metadata IPs, and no odd ports or redirects into them.
  - Request body limits, same-origin checks on admin writes, and timing-safe comparisons. Webhook replay windows and dedupe.
  - API keys are HMAC-derived (`tb_<member>_<mac>`).
- **Privacy:**
  - Every email carries unsubscribe and delete links, with hashed suppression kept after deletion.
  - Bot opt-out on `/bot` plus cockpit handling. Automatic retention sweep (IP counters 35 days, reports 24 months).
  - No cookies, and cookieless analytics.
- **Reliability:**
  - Priority email budgets under Gmail limits, plus kill switches (`kill_email`, `kill_cold`) and an auto-tripping cold-bounce gate.
  - Job retries with backoff, while permanent 4xx failures stop immediately. Error log and daily owner digest.
- **Quotas:** a self-metering governor keeps the pipeline at ≤ 20% of each Cloudflare free quota. It's cross-checked against Cloudflare analytics, paced across the day, and degrades gracefully instead of failing ([docs/QUOTAS.md](docs/QUOTAS.md)).
- **Shipping:** CI runs in one ~3-minute job: typecheck, tests, PHP lint, full build, then migrate, deploy and smoke-test production. A minutes guard holds it under 400 Actions minutes a month, and the browser crawl runs weekly. Preflight blocks deploys with placeholders, `DEV_MODE`, stale builds or missing secrets. `wrangler rollback` restores the previous version in seconds.

## Before you take money
- Register **tightbucket.pages.dev** and finish every step in [docs/SETUP.md](docs/SETUP.md) (preflight enforces most of it).
- Have a lawyer review `/privacy` and `/terms`. They are complete drafts that match what the code does, but they aren't legal advice.
- After the first real Whop payment, check that `payments.amount_cents` looks right.
- Workers Free allows 10 ms of CPU per request. If logs show `exceeded CPU` on heavy pages, Workers Paid ($5/mo) is the only upgrade this design needs.
