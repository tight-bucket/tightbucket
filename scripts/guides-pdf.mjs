#!/usr/bin/env node
// Prints every user guide (and the combined manual) to PDF from a running local build, into
// apps/web/static/downloads/guides/ (committed; build-web copies them into dist/ and links them).
//   SITE_URL=http://localhost:8787 node scripts/build-web.mjs && node scripts/dev.mjs   (in another shell)
//   node scripts/guides-pdf.mjs [http://localhost:8787]
// Re-run whenever apps/web/guides.mjs or the screenshots change, then rebuild so /downloads lists the PDFs.
import { mkdir, stat } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { brand } from "../brand/index.mjs";
import { GUIDES } from "../apps/web/guides.mjs";

const base = (process.argv[2] || "http://localhost:8787").replace(/\/$/, "");
const out = join(dirname(fileURLToPath(import.meta.url)), "../apps/web/static/downloads/guides");
await mkdir(out, { recursive: true });
const browser = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {});
const page = await browser.newPage();
const footer = (title) => `<div style="font:9px system-ui,sans-serif;color:#5B6778;width:100%;padding:0 14mm;display:flex;justify-content:space-between"><span>${brand.name} · ${title}</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`;
for (const [slug, title] of [...GUIDES.map((g) => [g.slug, g.title]), ["manual", `${brand.name} User Manual`]]) {
  await page.goto(`${base}/guides/${slug}`, { waitUntil: "networkidle" });
  await page.evaluate(async () => {
    const imgs = [...document.images];
    imgs.forEach((i) => { i.loading = "eager"; });
    await Promise.all(imgs.map((i) => (i.complete && i.naturalWidth ? 0 : new Promise((r) => { i.onload = i.onerror = r; }))));
  });
  const file = join(out, `${slug}.pdf`);
  await page.pdf({ path: file, format: "A4", printBackground: true, margin: { top: "14mm", bottom: "16mm", left: "14mm", right: "14mm" }, displayHeaderFooter: true, headerTemplate: "<div></div>", footerTemplate: footer(title) });
  console.log(`${slug}.pdf  ${((await stat(file)).size / 1024).toFixed(0)} KB`);
}
await browser.close();
