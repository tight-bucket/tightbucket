/** Published-address discovery for prospects. Only addresses a business PUBLISHES on its own site are used
 *  (CASL implied consent: conspicuously published, no "no unsolicited email" notice, message relevant to the
 *  role; GDPR legitimate interest with the source recorded). No guessing, no patterns, no scraping of people. */

const EMAIL = /[a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,24}/gi;

/** Cloudflare "email protection": hex string, first byte is the XOR key. */
export function decodeCfEmail(hex: string): string | null {
  if (!/^[0-9a-f]{4,}$/i.test(hex) || hex.length % 2) return null;
  const key = parseInt(hex.slice(0, 2), 16);
  let out = "";
  for (let i = 2; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
  return /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(out) ? out.toLowerCase() : null;
}

/** "name [at] domain [dot] com", "name(at)domain.com", "name at domain dot com" (only with brackets/parens for "at"). */
export function deobfuscate(text: string): string {
  return text
    .replace(/\s*[[({<]\s*at\s*[\])}>]\s*/gi, "@")
    .replace(/\s*[[({<]\s*dot\s*[\])}>]\s*/gi, ".")
    .replace(/(\w)\s+@\s+(\w)/g, "$1@$2");
}

/** All addresses on a page: mailto links (already parsed), visible text, de-obfuscated text, Cloudflare-protected
 *  addresses, and JSON-LD "email" properties. */
export function emailsInPage(p: { mailtos: string[]; text: string; rawLower: string; jsonLd: unknown[] }): string[] {
  const out = new Set<string>(p.mailtos.map((e) => e.toLowerCase()));
  for (const m of deobfuscate(p.text).matchAll(EMAIL)) out.add(m[0].toLowerCase());
  for (const m of p.rawLower.matchAll(/(?:data-cfemail="|\/cdn-cgi\/l\/email-protection#)([0-9a-f]{6,})/g)) { const e = decodeCfEmail(m[1]); if (e) out.add(e); }
  const walk = (n: unknown, d = 0) => {
    if (!n || d > 6) return;
    if (Array.isArray(n)) { n.forEach((x) => walk(x, d + 1)); return; }
    if (typeof n === "object") for (const [k, v] of Object.entries(n as Record<string, unknown>)) {
      if (k.toLowerCase() === "email" && typeof v === "string") out.add(v.replace(/^mailto:/i, "").trim().toLowerCase());
      else walk(v, d + 1);
    }
  };
  walk(p.jsonLd);
  return [...out].map((e) => e.replace(/[.,;:]+$/, "")).filter((e) => /^[^@\s]+@[^@\s]+\.[a-z]{2,24}$/.test(e));
}

/** The page asks not to be pitched: CASL removes implied consent; we respect it everywhere. */
export const NO_SOLICIT = /\b(no|not accepting|do not send|don'?t send|we do not accept|not for)\s+(unsolicited|solicitations?|sales (pitches|emails|inquiries)|marketing (emails|messages)|cold (emails|pitches))\b|\bunsolicited (emails?|offers|pitches|solicitations?) (will|are) (not|be ignored|deleted)\b|\bsolicitors?\s+(will|are)\s+(be )?(ignored|reported|not)/i;

const FREE = /^(gmail|googlemail|outlook|hotmail|live|yahoo|icloud|me|aol|proton|protonmail|zoho|gmx|yandex|mail|fastmail)\.[a-z.]{2,6}$/;
const REJECT_LOCAL = /^(no-?reply|do-?not-?reply|bounce|mailer-daemon|postmaster|abuse|spam|privacy|gdpr|dpo|legal|compliance|security|webmaster|hostmaster|admin|root|careers?|jobs?|hr|recruit(ing|ment)?|talent|press|media|pr|investors?|ir|billing|invoices?|accounts?(payable)?|ap|ar|finance|payroll|unsubscribe|example|test|user|name|email|your-?email|you|someone|firstname|first\.last)$/;
const ROLE_GOOD = /^(founders?|ceo|owner|hello|hi|hey|team|contact|partners?|growth|marketing|sales|business|biz|bd|enquiries|inquiries|info|office|studio|shop|store)$/;
const ROLE_WEAK = /^(support|help|helpdesk|care|customer(service|care|support)?|service|orders?|returns?|shipping|feedback|tickets?)$/;
const PLACEHOLDER_DOMAIN = /(^|\.)(example\.(com|org|net)|domain\.com|email\.com|yourdomain\.com|yoursite\.com|company\.com|sentry\.io|wixpress\.com|sentry-next\.wixpress\.com|godaddy\.com|squarespace\.com|shopify\.com)$/;

/** Quality for a first touch: 3 named person, 2 founder/hello-style, 1 generic, 0 support-ish, -1 never. */
export function rankEmail(email: string, siteDomain: string): number {
  const [local, host] = email.toLowerCase().split("@");
  if (!local || !host || PLACEHOLDER_DOMAIN.test(host) || /\.(png|jpe?g|gif|webp|svg|css|js)$/.test(host)) return -1;
  if (/^[0-9a-f]{16,}$/.test(local) || local.length > 40) return -1; // tracking ids, hashes
  const site = siteDomain.toLowerCase().replace(/^www\./, "");
  const onDomain = host === site || host.endsWith(`.${site}`) || site.endsWith(`.${host}`);
  if (!onDomain && !FREE.test(host)) return -1; // an agency's or vendor's address, not this business
  const bare = local.replace(/[+].*$/, "");
  if (REJECT_LOCAL.test(bare)) return -1;
  if (ROLE_WEAK.test(bare)) return 0;
  if (/^(founders?|ceo|owner|hello|hi|hey|team)$/.test(bare)) return 2;
  if (ROLE_GOOD.test(bare)) return 1;
  if (/^[a-z]{2,20}([._-][a-z]{1,20})?$/.test(bare)) return 3; // sam@, sam.lee@, s.lee@
  return 1;
}

export interface FoundEmail { email: string; quality: number; url: string }

/** Best published addresses across the pages of one audit (homepage + contact/about), best first. */
export function pickContacts(pages: { url: string; emails: string[]; noSolicit: boolean }[], siteDomain: string, max = 2): FoundEmail[] {
  if (pages.some((p) => p.noSolicit)) return []; // the business asked not to be pitched
  const best = new Map<string, FoundEmail>();
  for (const p of pages) for (const e of p.emails) {
    const q = rankEmail(e, siteDomain);
    if (q < 0) continue;
    if (!best.has(e) || best.get(e)!.quality < q) best.set(e, { email: e, quality: q, url: p.url });
  }
  return [...best.values()].sort((a, b) => b.quality - a.quality).slice(0, max);
}
