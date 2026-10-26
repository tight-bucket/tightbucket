// Shared brand helpers for Node-side code (site build, asset generation, packaging).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const BRAND_DIR = dirname(fileURLToPath(import.meta.url));
export const brand = JSON.parse(readFileSync(join(BRAND_DIR, "brand.json"), "utf8"));
export const wordmark = JSON.parse(readFileSync(join(BRAND_DIR, "wordmark.json"), "utf8"));
export const C = brand.colors;

export const band = (score) => brand.scoreBands.find((b) => score >= b.min) ?? brand.scoreBands.at(-1);

/** Bucket mark as an SVG <g>, drawn in a 64-unit box. */
export function markG(x, y, size, { ink = C.ink, body = C.brand, check = "#FFFFFF" } = {}) {
  const k = size / 64;
  return `<g transform="translate(${x} ${y}) scale(${k})"><path d="M17 23 C17 5 47 5 47 23" fill="none" stroke="${ink}" stroke-width="4.5" stroke-linecap="round"/><path d="M10.5 26 H53.5 L48.2 54.5 Q47.4 58.5 43.4 58.5 H20.6 Q16.6 58.5 15.8 54.5 Z" fill="${body}"/><rect x="7" y="20" width="50" height="8" rx="4" fill="${ink}"/><path d="M23.5 41.5 L29.8 47.8 L41.5 35" fill="none" stroke="${check}" stroke-width="5.2" stroke-linecap="round" stroke-linejoin="round"/></g>`;
}

/** Wordmark (font-independent paths) at a given cap size; returns {svg, width}. */
export function wordmarkG(x, baseline, size, { tight = C.ink, bucket = C.brand } = {}) {
  const k = size / wordmark.size;
  return { svg: `<g transform="translate(${x} ${baseline}) scale(${k})"><path d="${wordmark.tight}" fill="${tight}"/><path d="${wordmark.bucket}" fill="${bucket}"/></g>`, width: wordmark.width * k };
}

export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
