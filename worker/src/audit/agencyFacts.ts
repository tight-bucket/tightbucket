// What an agency's own homepage says it does, and where its logo is (build step 4). Read during the ordinary audit of
// the agency's site and stored in the audit facts, so the outreach that follows costs no extra fetches.
import type { PageFacts } from "./types";

/** Service groups (leads/plan.ts SERVICES ids) and the words an agency uses for them on its own homepage. */
export const OFFER_WORDS: [string, RegExp][] = [
  ["email", /\b(klaviyo|email marketing|email flows?|e-?mail automation|deliverability|newsletters?|retention marketing|lifecycle marketing)\b/i],
  ["seo", /\b(seo|search engine optimi[sz]ation|organic (traffic|search|growth)|google rankings?|search rankings?)\b/i],
  ["cro", /\b(cro|conversion rate|conversion optimi[sz]ation|ux design|user experience|shopify (design|development|developers?|plus|experts?|partners?|store design)|(build|design)(ing|s)? (custom |beautiful )?(shopify |online |e-?commerce )?stores|shopify stores|store design|web ?design|website design|e-?commerce design)\b/i],
];

export function offersOf(text: string): string[] {
  const t = (text || "").slice(0, 60_000);
  return OFFER_WORDS.filter(([, re]) => re.test(t)).map(([id]) => id);
}

/** The agency's logo: an image whose file name, alt text or path says "logo", else none. Absolute https URLs only,
 *  so the report page can show it without mixed content. */
export function logoOf(page: Pick<PageFacts, "images" | "finalUrl">): string | null {
  for (const img of page.images || []) {
    if (!/logo/i.test(`${img.src} ${img.alt ?? ""}`)) continue;
    try {
      const u = new URL(img.src, page.finalUrl);
      if (u.protocol !== "https:" || u.href.length > 400 || /\.(gif)$/i.test(u.pathname) || u.href.startsWith("data:")) continue;
      return u.href;
    } catch { /* not a URL */ }
  }
  return null;
}
