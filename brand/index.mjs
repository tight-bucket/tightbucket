// Shared brand helpers for Node-side code (site build, asset generation, packaging).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const BRAND_DIR = dirname(fileURLToPath(import.meta.url));
export const brand = JSON.parse(readFileSync(join(BRAND_DIR, "brand.json"), "utf8"));
export const wordmark = JSON.parse(readFileSync(join(BRAND_DIR, "wordmark.json"), "utf8"));
export const C = brand.colors;

export const band = (score) => brand.scoreBands.find((b) => score >= b.min) ?? brand.scoreBands.at(-1);

let seq = 0;
/** Bucket mark inner SVG (64-unit box) from the single template in brand.json. */
export function markInner(palette = "light", detail = true) {
  const c = typeof palette === "string" ? brand.mark.palettes[palette] : palette;
  return brand.mark.template.replace("{detail}", detail ? brand.mark.detail : "").replaceAll("{gid}", `bm${++seq}`)
    .replaceAll("{ink}", c.ink).replaceAll("{body}", c.body).replaceAll("{body2}", c.body2).replaceAll("{check}", c.check);
}
/** Bucket mark as an SVG <g> at (x, y, size). `palette` = "light" | "dark" | "tile" | {ink, body, body2?, check}. Detail auto-off below 48px. */
export function markG(x, y, size, palette = "light") {
  const c = typeof palette === "string" ? palette : { ...brand.mark.palettes.light, body2: palette.body, ...palette };
  return `<g transform="translate(${x} ${y}) scale(${size / 64})">${markInner(c, size >= 48)}</g>`;
}
/** App-icon tile (rounded square, teal gradient, white bucket) at (x, y, size). */
export function tileG(x, y, size) {
  const id = `bt${++seq}`;
  return `<g transform="translate(${x} ${y})"><defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${brand.mark.tile.from}"/><stop offset="1" stop-color="${brand.mark.tile.to}"/></linearGradient></defs><rect width="${size}" height="${size}" rx="${size * 0.22}" fill="url(#${id})"/><g transform="translate(${size * 0.15} ${size * 0.125}) scale(${(size * 0.7) / 64})">${markInner("tile", false)}</g></g>`;
}

/** Wordmark (font-independent paths) at a given cap size; returns {svg, width}. */
export function wordmarkG(x, baseline, size, { tight = C.ink, bucket = C.brand } = {}) {
  const k = size / wordmark.size;
  return { svg: `<g transform="translate(${x} ${baseline}) scale(${k})"><path d="${wordmark.tight}" fill="${tight}"/><path d="${wordmark.bucket}" fill="${bucket}"/></g>`, width: wordmark.width * k };
}

export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
