#!/usr/bin/env node
// docs/OWNER-MANUAL.md → docs/OWNER-MANUAL.pdf (private: lives in the repo, never deployed).
// Uses the site stylesheet and the real cockpit screenshots. No server needed.
import { readFile, stat } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { marked } from "marked";
import sharp from "sharp";
import { chromium } from "playwright";
import { brand } from "../brand/index.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const md = await readFile(join(root, "docs/OWNER-MANUAL.md"), "utf8");
const css = await readFile(join(root, "apps/web/assets/styles.css"), "utf8");
// Everything inlined as data: URIs (a setContent page can't load file:// URLs).
const dataUri = async (f, w = 1400) => `data:image/jpeg;base64,${(await sharp(f).resize({ width: w, withoutEnlargement: true }).jpeg({ quality: 80, mozjpeg: true }).toBuffer()).toString("base64")}`;
const fontUrl = `data:font/ttf;base64,${(await readFile(join(root, "apps/web/assets/fonts/ArchivoBlack-Regular.ttf"))).toString("base64")}`;
let src = md;
for (const [, p] of md.matchAll(/\]\((\.\.\/[^)]+\.jpg)\)/g)) src = src.replace(`](${p})`, `](${await dataUri(join(root, "docs", p))})`);
const body = marked.parse(src);
const cover = await dataUri(join(root, "apps/web/static/promo/og-default-1200x630.jpg"), 1200);
const html = `<!doctype html><html><head><meta charset="utf-8"><style>@font-face{font-family:"Archivo Black";src:url(${fontUrl})}${css}
body{background:#fff;font-size:14px}.doc{max-width:none;padding:0}.doc h1{font-size:34px;margin:0 0 10px}.doc h2{font-size:21px;margin:26px 0 8px;break-after:avoid}
.doc img{width:100%;height:auto;border:1px solid var(--line);border-radius:10px;margin:8px 0;break-inside:avoid}.doc table{border-collapse:collapse;width:100%;table-layout:fixed;word-break:break-word;margin:10px 0;font-size:12px}
.doc td,.doc th{white-space:normal;border:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}.doc th{background:var(--bg)}.doc hr{border:0;break-after:page;margin:0}
.doc pre{background:var(--ink);color:#e2e8f0;padding:12px;border-radius:8px;font-size:10.5px;white-space:pre-wrap}.doc code{background:var(--tint);padding:1px 5px;border-radius:5px;font-size:.92em}.doc pre code{background:none;padding:0}
.cover{text-align:center;break-after:page}.cover img{width:100%;border-radius:14px;margin:40px 0 24px}.cover h1{font-size:40px}</style></head>
<body><div class="cover"><img src="${cover}"><h1>${brand.name} owner manual</h1><p class="lede" style="margin:0 auto">Cockpit &amp; command centre · ${new Date().toISOString().slice(0, 10)} · private</p></div>
<div class="doc">${body.replace(/^<h1>[^<]*<\/h1>/, "")}</div></body></html>`;
const browser = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {});
const page = await browser.newPage();
await page.setContent(html, { waitUntil: "load" });
const file = join(root, "docs/OWNER-MANUAL.pdf");
await page.pdf({ path: file, format: "A4", printBackground: true, margin: { top: "14mm", bottom: "16mm", left: "14mm", right: "14mm" }, displayHeaderFooter: true, headerTemplate: "<div></div>",
  footerTemplate: `<div style="font:9px system-ui,sans-serif;color:#5B6778;width:100%;padding:0 14mm;display:flex;justify-content:space-between"><span>${brand.name} owner manual · private</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>` });
await browser.close();
console.log(`docs/OWNER-MANUAL.pdf  ${((await stat(file)).size / 1024).toFixed(0)} KB`);
