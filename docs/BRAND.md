# TightBucket brand guide

**One line:** *Stop pouring traffic into a leaky bucket.*
**What we do:** Free 20-second audits that show exactly where a website leaks revenue, with the evidence and the fix. Then monitoring that tells you when a leak comes back.

Single source of truth: `brand/brand.json`. Everything (site, reports, emails, cockpit, Chrome extension, WordPress plugin, Shopify app, store art) reads from it or is generated from it. Change it there, then run `python3 brand/tools/make_logos.py` (only if the name changed) and `npm run build:web`.

## The idea
Marketers already know the "leaky bucket": you pay for traffic, then lose it to slow pages, confusing pricing, long forms, missing proof and emails that land in spam. TightBucket is the bucket inspector. It finds the holes, shows its evidence, and tells you which one to plug first.

## Name and usage
- Always **TightBucket**: one word, capital T and B. Never "Tight Bucket", "Tightbucket" or "TB".
- The crawler is **TightBucketBot** (`/bot` explains it).
- The score is the **Bucket Score** (0–100). Its bands:

| Score | Band | Colour | Meaning |
|---|---|---|---|
| 90–100 | **Watertight** | `#15803D` | Nothing material leaking |
| 75–89 | **Tight** | `#0F766E` | A few drips worth fixing |
| 50–74 | **Leaky** | `#B45309` | Real money leaking; fix the top 3 |
| 0–49 | **Pouring out** | `#B91C1C` | Urgent; the first fix pays back fast |

## Products
| Product | Price | One-liner |
|---|---|---|
| TightBucket Free | $0 | Instant audits plus monthly monitoring for one site |
| TightBucket Pro | $39/mo | Weekly monitoring for 5 sites, competitor tracking, exports, API |
| TightBucket Agency | $149/mo | 25 client sites, white-label reports, prospect audits |
| Fix Sprint | from $300 | We implement your top fixes, fixed price, scoped before you pay |

Audits: **Store Leak Audit** (e-commerce) · **SaaS Signup Leak Audit** · **Pipeline Leak Audit** (B2B sales) · **Agency Proof Audit**.

## Logo
| File | Use |
|---|---|
| `brand/logo.svg` | Primary, on light backgrounds |
| `brand/logo-on-dark.svg` | On ink/dark backgrounds |
| `brand/mark.svg` | Favicon, small spaces (≤32px) |
| `brand/icon.svg` | App icon (Chrome, Shopify, WordPress, PWA, Whop) |

The mark is a bucket with a check, meaning "inspected and sealed". Keep clear space of at least half the mark's height on every side. Don't recolour the wordmark halves, add effects, or put the light logo on busy photos.

## Colour
| Token | Hex | Use |
|---|---|---|
| Ink | `#0B1324` | Text, dark surfaces, OG images |
| Tide (brand) | `#0F766E` | Primary buttons, links, "Bucket" in the wordmark. 5.5:1 contrast on white |
| Tide dark | `#115E59` | Hover |
| Tide tint | `#E6F4F2` | Pills, highlights |
| Water | `#38BDF8` | Decorative only (never text on white) |
| Leak | `#EA580C` | **Only for leaks**: failed checks, "biggest leak" callouts, kicker pills. Never for success or primary CTAs |
| Surface | `#F6F8FA` · Line `#E3E8EF` · Muted `#5B6778` | Layout |

## Type
- **Display:** Archivo Black (OFL, self-hosted at `/assets/fonts/`), for headlines and the score number only.
- **Body:** the system UI stack. It's fast, private (no font CDN) and native on every device.
- Raster images (OG, store art) use Archivo Black plus DejaVu Sans, bundled in `brand/fonts/` so CI renders identically.

## Voice
1. **Evidence first.** Every claim points at something we measured: "Your demo form has 9 fields", not "Your form is too long".
2. **Plain and specific.** Short sentences. Numbers over adjectives. No "revolutionise", "unlock" or "supercharge".
3. **Kind, not alarmist.** "Here's the cheapest fix" beats "You're losing thousands!" No fake urgency, no countdown timers.
4. **One water pun per page, max.** "Watertight" and "plug the leak" are earned; "making a splash" isn't.
5. **Honest limits.** Say what we can't see (logged-in flows, custom DKIM selectors). Heuristics can be wrong; the evidence lets people check us.

| Instead of | Write |
|---|---|
| "Boost conversions by 300%!" | "Shipping costs aren't visible on your product page. Stores that show them near the price usually see fewer cart drop-offs." |
| "Our AI-powered platform…" | "We read your public pages, run Google PageSpeed and check your DNS." |
| "Act now!" | "Fix the first one this week; it's usually the cheapest win." |

## Email signature
```
{Owner name}
TightBucket · tightbucket.pages.dev
Free website leak audits for stores, SaaS, sales teams and agencies
```
