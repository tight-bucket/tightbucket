import type { Module } from "../env";
import type { PageFacts, SubpageKind } from "./types";

const PATTERNS: Record<SubpageKind, { text: RegExp; href: RegExp }> = {
  pricing: { text: /\b(pricing|plans)\b/i, href: /\/(pricing|plans)\b/i },
  signup: { text: /\b(sign ?up|get started|start (for )?free|try (it )?(for )?free|create (an )?account|register)\b/i, href: /\/(sign-?up|register|get-?started|join|start)\b/i },
  demo: { text: /\b(book|request|get|schedule)( a)? demo\b|\btalk to sales\b|\bcontact sales\b/i, href: /\/(demo|book-a-demo|request-demo|contact-sales)\b/i },
  contact: { text: /\bcontact\b/i, href: /\/contact/i },
  cases: { text: /\b(case stud(y|ies)|our work|portfolio|results|success stories)\b/i, href: /\/(case-stud|work|portfolio|results|customers)/i },
  // A bare /products (the catalogue index) is not a product page: requiring a real handle stopped us fetching
  // the index, following its redirect to the homepage, and then blaming the site for what the homepage lacked.
  // href ONLY for product. Matching link text pulled in nav links that say "Shop" but point at
  // /collections/... - a catalogue page, not a product page. We then ran the product checks against a
  // collection and reported its lacks as defects. No text match is far better than a wrong page.
  product: { text: /$^/, href: /\/products?\/[a-z0-9][a-z0-9._-]{2,}/i },
};

const WANT: Record<Module, SubpageKind[]> = {
  ecom: ["product"],
  saas: ["pricing", "signup"],
  sales: ["demo", "contact"],
  agency: ["cases", "contact"],
};

export function sameSite(href: string, domain: string): boolean {
  try {
    const h = new URL(href).hostname.toLowerCase().replace(/^www\./, "");
    return h === domain || h.endsWith(`.${domain}`);
  } catch { return false; }
}

/** Pick up to `max` subpages worth fetching for this module. */
export function discoverSubpages(page: PageFacts, domain: string, module: Module, max = 2): Partial<Record<SubpageKind, string>> {
  const out: Partial<Record<SubpageKind, string>> = {};
  for (const kind of WANT[module]) {
    if (Object.keys(out).length >= max) break;
    const p = PATTERNS[kind];
    const hit = page.links.find((l) => l.href && sameSite(l.href, domain) && (p.href.test(new URL(l.href).pathname) || p.text.test(l.text)) && l.href !== page.finalUrl);
    if (hit) out[kind] = hit.href.split("#")[0];
  }
  // sales: demo OR contact, not both
  if (module === "sales" && out.demo && out.contact) delete out.contact;
  return out;
}
