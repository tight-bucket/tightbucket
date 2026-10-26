// Renders raster brand assets with resvg (no browser): icons, per-page OG images, score share images,
// and store-listing art. Used by build-web.mjs (site assets) and package.mjs (store assets).
import { Resvg } from "@resvg/resvg-js";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { brand, C, band, markG, wordmarkG, esc, BRAND_DIR } from "../brand/index.mjs";

const FONT_OPTS = {
  fontFiles: ["ArchivoBlack-Regular.ttf", "DejaVuSans.ttf", "DejaVuSans-Bold.ttf"].map((f) => join(BRAND_DIR, "fonts", f)),
  loadSystemFonts: false,
  defaultFontFamily: "DejaVu Sans",
};
export function png(svg, width) {
  return new Resvg(svg, { font: FONT_OPTS, fitTo: width ? { mode: "width", value: width } : { mode: "original" } }).render().asPng();
}

/** Greedy word wrap using an average glyph width estimate (Archivo Black ≈ 0.64em, DejaVu ≈ 0.55em). */
export function wrap(text, maxWidth, size, em = 0.64) {
  const max = Math.max(4, Math.floor(maxWidth / (size * em)));
  const lines = [];
  let cur = "";
  for (const w of String(text).split(/\s+/)) {
    if ((cur + " " + w).trim().length > max && cur) { lines.push(cur); cur = w; } else cur = (cur + " " + w).trim();
  }
  if (cur) lines.push(cur);
  return lines;
}

const frame = (inner, bg = C.ink) => `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
<rect width="1200" height="630" fill="${bg}"/>
<g opacity="0.07">${markG(760, 150, 560, { ink: "#FFFFFF", body: "#FFFFFF", check: bg })}</g>
${markG(64, 52, 64, { ink: "#FFFFFF", body: "#14B8A6" })}${wordmarkG(142, 102, 46, { tight: "#FFFFFF", bucket: "#5EEAD4" }).svg}
${inner}
<text x="64" y="578" font-family="DejaVu Sans" font-weight="bold" font-size="26" fill="#94A3B8">${esc(brand.domain)}</text>
</svg>`;

/** Generic page OG image: kicker pill + headline. */
export function ogPageSvg({ title, kicker = "Free · no signup · 20 seconds" }) {
  let size = 68, lines = wrap(title, 1010, size);
  if (lines.length > 3) { size = 54; lines = wrap(title, 1050, size); }
  lines = lines.slice(0, 4);
  const top = 300 - (lines.length - 2) * 34;
  const k = esc(kicker), kw = Math.min(1000, k.length * 12.6 + 40);
  return frame(`<rect x="64" y="${top - size - 70}" rx="20" width="${kw}" height="40" fill="${C.leak}"/>
<text x="84" y="${top - size - 42}" font-family="DejaVu Sans" font-weight="bold" font-size="22" fill="#FFFFFF">${k}</text>
${lines.map((l, i) => `<text x="64" y="${top + i * (size * 1.14)}" font-family="Archivo Black" font-size="${size}" fill="#FFFFFF">${esc(l)}</text>`).join("\n")}`);
}

/** Score share image for reports: one per module × score (prebuilt so the Worker stays within CPU budget). */
export function ogScoreSvg(module, score) {
  const b = band(score), label = brand.modules[module]?.audit ?? "Website Leak Audit";
  return frame(`<text x="64" y="215" font-family="DejaVu Sans" font-weight="bold" font-size="30" fill="#CBD5E1">${esc(label)} · ${esc(brand.scoreName)}</text>
<text x="56" y="420" font-family="Archivo Black" font-size="210" fill="#FFFFFF">${score}</text>
<text x="${56 + String(score).length * 142}" y="420" font-family="Archivo Black" font-size="70" fill="#64748B">/100</text>
<rect x="64" y="452" rx="24" width="${b.label.length * 15.5 + 58}" height="48" fill="${b.color}"/>
<text x="92" y="485" font-family="DejaVu Sans" font-weight="bold" font-size="26" fill="#FFFFFF">${esc(b.label)}</text>
<text x="1136" y="578" text-anchor="end" font-family="DejaVu Sans" font-weight="bold" font-size="26" fill="#5EEAD4">What's your score? Free in 20 seconds →</text>`);
}

export async function iconSet(outDir, sizes = [16, 32, 48, 128, 180, 192, 512]) {
  await mkdir(outDir, { recursive: true });
  const icon = await readFile(join(BRAND_DIR, "icon.svg"), "utf8");
  const mark = await readFile(join(BRAND_DIR, "mark.svg"), "utf8");
  for (const s of sizes) await writeFile(join(outDir, `icon-${s}.png`), png(s <= 32 ? mark : icon, s));
  // maskable icon: full-bleed tile with safe-zone padding
  const maskable = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="${C.brand}"/>${markG(116, 110, 280, { ink: "#FFFFFF", body: "#FFFFFF", check: C.brand })}</svg>`;
  await writeFile(join(outDir, "icon-maskable-512.png"), png(maskable, 512));
}

/** Store listing art: Chrome promo tile, WordPress banners/icon, Shopify icon, Whop banner. */
export async function storeArt(outDir) {
  await mkdir(outDir, { recursive: true });
  const icon = await readFile(join(BRAND_DIR, "icon.svg"), "utf8");
  const banner = (w, h, headline, sub) => {
    const k = Math.min(h / 250, w / 560), wm = wordmarkG(150 * k, 92 * k, 46 * k, { tight: "#FFFFFF", bucket: "#5EEAD4" });
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${C.ink}"/>
<g opacity="0.08">${markG(w - 260 * k, 10 * k, 300 * k, { ink: "#FFFFFF", body: "#FFFFFF", check: C.ink })}</g>
<g transform="translate(0 ${(h - 250 * k) / 2})">${markG(60 * k, 40 * k, 74 * k, { ink: "#FFFFFF", body: "#14B8A6" })}${wm.svg}
<text x="${62 * k}" y="${165 * k}" font-family="Archivo Black" font-size="${34 * k}" fill="#FFFFFF">${esc(headline)}</text>
<text x="${62 * k}" y="${205 * k}" font-family="DejaVu Sans" font-size="${19 * k}" fill="#CBD5E1">${esc(sub)}</text></g></svg>`;
  };
  const files = {
    "chrome-icon-128.png": png(icon, 128),
    "chrome-promo-440x280.png": png(banner(440, 280, "Find the leaks.", "Audit any site in one click"), 440),
    "chrome-marquee-1400x560.png": png(banner(1400, 560, "Find the leaks on any website.", "Speed · pricing · forms · proof · email deliverability"), 1400),
    "wp-icon-256x256.png": png(icon, 256),
    "wp-icon-128x128.png": png(icon, 128),
    "wp-banner-772x250.png": png(banner(772, 250, "Find the leaks. Plug them.", "Weekly leak monitoring for your WordPress site"), 772),
    "wp-banner-1544x500.png": png(banner(1544, 500, "Find the leaks. Plug them.", "Weekly leak monitoring for your WordPress site"), 1544),
    "shopify-icon-1200.png": png(icon, 1200),
    "whop-banner-1920x1080.png": png(banner(1920, 1080, brand.tagline, "Free audits · weekly monitoring · white-label reports"), 1920),
    "whop-icon-512.png": png(icon, 512),
    "og-default-1200x630.png": png(ogPageSvg({ title: "Find where your website leaks revenue" }), 1200),
  };
  for (const [f, buf] of Object.entries(files)) await writeFile(join(outDir, f), buf);
  return Object.keys(files);
}
