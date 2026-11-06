import type { FormFacts, LinkFacts, PageFacts } from "./types";

/** Pure-string HTML extraction (no DOM). Testable in Node; cheap enough for Workers' CPU budget
 *  on capped input. Swap for HTMLRewriter streaming if CPU time becomes an issue. */

const ATTR_RE = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

export function parseAttrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  const inner = tag.replace(/^<\/?[a-zA-Z0-9-]+/, "").replace(/\/?>$/, "");
  let m: RegExpExecArray | null;
  ATTR_RE.lastIndex = 0;
  while ((m = ATTR_RE.exec(inner))) out[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
  return out;
}

/** Named entities common in titles and descriptions. Undecoded, "&ndash;" counted as 7 characters and a 66-character
 *  title was reported as 71 ("cut off in results"): a false claim (2026-11-06 precision review). */
const NAMED: Record<string, string> = {
  ndash: "\u2013", mdash: "\u2014", hellip: "\u2026", rsquo: "\u2019", lsquo: "\u2018", rdquo: "\u201d", ldquo: "\u201c",
  bull: "\u2022", middot: "\u00b7", copy: "\u00a9", reg: "\u00ae", trade: "\u2122", euro: "\u20ac", pound: "\u00a3",
  times: "\u00d7", laquo: "\u00ab", raquo: "\u00bb", eacute: "\u00e9", egrave: "\u00e8", aacute: "\u00e1", agrave: "\u00e0",
  iacute: "\u00ed", oacute: "\u00f3", uacute: "\u00fa", ntilde: "\u00f1", ouml: "\u00f6", uuml: "\u00fc", auml: "\u00e4",
  szlig: "\u00df", ccedil: "\u00e7", deg: "\u00b0", frac12: "\u00bd", star: "\u2606", rarr: "\u2192", larr: "\u2190",
};

export function decodeEntities(s: string): string {
  // Code points outside Unicode (or surrogates) become U+FFFD instead of throwing a RangeError.
  const cp = (n: number) => (Number.isInteger(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : "\uFFFD");
  // &amp; is decoded LAST so "&amp;lt;" stays the literal text "&lt;" (no double-decoding).
  return s
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d{1,8});/g, (_, d) => cp(Number(d)))
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, h) => cp(parseInt(h, 16)))
    .replace(/&([a-z][a-z0-9]{1,7});/gi, (m, n) => NAMED[n] ?? NAMED[n.toLowerCase()] ?? m)
    .replace(/&amp;/g, "&");
}

export const stripTags = (s: string) => decodeEntities(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

function resolve(href: string, base: string): string {
  try { return new URL(href, base).toString(); } catch { return ""; }
}

/** rawLower (vendor/script literal search) covers this many characters by default. Every literal search costs about
 *  0.15 ms per needle at this size, so the Worker keeps it; the Actions harvest passes a larger rawBytes. */
export const RAW_WINDOW = 250_000;

export function extractFacts(html: string, meta: { url: string; finalUrl: string; status: number; headers: Record<string, string>; bytes: number; truncated: boolean; rawBytes?: number; textChars?: number }): PageFacts {
  const base = meta.finalUrl || meta.url;
  const title = stripTags(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");

  let metaDescription = "", metaDescriptions = 0, viewport = false, canonical = "", ogImage = false;
  for (const tag of html.match(/<meta\s[^>]*>/gi) ?? []) {
    const a = parseAttrs(tag);
    const name = (a.name || a.property || "").toLowerCase();
    // The first description wins (a second one is reported by seo.title_meta, not silently measured instead).
    if (name === "description") { if (!metaDescriptions) metaDescription = a.content || ""; metaDescriptions++; }
    if (name === "viewport") viewport = true;
    // og:image:url is identical to og:image in the Open Graph spec; secure_url is the https form.
    if ((name === "og:image" || name === "og:image:url" || name === "og:image:secure_url") && a.content) ogImage = true;
  }
  for (const tag of html.match(/<link\s[^>]*>/gi) ?? []) {
    const a = parseAttrs(tag);
    if ((a.rel || "").toLowerCase() === "canonical") canonical = a.href || "";
  }
  const lang = parseAttrs(html.match(/<html[^>]*>/i)?.[0] ?? "<html>").lang || "";

  const heads = (lvl: number) => [...html.matchAll(new RegExp(`<h${lvl}[^>]*>([\\s\\S]*?)<\\/h${lvl}>`, "gi"))].map((m) => stripTags(m[1])).filter(Boolean).slice(0, 20);

  const links: LinkFacts[] = [];
  const mailtos = new Set<string>();
  for (const m of html.matchAll(/<a\s([^>]*)>([\s\S]*?)<\/a>/gi)) {
    if (links.length >= 400) break;
    const a = parseAttrs(`<a ${m[1]}>`);
    const href = a.href || "";
    if (href.toLowerCase().startsWith("mailto:")) {
      const email = href.slice(7).split("?")[0].trim().toLowerCase();
      if (/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(email)) mailtos.add(email);
      continue;
    }
    const abs = resolve(href, base);
    if (!abs) continue;
    links.push({ href: abs, text: (stripTags(m[2]) || a["aria-label"] || a.title || "").slice(0, 120) });
  }
  // buttons count as CTA "links" for text matching
  for (const m of html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/gi)) {
    if (links.length >= 450) break;
    const t = stripTags(m[1]).slice(0, 120);
    if (t) links.push({ href: "", text: t });
  }

  const forms: FormFacts[] = [];
  for (const m of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    const fa = parseAttrs(`<form ${m[1]}>`);
    const fields = [...m[2].matchAll(/<(input|select|textarea)\b[^>]*>/gi)]
      .map((f) => {
        const a = parseAttrs(f[0]);
        return { tag: f[1].toLowerCase(), type: (a.type || (f[1].toLowerCase() === "input" ? "text" : f[1])).toLowerCase(), name: a.name || a.id || "", required: "required" in a || a["aria-required"] === "true" };
      })
      .filter((f) => !["hidden", "submit", "button", "image", "reset"].includes(f.type));
    forms.push({ action: fa.action || "", fields });
  }

  const scripts = [...html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]).slice(0, 150);

  const images = [...html.matchAll(/<img\s[^>]*>/gi)].slice(0, 200).map((m) => {
    const a = parseAttrs(m[0]);
    // Lazy images often carry only srcset/data-srcset: still images a visitor sees, so they count (2026-11-06).
    return { src: a.src || a["data-src"] || (a["data-srcset"] || a.srcset || "").trim().split(/\s+/)[0] || "", alt: "alt" in a ? a.alt : null, loading: a.loading || null };
  });

  const jsonLd: unknown[] = [];
  const jsonLdTypes = new Set<string>();
  const invalidJsonLdTypes = new Set<string>();
  for (const m of html.matchAll(/<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const parsed = JSON.parse(m[1].trim());
      jsonLd.push(parsed);
      collectTypes(parsed, jsonLdTypes);
    } catch {
      // Present but not valid JSON: record the @types it claims, so checks say "invalid", never "missing".
      for (const t of m[1].matchAll(/"@type"\s*:\s*"([A-Za-z]+)"/g)) invalidJsonLdTypes.add(t[1]);
      if (!invalidJsonLdTypes.size) invalidJsonLdTypes.add("Thing");
    }
  }
  // Microdata is structured data too (8 of 78 sampled stores used it and no JSON-LD).
  const microdataTypes = new Set<string>();
  for (const m of html.matchAll(/itemtype\s*=\s*["']https?:\/\/schema\.org\/([A-Za-z]+)/gi)) microdataTypes.add(m[1]);

  const visible = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  // 45 of 585 sampled store pages had more visible text than the Worker keeps; text checks treat that as truncated.
  const fullText = stripTags(visible);
  const textCap = meta.textChars ?? 30000;
  const text = fullText.slice(0, textCap);

  return {
    url: meta.url, finalUrl: meta.finalUrl, status: meta.status, ok: meta.status >= 200 && meta.status < 400,
    bytes: meta.bytes, truncated: meta.truncated, headers: meta.headers,
    title, metaDescription, metaDescriptions, viewport, canonical, lang, ogImage,
    h1: heads(1), h2: heads(2), links, forms, scripts, images,
    jsonLd, jsonLdTypes: [...jsonLdTypes], invalidJsonLdTypes: [...invalidJsonLdTypes], microdataTypes: [...microdataTypes], text, mailtos: [...mailtos].slice(0, 10),
    rawLower: html.slice(0, meta.rawBytes ?? RAW_WINDOW).toLowerCase(),
    seenAll: !meta.truncated && html.length <= (meta.rawBytes ?? RAW_WINDOW),
    textCapped: fullText.length > textCap,
  };
}

function collectTypes(node: unknown, out: Set<string>, depth = 0) {
  if (!node || depth > 6) return;
  if (Array.isArray(node)) { node.forEach((n) => collectTypes(n, out, depth + 1)); return; }
  if (typeof node === "object") {
    const o = node as Record<string, unknown>;
    const t = o["@type"];
    if (typeof t === "string") out.add(t);
    if (Array.isArray(t)) t.forEach((x) => typeof x === "string" && out.add(x));
    for (const v of Object.values(o)) if (typeof v === "object") collectTypes(v, out, depth + 1);
  }
}
