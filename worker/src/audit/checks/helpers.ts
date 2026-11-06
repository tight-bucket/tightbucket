import type { AuditContext, PageFacts, SubpageKind } from "../types";

export function pages(ctx: AuditContext, kinds: SubpageKind[] = []): PageFacts[] {
  return [ctx.page, ...kinds.map((k) => ctx.sub[k]).filter((p): p is PageFacts => !!p)];
}
/** True only when a genuinely different subpage of this kind was fetched. Checks that describe a subpage must
 *  return null when this is false - "we could not open your product page" is not a finding about their site. */
export function hasSub(ctx: AuditContext, kind: SubpageKind): boolean {
  const p = ctx.sub[kind];
  if (!p) return false;
  try { return new URL(p.finalUrl).pathname.replace(/\/+$/, "") !== new URL(ctx.page.finalUrl).pathname.replace(/\/+$/, ""); }
  catch { return false; }
}
export const textOf = (ps: PageFacts[]) => ps.map((p) => p.text.toLowerCase()).join(" \n ");
export const rawOf = (ps: PageFacts[]) => ps.map((p) => p.rawLower).join("\n");
/** Raw-HTML absence is provable only when every byte of every page was searched (see PageFacts.seenAll). */
export const allSeen = (ps: PageFacts[]) => ps.every((p) => p.seenAll);
/** Visible-text absence is provable only when no page was cut off before extraction. */
export const anyTruncated = (ps: PageFacts[]) => ps.some((p) => p.truncated || p.textCapped);

export function findMatch(text: string, re: RegExp): string | null {
  const m = text.match(re);
  if (!m || m.index === undefined) return null;
  const start = Math.max(0, m.index - 40);
  return "…" + text.slice(start, m.index + m[0].length + 40).replace(/\s+/g, " ").trim() + "…";
}

export function findLink(ps: PageFacts[], re: RegExp) {
  for (const p of ps) for (const l of p.links) if (re.test(l.text)) return l;
  return null;
}

/** Visible (non-hidden) fields of the largest form on a page. */
export function mainForm(p: PageFacts | undefined) {
  if (!p || !p.forms.length) return null;
  return [...p.forms].sort((a, b) => b.fields.length - a.fields.length)[0];
}

export function vendorHit(raw: string, vendors: Record<string, string>): string[] {
  return Object.entries(vendors).filter(([needle]) => raw.includes(needle)).map(([, name]) => name).filter((v, i, a) => a.indexOf(v) === i);
}

const EN_STOP = new Set(["the", "and", "you", "your", "to", "of", "for", "with", "our", "is", "are", "on", "in", "we", "this", "it", "all", "free"]);
/** English page? The lang attribute must not say otherwise AND common English words must make up a real share of
 *  the text (stores often keep lang="en" from the theme while writing in another language). */
export function isEnglish(p: PageFacts): boolean {
  const lang = (p.lang || "").toLowerCase();
  if (lang && !lang.startsWith("en")) return false;
  const words = p.text.toLowerCase().match(/[a-z\u00c0-\u024f\u0370-\uffff]+/g) ?? [];
  if (words.length < 40) return !!lang; // too little text to judge: trust an explicit lang="en" only
  const sample = words.slice(0, 3000);
  return sample.filter((w) => EN_STOP.has(w)).length / sample.length >= 0.05;
}

export const pageLabel = (p: PageFacts) => { try { return new URL(p.finalUrl).pathname || "/"; } catch { return p.finalUrl; } };
