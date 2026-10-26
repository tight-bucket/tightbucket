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

/** Bucket mark (same geometry as brand/mark.svg; a test keeps them in sync). */
export const MARK_PATHS = {
  handle: "M17 23 C17 5 47 5 47 23",
  body: "M10.5 26 H53.5 L48.2 54.5 Q47.4 58.5 43.4 58.5 H20.6 Q16.6 58.5 15.8 54.5 Z",
  check: "M23.5 41.5 L29.8 47.8 L41.5 35",
};
export function markSvg(size = 28, o: { ink?: string; body?: string; check?: string } = {}) {
  const ink = o.ink ?? BRAND.colors.ink, body = o.body ?? BRAND.colors.brand, check = o.check ?? "#FFFFFF";
  return `<svg width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true"><path d="${MARK_PATHS.handle}" fill="none" stroke="${ink}" stroke-width="4.5" stroke-linecap="round"/><path d="${MARK_PATHS.body}" fill="${body}"/><rect x="7" y="20" width="50" height="8" rx="4" fill="${ink}"/><path d="${MARK_PATHS.check}" fill="none" stroke="${check}" stroke-width="5.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}
