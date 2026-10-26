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

export function decodeEntities(s: string): string {
  // Code points outside Unicode (or surrogates) become U+FFFD instead of throwing a RangeError.
  const cp = (n: number) => (Number.isInteger(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : "\uFFFD");
  // &amp; is decoded LAST so "&amp;lt;" stays the literal text "&lt;" (no double-decoding).
  return s
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d{1,8});/g, (_, d) => cp(Number(d)))
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, h) => cp(parseInt(h, 16)))
    .replace(/&amp;/g, "&");
}

export const stripTags = (s: string) => decodeEntities(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

function resolve(href: string, base: string): string {
  try { return new URL(href, base).toString(); } catch { return ""; }
}

export function extractFacts(html: string, meta: { url: string; finalUrl: string; status: number; headers: Record<string, string>; bytes: number; truncated: boolean }): PageFacts {
  const base = meta.finalUrl || meta.url;
  const title = stripTags(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");

  let metaDescription = "", viewport = false, canonical = "", ogImage = false;
  for (const tag of html.match(/<meta\s[^>]*>/gi) ?? []) {
    const a = parseAttrs(tag);
    const name = (a.name || a.property || "").toLowerCase();
    if (name === "description") metaDescription = a.content || "";
    if (name === "viewport") viewport = true;
    if (name === "og:image" && a.content) ogImage = true;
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
    return { src: a.src || a["data-src"] || "", alt: "alt" in a ? a.alt : null, loading: a.loading || null };
  });

  const jsonLd: unknown[] = [];
  const jsonLdTypes = new Set<string>();
  for (const m of html.matchAll(/<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const parsed = JSON.parse(m[1].trim());
      jsonLd.push(parsed);
      collectTypes(parsed, jsonLdTypes);
    } catch { /* ignore malformed */ }
  }

  const visible = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  const text = stripTags(visible).slice(0, 30000);

  return {
    url: meta.url, finalUrl: meta.finalUrl, status: meta.status, ok: meta.status >= 200 && meta.status < 400,
    bytes: meta.bytes, truncated: meta.truncated, headers: meta.headers,
    title, metaDescription, viewport, canonical, lang, ogImage,
    h1: heads(1), h2: heads(2), links, forms, scripts, images,
    jsonLd, jsonLdTypes: [...jsonLdTypes], text, mailtos: [...mailtos].slice(0, 10),
    rawLower: html.slice(0, 250000).toLowerCase(),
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
