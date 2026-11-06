# Audit precision harness

Measures how often each check's FAIL is true, so we only sell (and only open cold emails with) claims that hold.

1. `run.ts` runs the real audit code (`collect` + `evaluate`) on a list of domains twice: at production Worker
   limits and on whole pages. Every HTTP body is cached, so both runs and the reference judge identical bytes.
2. `reference.py` re-judges every FAIL with an independent checker: BeautifulSoup instead of regex extraction,
   wider evidence rules (more review apps, microdata, any purchase control, other languages), Google DNS instead of
   Cloudflare DNS.
3. A person reads every row the reference refutes and records a verdict in `review.json`
   (`audit-correct` = the reference was wrong). Unreviewed refutations count against the audit.
4. `rendered.py` opens every confirmed store-page failure (add-to-cart, shipping, returns, reviews) in headless
   Chromium, lets scripts run, scrolls, and looks again. Static HTML can't see banners and review widgets that apps
   inject after load. A person reads every hit; real ones go into `review.json` as `audit-wrong` with
   `"stage": "rendered"` and count against the check even though the static reference agreed.
5. `summarise.py` writes `worker/src/audit/precision.json` (read by outreach and /methodology) and
   `checks-oss/PRECISION.md`. A check is **proven** at >= 95% confirmed on >= 20 judged failures, on whole pages and
   at production limits. Only proven checks may lead a first-touch email (`leakPhrase.ts`).

```
export PATH=...node22/bin:$PATH
npx esbuild scripts/precision/run.ts --bundle --platform=node --format=esm --outfile=OUT/run.mjs
node OUT/run.mjs domains.txt OUT/out            # domains: one per line
python3 scripts/precision/reference.py OUT/out  # needs beautifulsoup4, dnspython
python3 scripts/precision/rendered.py OUT/out ecom.reviews ecom.shipping_clarity ecom.atc_cta ecom.returns  # needs playwright + chromium; ~25 min
python3 scripts/precision/summarise.py OUT/out scripts/precision/review.json worker/src/audit/precision.json checks-oss/PRECISION.md
```

## What the first run (2026-11-06, 330 random Shopify stores) changed

False claims found and fixed before anything was published:

- Text checks used English patterns on Japanese, French, German, Dutch, Vietnamese and Spanish stores: every
  "not found" there was false. Wording checks now only report absence on English pages (`needsEnglish`).
- Pages past the 400 KB Worker cap (8 of 40 product pages had the add-to-cart button beyond it) and pages with more
  than 30,000 characters of text (45 of 585): absence is no longer reported from what we didn't read.
- Microdata and broken JSON-LD were reported as "no structured data". Microdata counts now; broken JSON is reported
  as broken.
- A footer "Returns" link was reported as "no returns wording"; the claim is now "no returns window stated".
- Shipping promises like "free U.S. standard shipping" and "ships nationwide in 1-2 days" were missed.
- Two DMARC records (receivers ignore both), `og:image:url`, `&ndash;` in titles, duplicate meta descriptions,
  lazy images with only `srcset`, and failed DNS lookups reported as missing records.

### Rendered re-check (same day)

146 confirmed store-page failures opened in Chromium. 4 real misses, all script-injected: shipping banners on
belcasi.com, brainwavzaudio.com and tatesbakeshop.com (a headless storefront), and a customer-reviews bar on
cheapsleep.net. Two hits were noise (store pickup times; a "50% off" link). Result: **shipping drops to 27/30 (90%),
below the bar**, so it no longer opens emails until the harvest re-checks shipping fails in a browser. Reviews hold
at 27/28 (96%). Returns 84/84 and add-to-cart 4/4 were untouched.
