# Store harvest

Daily GitHub Actions job (`.github/workflows/harvest.yml`, 02:40 UTC) that fills the D1 `stores` table for
TightBucket Leads. Pause it by setting the repository variable `HARVEST_ENABLED` to `0`.

1. **Discover:** today's 1/28 of the Tranco top-1M and CrUX top-1M lists (1.61M hosts merged, ~57k a day), Shopify
   storefronts by DNS (23.227.38.0/24). A full pass takes 28 days and needs no saved state.
2. **Audit:** the stores due longest, never-audited first: the real audit (`collect` + `evaluate`) on whole pages,
   plus Shopify's public `/meta.json`. One UPDATE per store.

Rules: robots.txt for every URL (TightBucketBot, else `*`; unreachable robots.txt = read nothing), bot opt-outs and
email opt-outs honoured, generic inboxes on the store's own domain only (never a person), one shared pacer for all
stores (12 requests/s), any HTTP 429 pauses everything and defers the store untouched.

Why `http.ts`: Node's built-in fetch sends browser fetch-metadata headers (`sec-fetch-mode: cors`) that Shopify's edge
answers with 429 even at 1.5 requests/s. A plain `node:https` client at 15 requests/s got none (6 Nov 2026).

## First runs (6 Nov 2026)

| | |
|---|---|
| Hosts per daily slice | 57,421 checked by DNS in 68 s on a GitHub runner |
| Shopify per slice | 1,978 (3.4%), so about 55k storefronts across both lists |
| Audits per run | 617 in ~4.5 min (604 ok, 9 robots.txt, 2 password, 2 errors, 0 HTTP 429) |
| Run length | 6 min 11 s wall, 7 billable minutes; D1 3.8k rows written |
| First full audit pass | ~55k / ~620 a day: about 90 days, then each store every ~3 months |
| Of 1,088 audited stores | DMARC fail 70%, title/meta 48%, product schema 25%, returns 22%, share image 20%, SPF 14% |
| Generic published inbox | 40% of stores |
| Third-party builder credit | 1.6% of Shopify stores; ~1% of a random 856 top-1M homepages once theme vendors are removed |
