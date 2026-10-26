import type { AuditContext, PageFacts, SubpageKind } from "../types";

export function pages(ctx: AuditContext, kinds: SubpageKind[] = []): PageFacts[] {
  return [ctx.page, ...kinds.map((k) => ctx.sub[k]).filter((p): p is PageFacts => !!p)];
}
export const textOf = (ps: PageFacts[]) => ps.map((p) => p.text.toLowerCase()).join(" \n ");
export const rawOf = (ps: PageFacts[]) => ps.map((p) => p.rawLower).join("\n");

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

export const pageLabel = (p: PageFacts) => { try { return new URL(p.finalUrl).pathname || "/"; } catch { return p.finalUrl; } };
