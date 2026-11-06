import type { Finding } from "./audit/types";
import precision from "./audit/precision.json";

/** Checks whose failures were confirmed at >= 95% on a measured sample (scripts/precision). Only these may open a
 *  cold email: an unmeasured claim is a guess, and a wrong one said to a stranger costs the sale and the sender. */
export const PROVEN = new Set<string>((precision as { proven: string[] }).proven);

/** How a failed check is said in a first touch (2026-11-06). Check titles name the GOOD state ("Shipping cost/time
 *  visible"), so "I found {title}" read as nonsense. Each entry names the problem as a person would, plus whether the
 *  measured metric adds anything after it, plus a cost line that is true for this kind of leak (a missing DMARC record
 *  does not turn away visitors; it keeps email out of inboxes). Unknown checks fall back to the title. */
/** short is a topic, not a defect: it fills "{short} on {domain}" subjects and "if {short} ever becomes a priority". */
interface Phrase { leak: (f: Finding) => string; short: string; showMetric?: boolean; cost?: string }

const EMAIL_COST = "customers your emails never reach";
const SEARCH_COST = "people searching for exactly what you offer";

export const PHRASES: Record<string, Phrase> = {
  "speed.mobile_score": { leak: () => "a slow mobile site", short: "mobile speed", showMetric: true },
  "speed.lcp": { leak: () => "a slow-loading main image on mobile", short: "mobile load time", showMetric: true },
  "speed.page_weight": { leak: () => "a heavy homepage", short: "page weight", showMetric: true },
  "seo.title_meta": { leak: (f) => f.metric, short: "search snippets", cost: SEARCH_COST },
  "mobile.viewport": { leak: () => "no mobile viewport tag, so phones show the desktop layout", short: "the mobile layout" },
  "trust.https": { leak: () => "pages that load without HTTPS", short: "HTTPS" },
  "seo.structured_data": { leak: (f) => /not valid/.test(f.metric) ? "homepage structured data that isn't valid JSON" : "no structured data on the homepage", short: "structured data", cost: SEARCH_COST },
  "img.alt": { leak: () => "images without alt text", short: "image alt text", showMetric: true, cost: SEARCH_COST },
  "social.og_image": { leak: () => "no preview image when the site is shared", short: "share previews", cost: "clicks from every link people share" },
  "email.dmarc": {
    leak: (f) => /DMARC records/i.test(f.metric) ? "more than one DMARC record on the domain, so mail servers ignore them all"
      : /no DMARC record/i.test(f.metric) ? "no DMARC record on the domain"
      : /valid p=/i.test(f.metric) ? "a DMARC record without a valid policy" : "a DMARC policy that only monitors",
    short: "DMARC", cost: EMAIL_COST,
  },
  "email.spf": { leak: (f) => /missing/.test(f.metric) ? "no SPF record on the domain" : /SPF records/.test(f.metric) ? "more than one SPF record on the domain, which makes SPF fail" : "an SPF record over the 10-lookup limit", short: "SPF", showMetric: false, cost: EMAIL_COST },
  "ecom.shipping_clarity": { leak: () => "no clear shipping cost or delivery time on the product page", short: "shipping info" },
  "ecom.returns": { leak: () => "no returns window stated near the product", short: "the returns window" },
  "ecom.reviews": { leak: () => "no reviews or star ratings on the product page", short: "product reviews" },
  "ecom.payment_trust": { leak: () => "no express payment options (Shop Pay, Apple Pay, PayPal) on the product page", short: "express checkout" },
  "ecom.product_schema": { leak: (f) => /not valid/.test(f.metric) ? "Product structured data that isn't valid JSON" : "no Product structured data on the product page", short: "product schema", cost: SEARCH_COST },
  "ecom.atc_cta": { leak: () => "no add-to-cart button on the product page", short: "the add-to-cart button" },
  "saas.pricing_public": { leak: () => "no public pricing page", short: "public pricing" },
  "saas.plan_count": { leak: () => "a lot of plans to choose between", short: "plan choice", showMetric: true },
  "saas.annual_option": { leak: () => "no annual billing option", short: "annual billing" },
  "saas.signup_friction": { leak: () => "a long signup form", short: "the signup form", showMetric: true },
  "saas.sso": { leak: () => "no one-click Google or Microsoft signup", short: "one-click signup" },
  "saas.low_risk_start": { leak: () => "no free plan or card-free trial", short: "a risk-free start" },
  "saas.primary_cta": { leak: () => "no clear signup button above the fold", short: "the main call to action" },
  "saas.docs": { leak: () => "no docs or help centre linked", short: "docs" },
  "sales.demo_path": { leak: () => "no obvious 'Book a demo' path", short: "the demo path" },
  "sales.demo_form_length": { leak: () => "a long demo request form", short: "the demo form", showMetric: true },
  "sales.instant_booking": { leak: () => "no instant meeting booking after the demo form", short: "instant booking" },
  "sales.live_chat": { leak: () => "no live chat on the demo or contact page", short: "live chat" },
  "sales.response_promise": { leak: () => "no reply-time promise near the form", short: "reply times" },
  "sales.proof_near_cta": { leak: () => "no customer proof on the demo page", short: "proof on the demo page" },
  "agency.niche": { leak: () => "no clear niche or ideal client on the homepage", short: "niche positioning" },
  "agency.case_studies": { leak: () => "no case studies linked", short: "case studies" },
  "agency.proof_numbers": { leak: () => "no quantified client results", short: "client results" },
  "agency.testimonials": { leak: () => "no testimonials or third-party reviews", short: "testimonials" },
  "agency.cta": { leak: () => "no low-friction next step for prospects", short: "the next step" },
  "agency.contact_visible": { leak: () => "no direct contact details", short: "contact details" },
};

/** The leak a first touch may lead with: the worst failing finding that is not low severity. A low-severity finding
 *  (p=none, alt text, plan count) is true but not worth a stranger's attention; with nothing else, don't contact. */
export function leadFinding(findings: Finding[], proven: Set<string> = PROVEN): Finding | null {
  return findings.find((f) => !f.pass && f.severity !== "low" && proven.has(f.checkId)) ?? null;
}

export function phraseFor(f: Finding, moduleCost: string) {
  const p = PHRASES[f.checkId];
  const leak = p ? p.leak(f) : f.title.toLowerCase();
  const showMetric = p ? p.showMetric ?? false : true;
  return {
    leak,
    leakShort: p ? p.short : f.title.toLowerCase(),
    metricText: showMetric && f.metric ? ` (${f.metric})` : "",
    cost: p?.cost ?? moduleCost,
  };
}
