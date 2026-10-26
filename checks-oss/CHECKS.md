# 38 checks · version 2026.10.1

_Generated from `worker/src/audit/checks/` — do not edit by hand._

**Scoring:** score = round(100 × Σ weight of passed checks ÷ Σ weight of evaluated checks). Checks that cannot be evaluated (e.g. PageSpeed unavailable) are excluded rather than failed.

## E-commerce store (`ecom`): 17 checks, 98 points

| Check | ID | Weight | Share | Severity |
|---|---|---:|---:|---|
| Mobile speed score | `speed.mobile_score` | 14 | 14% | high |
| DMARC policy | `email.dmarc` | 10 | 10% | high |
| Shipping cost/time visible | `ecom.shipping_clarity` | 8 | 8% | high |
| Product reviews / social proof | `ecom.reviews` | 8 | 8% | high |
| Largest Contentful Paint (mobile) | `speed.lcp` | 8 | 8% | med |
| Returns / guarantee visible | `ecom.returns` | 6 | 6% | med |
| SPF record | `email.spf` | 6 | 6% | med |
| Express / trusted payments shown | `ecom.payment_trust` | 5 | 5% | med |
| Clear Add-to-Cart on product page | `ecom.atc_cta` | 5 | 5% | high |
| Title & meta description | `seo.title_meta` | 5 | 5% | low |
| Product structured data | `ecom.product_schema` | 4 | 4% | low |
| Page weight | `speed.page_weight` | 4 | 4% | low |
| Mobile viewport tag | `mobile.viewport` | 4 | 4% | med |
| HTTPS everywhere | `trust.https` | 4 | 4% | high |
| Structured data (JSON-LD) | `seo.structured_data` | 3 | 3% | low |
| Image alt text | `img.alt` | 2 | 2% | low |
| Social share preview | `social.og_image` | 2 | 2% | low |

## SaaS signup & pricing (`saas`): 19 checks, 102 points

| Check | ID | Weight | Share | Severity |
|---|---|---:|---:|---|
| Mobile speed score | `speed.mobile_score` | 14 | 14% | high |
| DMARC policy | `email.dmarc` | 10 | 10% | high |
| Public pricing page | `saas.pricing_public` | 8 | 8% | high |
| Signup form length | `saas.signup_friction` | 8 | 8% | high |
| Largest Contentful Paint (mobile) | `speed.lcp` | 8 | 8% | med |
| SPF record | `email.spf` | 6 | 6% | med |
| Low-risk start (free plan/trial, no card) | `saas.low_risk_start` | 6 | 6% | med |
| One-click signup (Google/Microsoft SSO) | `saas.sso` | 5 | 5% | med |
| Primary CTA above the fold | `saas.primary_cta` | 5 | 5% | med |
| Title & meta description | `seo.title_meta` | 5 | 5% | low |
| Page weight | `speed.page_weight` | 4 | 4% | low |
| Mobile viewport tag | `mobile.viewport` | 4 | 4% | med |
| HTTPS everywhere | `trust.https` | 4 | 4% | high |
| Plan count (choice overload) | `saas.plan_count` | 3 | 3% | low |
| Annual billing option | `saas.annual_option` | 3 | 3% | low |
| Structured data (JSON-LD) | `seo.structured_data` | 3 | 3% | low |
| Docs / help centre linked | `saas.docs` | 2 | 2% | low |
| Image alt text | `img.alt` | 2 | 2% | low |
| Social share preview | `social.og_image` | 2 | 2% | low |

## Sales pipeline (`sales`): 18 checks, 103 points

| Check | ID | Weight | Share | Severity |
|---|---|---:|---:|---|
| Mobile speed score | `speed.mobile_score` | 14 | 14% | high |
| DMARC policy | `email.dmarc` | 10 | 10% | high |
| Demo form length | `sales.demo_form_length` | 10 | 10% | high |
| Obvious 'Book a demo' path | `sales.demo_path` | 8 | 8% | high |
| Instant meeting booking after form | `sales.instant_booking` | 8 | 8% | high |
| Largest Contentful Paint (mobile) | `speed.lcp` | 8 | 8% | med |
| SPF record | `email.spf` | 6 | 6% | med |
| Title & meta description | `seo.title_meta` | 5 | 5% | low |
| DKIM signing (common selectors) | `email.dkim` | 4 | 4% | med |
| Live chat / conversational capture | `sales.live_chat` | 4 | 4% | low |
| Customer proof on demo page | `sales.proof_near_cta` | 4 | 4% | med |
| Page weight | `speed.page_weight` | 4 | 4% | low |
| Mobile viewport tag | `mobile.viewport` | 4 | 4% | med |
| HTTPS everywhere | `trust.https` | 4 | 4% | high |
| Response-time promise | `sales.response_promise` | 3 | 3% | low |
| Structured data (JSON-LD) | `seo.structured_data` | 3 | 3% | low |
| Image alt text | `img.alt` | 2 | 2% | low |
| Social share preview | `social.og_image` | 2 | 2% | low |

## Agency proof (`agency`): 18 checks, 102 points

| Check | ID | Weight | Share | Severity |
|---|---|---:|---:|---|
| Mobile speed score | `speed.mobile_score` | 14 | 14% | high |
| DMARC policy | `email.dmarc` | 10 | 10% | high |
| Case studies linked | `agency.case_studies` | 8 | 8% | high |
| Quantified results | `agency.proof_numbers` | 8 | 8% | high |
| Largest Contentful Paint (mobile) | `speed.lcp` | 8 | 8% | med |
| Clear niche / ideal client | `agency.niche` | 7 | 7% | med |
| Low-friction next step | `agency.cta` | 6 | 6% | med |
| SPF record | `email.spf` | 6 | 6% | med |
| Testimonials / third-party reviews | `agency.testimonials` | 5 | 5% | med |
| Title & meta description | `seo.title_meta` | 5 | 5% | low |
| DKIM signing (common selectors) | `email.dkim` | 4 | 4% | med |
| Page weight | `speed.page_weight` | 4 | 4% | low |
| Mobile viewport tag | `mobile.viewport` | 4 | 4% | med |
| HTTPS everywhere | `trust.https` | 4 | 4% | high |
| Structured data (JSON-LD) | `seo.structured_data` | 3 | 3% | low |
| Direct contact details | `agency.contact_visible` | 2 | 2% | low |
| Image alt text | `img.alt` | 2 | 2% | low |
| Social share preview | `social.og_image` | 2 | 2% | low |

