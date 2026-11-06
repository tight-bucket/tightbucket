/**
 * Store harvest, pure parts (no I/O). The Actions job in scripts/harvest/run.ts does the fetching; everything that
 * decides what goes into the `stores` table lives here so it is unit-tested and reusable by Leads.
 *
 * Sources: the Tranco top-1M and Chrome UX Report (CrUX) top-1M lists. Shopify storefronts are found by DNS
 * (Shopify's published storefront range 23.227.38.0/24). Each day takes 1/SLICES of the hosts, so a full pass
 * needs no saved state and new entries are reached within SLICES days.
 */
import type { AuditContext, AuditResult, Finding } from "../audit/types";
import type { FoundEmail } from "../audit/contacts";

export const SLICES = 28;

/** FNV-1a 32-bit: a stable bucket for a host, the same on every runner and every day. */
export function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}
export const sliceOf = (host: string, slices = SLICES) => fnv1a(host) % slices;
/** Today's slice: days since the Unix epoch, mod SLICES. */
export const sliceForDate = (d: Date, slices = SLICES) => Math.floor(d.getTime() / 86_400_000) % slices;

export interface ListHost { host: string; rank: number; source: "tranco" | "crux" | "both" }

const HOST_RE = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
export function normHost(h: string): string | null {
  let s = h.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/:].*$/, "").replace(/\.$/, "");
  if (s.startsWith("www.")) s = s.slice(4);
  return HOST_RE.test(s) ? s : null;
}

/** Tranco "rank,domain" lines and CrUX "origin,rank-bucket" lines -> one entry per host, best rank kept. */
export function mergeLists(tranco: Iterable<string>, crux: Iterable<string>): Map<string, ListHost> {
  const out = new Map<string, ListHost>();
  for (const line of tranco) {
    const i = line.indexOf(",");
    if (i < 1) continue;
    const rank = Number(line.slice(0, i)), host = normHost(line.slice(i + 1));
    if (!host || !Number.isFinite(rank)) continue;
    const cur = out.get(host);
    if (!cur || rank < cur.rank) out.set(host, { host, rank, source: "tranco" });
  }
  for (const line of crux) {
    const i = line.lastIndexOf(",");
    if (i < 1) continue;
    const rank = Number(line.slice(i + 1)), host = normHost(line.slice(0, i));
    if (!host || !Number.isFinite(rank)) continue; // header row has rank "rank"
    const cur = out.get(host);
    if (!cur) out.set(host, { host, rank, source: "crux" });
    else out.set(host, { host, rank: Math.min(cur.rank, rank), source: cur.source === "crux" ? "crux" : "both" });
  }
  return out;
}

export const isShopifyIp = (ip: string) => ip.startsWith("23.227.38.");

// ---- niche: a coarse label from the store's own words (title, description, H1s); "other" when unsure ----
const NICHES: [string, RegExp][] = [
  ["jewellery & watches", /\b(jewel(le)?ry|rings|necklaces?|bracelets?|earrings?|diamonds?|charms|watches|wristwatch(es)?|eyewear|sunglasses)\b/g],
  ["beauty", /\b(skin ?care|cosmetics?|make-?up|beauty|serums?|lashes|nail polish|hair ?care|fragrances?|perfumes?|lipsticks?)\b/g],
  ["health", /\b(supplements?|vitamins?|wellness|protein|nutrition|cbd|collagen|probiotics?)\b/g],
  ["shoes", /\b(shoes|sneakers?|boots|footwear|sandals|trainers)\b/g],
  ["apparel", /\b(clothing|apparel|fashion|dresses|t-?shirts?|tees|hoodies?|streetwear|swimwear|lingerie|menswear|womenswear|activewear|leggings|jeans|outfits?|pajamas|pyjamas|sleepwear|loungewear|knitwear)\b/g],
  ["home", /\b(home ?decor|furniture|bedding|candles?|rugs|kitchen(ware)?|cookware|homewares?|lighting|linens?|towels|mattress(es)?|interiors?|bathrooms?|tiles)\b/g],
  ["food & drink", /\b(coffee|teas|snacks?|chocolates?|wines?|spirits|beers?|bakery|sauces?|spices?|gourmet|candy|cookies|honey)\b/g],
  ["pets", /\b(pets?|dog|dogs|cat food|puppy|puppies|kittens?|aquarium)\b/g],
  ["sports & outdoor", /\b(fitness|gym|outdoors?|bikes?|cycling|golf|fishing|camping|hiking|skiing|surfing|yoga|running|tactical|hunting)\b/g],
  ["electronics", /\b(electronics?|audio|headphones|speakers?|phone cases?|gadgets?|chargers?|cameras?|gaming|keyboards?|drones?)\b/g],
  ["kids & baby", /\b(baby|babies|kids|toddlers?|toys?|nursery)\b/g],
  ["art & stationery", /\b(art prints?|posters?|stationery|crafts?|books?|paintings?|planners?|stickers?|yarn|fabrics?)\b/g],
  ["garden & plants", /\b(plants|succulents?|cactus|seeds|gardening|garden|planters?|nursery plants)\b/g],
  ["tools & hardware", /\b(tools|hardware|machinists?|irrigation|fasteners|welding|power tools)\b/g],
  ["auto & moto", /\b(car parts|auto ?parts|automotive|motorcycles?|motorbikes?|car care|car mats|tyres|tires|detailing)\b/g],
];
/** The labels a store can get, for the Leads niche picker (plus "other"). */
export const NICHE_NAMES: string[] = NICHES.map(([n]) => n);
const ADULT = /\b(sex toys?|dildos?|vibrators?|adult toys?|bdsm|butt plugs?|erotic)\b/;
const ADULT_G = new RegExp(ADULT.source, "g");
/** The store's main category from its own words. `head` = title, meta description, H1s (weighted 3x); `body` = the
 *  start of the visible text. A label needs 3+ points and a clear lead over the runner-up, otherwise "other": a
 *  wrong niche sends an agency irrelevant leads, which is worse than no niche. */
export function nicheOf(head: string, body = ""): string {
  const h = head.toLowerCase(), b = body.toLowerCase();
  if (ADULT.test(h) || (b.match(ADULT_G)?.length ?? 0) >= 2) return "adult"; // never "kids & baby" because of the word "toys"
  const scored = NICHES.map(([name, re]) => [name, 3 * (h.match(re)?.length ?? 0) + (b.match(re)?.length ?? 0)] as const)
    .sort((x, y) => y[1] - x[1]);
  const [best, second] = scored;
  return best[1] >= 3 && best[1] >= 2 * second[1] ? best[0] : "other";
}

// ---- builder credit: "Website by <a href=agency>" on the homepage; chat widgets and apps are not builders ----
const CREDIT_RE = /(?:site|website|store|theme|web\s*design|designed|developed|built|made|crafted|created)\s*(?:by|with)\s*(?::\s*)?(?:<[^>]+>\s*){0,4}<a[^>]+href=["'](https?:\/\/[^"']+)["']/g;
const NOT_BUILDERS = /(^|\.)(shopify|myshopify|facebook|instagram|twitter|x|youtube|tiktok|pinterest|linkedin|apple|google|wix|squarespace|wordpress|klaviyo|tidio|gorgias|zendesk|intercom|hubspot|judge|judgeme|yotpo|okendo|stamped|loox|tawk|crisp|livechatinc|freshchat|trustpilot|privy|omnisend|mailchimp|recharge|boldcommerce|pagefly|gempages|shogun|zipify|elfsight|powr|weglot|langify|appstle|rebuy|vitals|outofthesandbox|pixelunion|archetypethemes|maestrooo|cleancanvas|troopthemes|weareunderground|fuelthemes|kondasoft|safe\.?as\.?milk|halothemes|themeforest|envato)\.[a-z.]+$/;
/** Theme and page-builder vendors credit themselves in the footer; they are not agencies. */
export const THEME_VENDOR = /theme|(^|\.)(github|generatepress|colorlib|elementor|wpastra|oceanwp|kadencewp|wpengine|wordpress|divi|elegantthemes|bootstrapmade|templatemonster|htmlcodex|w3layouts)\./;
export function builderCredit(rawLower: string, domain: string): string | null {
  const own = domain.toLowerCase().replace(/^www\./, "");
  const brand = own.split(".")[0];
  for (const m of rawLower.matchAll(CREDIT_RE)) {
    let host: string;
    try { host = new URL(m[1]).hostname.replace(/^www\./, ""); } catch { continue; }
    if (!host || host === own || host.endsWith(`.${own}`) || host.split(".")[0] === brand) continue;
    if (NOT_BUILDERS.test(host) || THEME_VENDOR.test(host)) continue;
    return host;
  }
  return null;
}

// ---- contacts: generic business inboxes only (no personal names, no person-identifying roles) ----
const GENERIC = /^(hello|hi|hey|team|contact|contactus|enquiries|inquiries|enquiry|inquiry|info|office|studio|shop|store|sales|business|partners?|marketing|wholesale|support|help|care|customercare|customerservice|service|orders?)$/;
export function genericInbox(found: FoundEmail[], domain: string): FoundEmail | null {
  const own = domain.toLowerCase().replace(/^www\./, "");
  for (const f of found) {
    const [local, host = ""] = f.email.toLowerCase().split("@");
    const h = host.replace(/^www\./, "");
    const onDomain = h === own || own.endsWith(`.${h}`) || h.endsWith(`.${own}`);
    if (onDomain && GENERIC.test(local.replace(/[._-]/g, ""))) return f;
  }
  return null;
}

// ---- the row ----
export interface ShopMeta { name?: string; country?: string; currency?: string; published_products_count?: number }
export interface StoreRow {
  status: "ok" | "closed";
  /** The store's own title and description, for keyword search in Leads (the niche is only a coarse hint). */
  about: string | null;
  name: string | null; country: string | null; currency: string | null; products: number | null; niche: string;
  score: number | null; checksVersion: string; fails: string;
  /** Failing checks that are not low severity: what a lead can be made of (migration 0014). */
  hardFails: string; readFull: number; findings: Finding[];
  contactEmail: string | null; contactUrl: string | null; credit: string | null;
}

export function storeRow(ctx: AuditContext, r: AuditResult, meta: ShopMeta | null, contacts: FoundEmail[]): StoreRow {
  const closed = /\/password\b/.test(ctx.page.finalUrl);
  const failing = closed ? [] : r.findings.filter((f) => !f.pass);
  const fails = failing.map((f) => f.checkId);
  const hard = failing.filter((f) => f.severity !== "low").map((f) => f.checkId);
  const inbox = genericInbox(contacts, ctx.domain);
  const str = (v: unknown, n: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : null);
  return {
    status: closed ? "closed" : "ok",
    about: str([ctx.page.title, ctx.page.metaDescription].filter(Boolean).join(" | "), 300),
    name: str(meta?.name, 120) ?? str(ctx.page.title, 120),
    country: str(meta?.country, 2)?.toUpperCase() ?? null,
    currency: str(meta?.currency, 3)?.toUpperCase() ?? null,
    products: Number.isFinite(meta?.published_products_count) ? Number(meta!.published_products_count) : null,
    niche: nicheOf([ctx.page.title, ctx.page.metaDescription, ctx.page.h1.join(" ")].join(" "), ctx.page.text.slice(0, 4000)),
    score: closed ? null : r.score,
    checksVersion: r.checksVersion,
    fails: fails.length ? `,${fails.join(",")},` : "",
    hardFails: hard.length ? `,${hard.join(",")},` : "",
    readFull: r.facts.readInFull ? 1 : 0,
    findings: closed ? [] : r.findings,
    contactEmail: inbox?.email ?? null,
    contactUrl: inbox?.url ?? null,
    credit: closed ? null : builderCredit(ctx.page.rawLower, ctx.domain),
  };
}
