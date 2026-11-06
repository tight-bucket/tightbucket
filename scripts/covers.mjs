#!/usr/bin/env node
// Product covers + promotional art, composed from the brand (mark, wordmark, colours), the product catalogue in
// brand/brand.json and REAL screenshots (apps/web/static/shots, from scripts/screenshots.mjs).
// Text is measured with resvg and fitted (size + wrapping) to its box, so nothing overflows at any canvas size.
//
//   node scripts/covers.mjs            → apps/web/static/covers/*  and  apps/web/static/promo/*
//
// Per product:  <key>.jpg 1600×1000 (cover) · <key>-card.jpg 800×500 · <key>-og.jpg 1200×630 · <key>-square.jpg 1080×1080
// Promo/store:  Whop store banner + per-plan Whop covers, Chrome promo tile + marquee, WordPress banners, Shopify
//               feature image, LinkedIn/X headers, launch square + story, default OG.
import { Resvg } from "@resvg/resvg-js";
import sharp from "sharp";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { brand, C, markG, tileG, wordmarkG, BRAND_DIR } from "../brand/index.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SHOTS = join(ROOT, "apps/web/static/shots");
const OUT = join(ROOT, "apps/web/static/covers");
const PROMO = join(ROOT, "apps/web/static/promo");
await mkdir(OUT, { recursive: true }); await mkdir(PROMO, { recursive: true });

const FONT = { fontFiles: ["ArchivoBlack-Regular.ttf", "DejaVuSans.ttf", "DejaVuSans-Bold.ttf"].map((f) => join(BRAND_DIR, "fonts", f)), loadSystemFonts: false, defaultFontFamily: "DejaVu Sans" };
const DISPLAY = "Archivo Black", BODY = "DejaVu Sans";
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// ---------- text measurement + fitting ----------
const mcache = new Map();
function measure(text, family, size, weight = 400) {
  const k = `${family}|${weight}|${text}`;
  if (!mcache.has(k)) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="8000" height="400"><text x="0" y="200" font-family="${family}" font-weight="${weight}" font-size="100">${esc(text)}</text></svg>`;
    const bb = new Resvg(svg, { font: FONT }).getBBox();
    mcache.set(k, bb ? bb.width : text.length * 60);
  }
  return (mcache.get(k) * size) / 100;
}
/** Largest size ≤ max whose greedy wrap fits maxW × maxLines. Returns { size, lines }. */
function fit(text, family, maxW, maxLines, max, min = 10, weight = 400) {
  const words = String(text).split(/\s+/);
  for (let size = max; size >= min; size -= Math.max(1, Math.round(size / 40))) {
    const lines = []; let cur = "";
    for (const w of words) {
      const t = cur ? `${cur} ${w}` : w;
      if (measure(t, family, size, weight) <= maxW || !cur) cur = t; else { lines.push(cur); cur = w; }
    }
    if (cur) lines.push(cur);
    if (lines.length <= maxLines && lines.every((l) => measure(l, family, size, weight) <= maxW)) return { size, lines };
  }
  // Last resort: clamp to min size and truncate with an ellipsis.
  const r = fit(text, family, maxW, 99, min, min, weight);
  const lines = r.lines.slice(0, maxLines);
  if (r.lines.length > maxLines) lines[maxLines - 1] = lines[maxLines - 1].replace(/\s+\S+$/, "") + "…";
  return { size: min, lines };
}
const textBlock = (x, y, t, { family, fill, lh = 1.12, weight = 400, anchor = "start", ls = 0 }) =>
  t.lines.map((l, i) => `<text x="${x}" y="${y + t.size * (0.8 + i * lh)}" font-family="${family}" font-weight="${weight}" font-size="${t.size}" fill="${fill}" text-anchor="${anchor}"${ls ? ` letter-spacing="${ls}"` : ""}>${esc(l)}</text>`).join("");
const blockH = (t, lh = 1.12) => t.size * (0.8 + (t.lines.length - 1) * lh) + t.size * 0.25;

// ---------- pieces ----------
const imgCache = new Map();
async function shotData(name) {
  if (!imgCache.has(name)) {
    const f = join(SHOTS, `${name}.jpg`);
    if (!existsSync(f)) { imgCache.set(name, null); return null; }
    // Centered layouts: keep the content column (drop empty side margins) so the frame shows the product, not gutters.
    const [l, r] = /^(wp-|chrome-|cockpit-)/.test(name) ? [0, 1] : /^shopify/.test(name) ? [0.13, 0.87] : [0.1, 0.9];
    const src = await readFile(f), m0 = await sharp(src).metadata();
    const buf = await sharp(src).extract({ left: Math.round(m0.width * l), top: 0, width: Math.round(m0.width * (r - l)), height: m0.height }).jpeg({ quality: 88 }).toBuffer();
    const meta = await sharp(buf).metadata();
    imgCache.set(name, { uri: `data:image/jpeg;base64,${buf.toString("base64")}`, w: meta.width, h: meta.height });
  }
  return imgCache.get(name);
}
const hexA = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };
let gid = 0;
function background(w, h, accent) {
  const id = ++gid;
  return `<defs><radialGradient id="g${id}" cx="0.82" cy="0.12" r="0.9"><stop offset="0" stop-color="${accent}" stop-opacity="0.38"/><stop offset="0.55" stop-color="${accent}" stop-opacity="0.06"/><stop offset="1" stop-color="${accent}" stop-opacity="0"/></radialGradient>
<radialGradient id="h${id}" cx="0.05" cy="1" r="0.7"><stop offset="0" stop-color="#14B8A6" stop-opacity="0.16"/><stop offset="1" stop-color="#14B8A6" stop-opacity="0"/></radialGradient>
<pattern id="p${id}" width="28" height="28" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1.3" fill="#FFFFFF" fill-opacity="0.05"/></pattern></defs>
<rect width="${w}" height="${h}" fill="${C.ink}"/><rect width="${w}" height="${h}" fill="url(#p${id})"/><rect width="${w}" height="${h}" fill="url(#g${id})"/><rect width="${w}" height="${h}" fill="url(#h${id})"/>`;
}
/** Screenshot inside a browser/app frame with shadow. Image is cropped from the top to fill the frame. */
function framed(x, y, w, h, img, { url = "", accent = "#14B8A6", radius = 14 } = {}) {
  const id = ++gid, bar = Math.max(14, Math.round(Math.min(w * 0.035, h * 0.06)));
  const inner = img ? `<image href="${img.uri}" x="${x}" y="${y + bar}" width="${w}" height="${h - bar}" preserveAspectRatio="xMidYMin slice" clip-path="url(#c${id})"/>` : `<rect x="${x}" y="${y + bar}" width="${w}" height="${h - bar}" fill="#F6F8FA"/>`;
  const dots = [0, 1, 2].map((i) => `<circle cx="${x + bar * 0.75 + i * bar * 0.62}" cy="${y + bar / 2}" r="${bar * 0.17}" fill="${["#F87171", "#FBBF24", "#34D399"][i]}"/>`).join("");
  const urlBox = url && w > 360 ? `<rect x="${x + bar * 2.6}" y="${y + bar * 0.22}" width="${Math.min(w * 0.5, 520)}" height="${bar * 0.56}" rx="${bar * 0.28}" fill="#FFFFFF" fill-opacity="0.08"/><text x="${x + bar * 2.95}" y="${y + bar * 0.63}" font-family="${BODY}" font-size="${bar * 0.36}" fill="#94A3B8">${esc(url)}</text>` : "";
  return `<defs><clipPath id="c${id}"><path d="M${x} ${y + bar} H${x + w} V${y + h - radius} Q${x + w} ${y + h} ${x + w - radius} ${y + h} H${x + radius} Q${x} ${y + h} ${x} ${y + h - radius} Z"/></clipPath>
<filter id="s${id}" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="${h * 0.03}" stdDeviation="${h * 0.04}" flood-color="#000" flood-opacity="0.55"/></filter></defs>
<rect x="${x - 1}" y="${y - 1}" width="${w + 2}" height="${h + 2}" rx="${radius + 1}" fill="${hexA(accent, 0.55)}" filter="url(#s${id})"/>
<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${radius}" fill="#111A2E"/>${dots}${urlBox}${inner}`;
}
const logo = (x, y, h, onDark = true) => markG(x, y, h, onDark ? "dark" : "light") + wordmarkG(x + h * 1.14, y + h * 0.8, h * 0.7, onDark ? { tight: "#FFFFFF", bucket: "#5EEAD4" } : {}).svg;
function pill(x, y, text, { size, fill, color, family = BODY, weight = 700 }) {
  const w = measure(text, family, size, weight) + size * 1.6, h = size * 2;
  return { svg: `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}" fill="${fill}"/><text x="${x + size * 0.8}" y="${y + size * 1.38}" font-family="${family}" font-weight="${weight}" font-size="${size}" fill="${color}">${esc(text)}</text>`, w, h };
}
const shotUrl = (p) => ({ "chrome-popup": "", "wp-admin": "northwind-outdoor.example/wp-admin", "shopify-app": "admin.shopify.com · TightBucket", "tool-dmarc": `${brand.domain}/dmarc-checker`, leads: `${brand.domain}/app · Leads`, "leads-settings": `${brand.domain}/app · Leads · Settings` })[p.shot] ?? (p.shot.startsWith("whop") ? `whop.com · ${brand.name}` : p.shot.startsWith("audit") ? `${brand.domain}/${p.href?.slice(1) || ""}` : `${brand.domain}/r/hydrogen-shop`);

// ---------- layouts ----------
/** Landscape: copy left, framed screenshot right (bleeds off the right edge on wide canvases). */
async function landscape(p, w, h, o = {}) {
  const img = await shotData(o.shot || p.shot);
  const pad = Math.round(Math.min(w, h * 1.6) * 0.06), colW = Math.round(w * (o.textCol ?? 0.44)) - pad;
  let y = pad, s = background(w, h, p.accent);
  const logoH = Math.round(h * 0.075);
  s += logo(pad, y, logoH); y += logoH + h * 0.075;
  const kicker = pill(pad, y, p.kicker.toUpperCase(), { size: Math.max(11, Math.round(h * 0.022)), fill: hexA(p.accent, 0.16), color: p.accent });
  s += kicker.svg; y += kicker.h + h * 0.04;
  const priceH = h * 0.075;
  const avail = h - y - pad - priceH - h * 0.05;
  // Title and tagline share the column: shrink the title until both fit, tagline stays readable (≥ 2.6% of height).
  let title, tagline, tH;
  for (let max = Math.round(h * 0.11); ; max = Math.round(max * 0.93)) {
    title = fit(p.title, DISPLAY, colW, 3, max, 14);
    tagline = fit(p.tagline, BODY, colW, 3, Math.round(h * 0.032), Math.max(11, Math.round(h * 0.026)));
    tH = blockH(title, 1.08);
    if (tH + h * 0.03 + blockH(tagline, 1.35) <= avail || max <= 16) break;
  }
  s += textBlock(pad, y, title, { family: DISPLAY, fill: "#FFFFFF", lh: 1.08 }); y += tH + h * 0.03;
  s += textBlock(pad, y, tagline, { family: BODY, fill: "#CBD5E1", lh: 1.35 });
  const price = pill(pad, h - pad - priceH, p.price, { size: Math.round(priceH * 0.42), fill: p.accent, color: C.ink, family: DISPLAY, weight: 400 });
  s += price.svg;
  const cta = p.cta && w >= 900 ? pill(pad + price.w + priceH * 0.3, h - pad - priceH, `${p.cta} →`, { size: Math.round(priceH * 0.36), fill: "rgba(255,255,255,0.08)", color: "#FFFFFF" }) : null;
  if (cta) s += cta.svg;
  // Screenshot frame
  const fx = Math.round(w * (o.textCol ?? 0.44) + pad * 0.4);
  const fw = Math.round(w - fx - pad * 0.7);
  const bar = Math.max(18, Math.round(fw * 0.035));
  const fh = Math.round(Math.min(img ? fw * (img.h / img.w) + bar : fw * 0.65, h - pad));
  const fy = Math.round((h - fh) / 2);
  if (p.shot === "chrome-popup" && img) {
    // Popups are tall and narrow: show the real popup over a blurred page backdrop.
    const report = await shotData("report");
    const pw = Math.min(fh * 0.92 * (img.w / img.h), w - fx - pad), ph = pw * (img.h / img.w);
    s += framed(fx, fy, w - fx + pad * 2, h, report, { url: "hydrogen.shop", accent: p.accent });
    s += `<rect x="${fx}" y="${fy}" width="${w - fx + pad * 2}" height="${h}" fill="${C.ink}" fill-opacity="0.45"/>`;
    const px = w - pad - pw, py = Math.max(pad * 0.6, (h - ph) / 2);
    s += framed(px, py, pw, ph + ph * 0.06, img, { accent: p.accent, radius: 10 });
  } else s += framed(fx, fy, fw, fh, img, { url: shotUrl(p), accent: p.accent });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${s}</svg>`;
}
/** Square / portrait: copy on top, screenshot below bleeding off the bottom. */
async function stacked(p, w, h) {
  const img = await shotData(p.shot);
  const pad = Math.round(w * 0.075), colW = w - pad * 2;
  let y = pad, s = background(w, h, p.accent);
  const logoH = Math.round(w * 0.06); s += logo(pad, y, logoH); y += logoH + w * 0.06;
  const k = pill(pad, y, p.kicker.toUpperCase(), { size: Math.round(w * 0.02), fill: hexA(p.accent, 0.16), color: p.accent }); s += k.svg; y += k.h + w * 0.035;
  const title = fit(p.title, DISPLAY, colW, 2, Math.round(w * 0.085), 20); s += textBlock(pad, y, title, { family: DISPLAY, fill: "#FFFFFF", lh: 1.06 }); y += blockH(title, 1.06) + w * 0.02;
  const tag = fit(p.tagline, BODY, colW, 2, Math.round(w * 0.032), 14); s += textBlock(pad, y, tag, { family: BODY, fill: "#CBD5E1", lh: 1.35 }); y += blockH(tag, 1.35) + w * 0.03;
  const pr = pill(pad, y, p.price, { size: Math.round(w * 0.028), fill: p.accent, color: C.ink, family: DISPLAY, weight: 400 }); s += pr.svg; y += pr.h + w * 0.06;
  if (p.shot === "chrome-popup" && img) { const pw = w * 0.56, ph = pw * img.h / img.w; s += framed((w - pw) / 2, y, pw, ph, img, { accent: p.accent, radius: 12 }); }
  else s += framed(pad, y, w - pad * 2 + pad * 2, h - y + 40, img, { url: shotUrl(p), accent: p.accent });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${s}</svg>`;
}
/** Short banners (WordPress, LinkedIn/X headers, Chrome small tile): logo + headline (+ optional screenshot strip). */
async function banner(w, h, { title, sub, accent = "#14B8A6", shot, logoOnly = false }) {
  const img = shot ? await shotData(shot) : null;
  const pad = Math.round(h * 0.14), hasShot = img && w / h >= 2.4;
  const colW = (hasShot ? w * 0.56 : w) - pad * 2;
  let s = background(w, h, accent);
  const logoH = Math.round(h * (logoOnly ? 0.3 : 0.16));
  const t = fit(title, DISPLAY, colW, 2, Math.round(h * 0.2), 10);
  const st = sub ? fit(sub, BODY, colW, 1, Math.round(h * 0.075), 9) : null;
  const total = logoH + h * 0.08 + blockH(t, 1.06) + (st ? h * 0.04 + blockH(st) : 0);
  let y = Math.max(pad * 0.7, (h - total) / 2);
  s += logo(pad, y, logoH); y += logoH + h * 0.08;
  s += textBlock(pad, y, t, { family: DISPLAY, fill: "#FFFFFF", lh: 1.06 }); y += blockH(t, 1.06) + h * 0.04;
  if (st) s += textBlock(pad, y, st, { family: BODY, fill: "#CBD5E1" });
  if (hasShot) s += framed(Math.round(w * 0.58), Math.round(h * 0.16), Math.round(w * 0.5), Math.round(h * 1.1), img, { accent, url: "" });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${s}</svg>`;
}
/** Launch promo: the four free audits as a 2×2 grid of real screenshots. */
async function launch(w, h) {
  const pad = Math.round(w * 0.07), audits = brand.catalog.filter((c) => c.group === "audit");
  let s = background(w, h, "#14B8A6"), y = pad;
  const logoH = Math.round(w * 0.06); s += logo(pad, y, logoH); y += logoH + w * 0.06;
  const t = fit("Find where your website leaks revenue", DISPLAY, w - pad * 2, 2, Math.round(w * (h > w ? 0.085 : 0.07)), 20); s += textBlock(pad, y, t, { family: DISPLAY, fill: "#FFFFFF", lh: 1.06 }); y += blockH(t, 1.06) + w * 0.02;
  const st = fit("Four free 20-second audits. Evidence and a one-line fix for every leak.", BODY, w - pad * 2, 2, Math.round(w * 0.032), 14); s += textBlock(pad, y, st, { family: BODY, fill: "#CBD5E1", lh: 1.35 }); y += blockH(st, 1.35) + w * 0.05;
  const gap = w * 0.03, label = w * 0.05, foot = w * 0.08;
  if (h < w * 1.4) {
    // Square: the four audits as chips, then one large real report.
    let cx = pad;
    for (const a of audits) {
      const c = pill(cx, y, a.name.replace(/ Audit$/, ""), { size: Math.round(w * 0.019), fill: hexA(a.accent, 0.16), color: a.accent });
      if (cx + c.w > w - pad) { y += c.h + w * 0.015; cx = pad; s += pill(cx, y, a.name.replace(/ Audit$/, ""), { size: Math.round(w * 0.019), fill: hexA(a.accent, 0.16), color: a.accent }).svg; cx += c.w + w * 0.015; continue; }
      s += c.svg; cx += c.w + w * 0.015;
    }
    y += w * 0.07;
    s += framed(pad, y, w - pad * 2, h - y - foot - w * 0.02, await shotData("report"), { url: `${brand.domain}/r/hydrogen-shop`, accent: "#14B8A6" });
  } else {
    const cw = (w - pad * 2 - gap) / 2, ch = cw * 0.82;
    const gridH = ch * 2 + gap + label * 2;
    y += Math.max(0, (h - y - foot - gridH) / 2);
    for (const [i, a] of audits.entries()) {
      const x = pad + (i % 2) * (cw + gap), yy = y + Math.floor(i / 2) * (ch + gap + label);
      s += framed(x, yy, cw, ch, await shotData(a.shot), { accent: a.accent, radius: 10 });
      s += `<text x="${x}" y="${yy + ch + label * 0.72}" font-family="${BODY}" font-weight="700" font-size="${w * 0.026}" fill="${a.accent}">${esc(a.name)}</text>`;
    }
  }
  s += `<text x="${w / 2}" y="${h - pad * 0.7}" text-anchor="middle" font-family="${DISPLAY}" font-size="${w * 0.03}" fill="#5EEAD4">Free · no signup · 20 seconds</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${s}</svg>`;
}

// ---------- render ----------
const written = [];
async function out(dir, name, svg, w, fmt = "jpg") {
  const png = new Resvg(svg, { font: FONT, fitTo: { mode: "width", value: w } }).render().asPng();
  const f = join(dir, name);
  await writeFile(f, fmt === "png" ? await sharp(png).png({ compressionLevel: 9, palette: false }).toBuffer() : await sharp(png).flatten({ background: C.ink }).jpeg({ quality: 86, mozjpeg: true }).toBuffer());
  written.push(f.replace(ROOT + "/", ""));
}

for (const p of brand.catalog) {
  const cover = await landscape(p, 1600, 1000);
  await out(OUT, `${p.key}.jpg`, cover, 1600);
  await out(OUT, `${p.key}-card.jpg`, cover, 800);
  await out(OUT, `${p.key}-og.jpg`, await landscape(p, 1200, 630), 1200);
  await out(OUT, `${p.key}-square.jpg`, await stacked(p, 1080, 1080), 1080);
  process.stdout.write(".");
}
const P = Object.fromEntries(brand.catalog.map((c) => [c.key, c]));
const store = { ...P["whop-app"], key: "store", kicker: "TightBucket on Whop", title: "Stop pouring traffic into a leaky bucket", tagline: "Free leak audits for stores, SaaS and sales teams. For agencies: stores that need your work, every week, with the proof.", price: "Free to start", cta: "Join free", shot: "report", accent: "#14B8A6" };
// Whop: store banner + one cover per product you sell there.
await out(PROMO, "whop-store-banner-1920x1080.jpg", await landscape(store, 1920, 1080), 1920);
for (const k of ["free", "leads", "leads_pro", "whop-app"]) await out(PROMO, `whop-${k}-1920x1080.jpg`, await landscape(P[k], 1920, 1080), 1920);
// Chrome Web Store
await out(PROMO, "chrome-promo-440x280.png", await banner(440, 280, { title: "Find the leaks on any site", accent: P.chrome.accent }), 440, "png");
await out(PROMO, "chrome-marquee-1400x560.png", await landscape(P.chrome, 1400, 560, { textCol: 0.5 }), 1400, "png");
// WordPress.org
for (const [w, h] of [[1544, 500], [772, 250]]) await out(PROMO, `wp-banner-${w}x${h}.png`, await banner(w, h, { title: "Leak monitoring for WordPress", sub: "Free audit · weekly re-check · dashboard widget", accent: P.wordpress.accent, shot: "wp-admin" }), w, "png");
// Shopify App Store feature image
await out(PROMO, "shopify-feature-1600x900.jpg", await landscape(P.shopify, 1600, 900), 1600);
// Social
await out(PROMO, "linkedin-banner-1584x396.jpg", await banner(1584, 396, { title: "Find where your website leaks revenue", sub: "Free 20-second audits for stores, SaaS, sales teams and agencies", shot: "report" }), 1584);
await out(PROMO, "x-header-1500x500.jpg", await banner(1500, 500, { title: "Stop pouring traffic into a leaky bucket", sub: "Free website leak audits, with the evidence and the fix", shot: "report" }), 1500);
await out(PROMO, "launch-square-1080x1080.jpg", await launch(1080, 1080), 1080);
await out(PROMO, "launch-story-1080x1920.jpg", await launch(1080, 1920), 1080);
await out(PROMO, "og-default-1200x630.jpg", await landscape(store, 1200, 630), 1200);
// App-icon tile in PNG for listings that want one more size.
await out(PROMO, "icon-tile-1024.png", `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024">${tileG(0, 0, 1024)}</svg>`, 1024, "png");
console.log(`\n${written.length} images:\n  ${written.join("\n  ")}`);
