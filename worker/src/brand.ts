// Brand constants for the Worker. Source of truth: /brand/brand.json (shared with site build + integrations).
import data from "../../brand/brand.json";
import type { Module } from "./env";

export const BRAND = data;
export type Band = { min: number; label: string; color: string };

export function band(score: number): Band {
  return (BRAND.scoreBands as Band[]).find((b) => score >= b.min) ?? (BRAND.scoreBands as Band[])[BRAND.scoreBands.length - 1];
}
export const bandClass = (score: number) => `band-${band(score).label.split(" ")[0].toLowerCase()}`;
export const scoreColor = (score: number) => band(score).color;
export const auditName = (m: Module) => BRAND.modules[m].audit;

type MarkColors = { ink: string; body: string; body2: string; check: string };
let markSeq = 0;
/** Bucket mark inner SVG (64-unit box) from the single template in brand/brand.json. Unique gradient id per call. */
export function markInner(palette: keyof typeof BRAND.mark.palettes | MarkColors = "light", detail = true): string {
  const c: MarkColors = typeof palette === "string" ? BRAND.mark.palettes[palette] : palette;
  const gid = `tbm${++markSeq}`;
  return BRAND.mark.template.replace("{detail}", detail ? BRAND.mark.detail : "").replaceAll("{gid}", gid)
    .replaceAll("{ink}", c.ink).replaceAll("{body}", c.body).replaceAll("{body2}", c.body2).replaceAll("{check}", c.check);
}
export function markSvg(size = 28, palette: keyof typeof BRAND.mark.palettes = "light") {
  return `<svg width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true">${markInner(palette, size >= 48)}</svg>`;
}
