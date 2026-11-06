# Audit precision (2026-11-06)

Sample: 322 randomly drawn Shopify stores (263 with a product page reached). Every failure was re-judged on the same bytes by an independent checker (different parser, wider evidence rules, a different DNS resolver), and every store-page failure was re-checked in a real browser after scripts ran. Every disagreement was read by a person.

A check is **proven** at >= 95% confirmed on at least 20 judged failures, on whole pages and at production limits.

| Check | Failures judged | Confirmed | Precision | Production-limit run | Status |
|---|---|---|---|---|---|
| `ecom.atc_cta` | 4 | 4 | 100% | 2/2 | too-few-cases |
| `ecom.payment_trust` | 5 | 5 | 100% | 3/3 | too-few-cases |
| `ecom.product_schema` | 91 | 91 | 100% | 33/33 | proven |
| `ecom.returns` | 84 | 84 | 100% | 14/14 | proven |
| `ecom.reviews` | 28 | 27 | 96% | 6/6 | proven |
| `ecom.shipping_clarity` | 30 | 27 | 90% | 9/11 | below-bar |
| `email.dmarc` | 226 | 226 | 100% | 226/226 | proven |
| `email.spf` | 49 | 49 | 100% | 49/49 | proven |
| `img.alt` | 18 | 18 | 100% | 3/3 | too-few-cases |
| `mobile.viewport` | 2 | 2 | 100% | 2/2 | too-few-cases |
| `seo.structured_data` | 29 | 29 | 100% | 12/12 | proven |
| `seo.title_meta` | 158 | 158 | 100% | 138/138 | proven |
| `social.og_image` | 69 | 69 | 100% | 15/15 | proven |
