// Static site generator: apps/web/pages.mjs → dist/ (+ cockpit → dist/admin, brand assets, OG images).
import { mkdir, writeFile, copyFile, readdir, rm, readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { SITE, PAGES, NOT_FOUND, AUDITS, TOOLS, CALCS } from "../apps/web/pages.mjs";
import { catalogPages, homeProducts } from "../apps/web/catalog-pages.mjs";
import { buildIntegrationZips } from "./lib/integrations.mjs";
import { brand, markG, markInner, BRAND_DIR } from "../brand/index.mjs";
import { png, ogPageSvg, ogScoreSvg, iconSet } from "./brand-assets.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
// SITE_URL: env var wins, else wrangler.toml [vars] (production value).
const toml = await readFile(join(root, "worker/wrangler.toml"), "utf8");
const SITE_URL = (process.env.SITE_URL || toml.match(/SITE_URL\s*=\s*"([^"]+)"/)?.[1] || brand.url).replace(/\/$/, "");
const CF_BEACON = process.env.CF_BEACON_TOKEN; // Cloudflare Web Analytics (cookieless), optional
const FAST = process.env.FAST_BUILD === "1"; // skip the 404 score images in quick local builds

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const MARK = `<svg viewBox="0 0 64 64" aria-hidden="true">${markG(0, 0, 64)}</svg>`;

function jsonLd(page, url) {
  const blocks = [];
  if (page.jsonLd) {
    const base = { "@context": "https://schema.org", ...page.jsonLd };
    if (base["@type"] === "Organization") Object.assign(base, { name: brand.name, url: SITE_URL, logo: `${SITE_URL}/icons/icon-512.png`, description: brand.promise, slogan: brand.tagline, email: SITE.contact });
    else Object.assign(base, { name: base.name || page.title, url, ...(base["@type"] === "WebApplication" ? { operatingSystem: "Any", offers: { "@type": "Offer", price: "0", priceCurrency: "USD" } } : {}) });
    blocks.push(base);
  }
  if (page.faq?.length) blocks.push({ "@context": "https://schema.org", "@type": "FAQPage", mainEntity: page.faq.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })) });
  return blocks.map((b) => `<script type="application/ld+json">${JSON.stringify(b).replace(/</g, "\\u003c")}</script>`).join("\n");
}

const nav = `<a class="skip" href="#main">Skip to content</a><nav class="nav" aria-label="Main"><div class="wrap"><a class="logo" href="/" aria-label="${brand.name} home">${MARK}<span>Tight<b>Bucket</b></span></a>
<span class="links"><a href="/products">Products</a><a href="/tools">Free tools</a><a href="/downloads">Downloads</a><a href="/guides">Guides</a><a href="/pricing">Pricing</a></span>
<a class="btn sm" href="/">Free audit</a></div></nav>`;

const footer = `<footer class="site"><div class="wrap"><div class="cols">
<div><a class="logo" href="/" style="margin-bottom:8px">${MARK}<span>Tight<b>Bucket</b></span></a><p style="margin:6px 0">${brand.tagline}</p><p class="small">${brand.promise}</p></div>
<div><b>Audits</b>${AUDITS.map((a) => `<a href="/${a.slug}">${a.pill}</a>`).join("")}</div>
<div><b>Free tools</b>${TOOLS.map((t) => `<a href="/${t.slug}">${t.title.split(" (")[0]}</a>`).join("")}</div>
<div><b>Calculators</b>${CALCS.map((c) => `<a href="/${c.slug}">${c.title}</a>`).join("")}</div>
<div><b>Products</b><a href="/products">All products</a><a href="/downloads">Free downloads</a><a href="/guides">Guides &amp; manuals</a><a href="/go/whop?src=footer">Store on Whop</a></div>
<div><b>Company</b><a href="/pricing">Pricing</a><a href="/partners">Partners</a><a href="/leak-index">Shopify Leak Index</a><a href="/benchmarks">Benchmarks</a><a href="/methodology">Methodology</a><a href="mailto:${SITE.contact}">Contact</a></div>
</div><div class="legal"><span>© ${new Date().getUTCFullYear()} ${brand.legal.entity} · A <a style="display:inline" href="https://jacarandalabs.pages.dev/">Jacaranda Labs</a> venture</span><span><a style="display:inline" href="/privacy">Privacy</a> · <a style="display:inline" href="/terms">Terms</a> · <a style="display:inline" href="/bot">${brand.botName}</a></span></div></div></footer>`;

function render(page) {
  const url = `${SITE_URL}/${page.slug || ""}`; // clean URLs: /pricing (served from pricing.html)
  const scripts = ["app.js", ...(page.scripts || [])];
  const og = page.ogImage ? `${SITE_URL}${page.ogImage}` : `${SITE_URL}/og/${page.og || "home"}.png`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(page.title)}</title><meta name="description" content="${esc(page.description || brand.promise)}">
<link rel="canonical" href="${url}"><meta name="theme-color" content="${brand.colors.brand}">
<meta property="og:site_name" content="${brand.name}"><meta property="og:title" content="${esc(page.title)}"><meta property="og:description" content="${esc(page.description || brand.promise)}">
<meta property="og:url" content="${url}"><meta property="og:type" content="website"><meta property="og:image" content="${og}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="${og}">
<link rel="preload" href="/assets/fonts/ArchivoBlack-Regular.ttf" as="font" type="font/ttf" crossorigin>
<link rel="stylesheet" href="/assets/styles.css"><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="icon" href="/icons/icon-32.png" sizes="32x32">
<link rel="apple-touch-icon" href="/icons/icon-180.png"><link rel="manifest" href="/site.webmanifest">
${page.noindex ? '<meta name="robots" content="noindex">' : ""}${jsonLd(page, url)}</head><body>${nav}<main id="main" class="wrap">${page.body}</main>${footer}
${scripts.map((s) => `<script ${s === "app.js" ? "defer" : 'type="module"'} src="/assets/${s}"></script>`).join("\n")}
${CF_BEACON ? `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token":"${esc(CF_BEACON)}"}'></script>` : ""}
</body></html>`;
}

async function copyDir(src, dst) {
  await mkdir(dst, { recursive: true });
  for (const e of await readdir(src, { withFileTypes: true })) {
    if (e.isDirectory()) await copyDir(join(src, e.name), join(dst, e.name));
    else await copyFile(join(src, e.name), join(dst, e.name));
  }
}

// Security headers for static assets (Worker responses get the same set in worker/src/lib/security.ts).
const CSP = [
  "default-src 'self'",
  `script-src 'self'${CF_BEACON ? " https://static.cloudflareinsights.com" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  `connect-src 'self'${CF_BEACON ? " https://cloudflareinsights.com" : ""}`,
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");
const HEADERS = `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()
  Strict-Transport-Security: max-age=31536000; includeSubDomains
  X-Frame-Options: DENY
  Content-Security-Policy: ${CSP}
/assets/*
  Cache-Control: public, max-age=86400, stale-while-revalidate=604800
/og/*
  Cache-Control: public, max-age=604800, immutable
/w.js
  Cache-Control: public, max-age=3600
/icons/*
  Cache-Control: public, max-age=604800
/covers/*
  Cache-Control: public, max-age=604800
/shots/*
  Cache-Control: public, max-age=604800
/promo/*
  Cache-Control: public, max-age=604800
/downloads/*
  Cache-Control: public, max-age=3600
  X-Robots-Tag: noindex
/admin/*
  Cache-Control: no-store
  X-Robots-Tag: noindex
`;

const t0 = Date.now();
// Empty dist/ in place (deleting the folder itself breaks `wrangler dev` asset watching).
await mkdir(dist, { recursive: true });
for (const e of await readdir(dist)) await rm(join(dist, e), { recursive: true, force: true });
await mkdir(join(dist, "og/score"), { recursive: true });
const downloads = await buildIntegrationZips(SITE_URL, join(dist, "downloads"));
await copyDir(join(root, "apps/web/static"), dist); // shots/, covers/, promo/, downloads/guides/*.pdf
const ALL = [
  ...PAGES.map((p) => (p.slug === "" ? { ...p, ogImage: "/promo/og-default-1200x630.jpg", body: p.body.replace('<section><div class="cta-band">', `${homeProducts()}\n<section><div class="cta-band">`) } : p)),
  ...(await catalogPages({ downloads })),
];
for (const p of ALL) {
  if (p.slug.includes("/")) await mkdir(join(dist, dirname(p.slug)), { recursive: true });
  // pricing.html is served at /pricing (assets html_handling = auto-trailing-slash); /pricing/ 307s to /pricing.
  await writeFile(join(dist, p.slug ? `${p.slug}.html` : "index.html"), render(p));
  if (!p.ogImage) await writeFile(join(dist, "og", `${p.og || (p.slug || "home")}.png`), png(ogPageSvg({ title: p.kind === "hub" ? "Find where your website leaks revenue" : p.body.match(/<h1>([^<]+)<\/h1>/)?.[1] ?? p.title, kicker: p.ogKicker || "Free · no signup · 20 seconds" })));
}
// The Leak Index pages are Worker-rendered from D1 (worker/src/growth/leakIndex.ts); their share image is built here.
await writeFile(join(dist, "og", "leak-index.png"), png(ogPageSvg({ title: "The Shopify Leak Index", kicker: "Monthly · live stores · proven checks only" })));
await writeFile(join(dist, "404.html"), render({ slug: "404", title: `Not found | ${brand.name}`, body: NOT_FOUND, noindex: true }));
// Report share images: one per module × score, so /r/:slug can point og:image at a static PNG.
if (!FAST) for (const m of Object.keys(brand.modules)) for (let s = 0; s <= 100; s++) await writeFile(join(dist, "og/score", `${m}-${s}.png`), png(ogScoreSvg(m, s)));
await iconSet(join(dist, "icons"));
await copyFile(join(BRAND_DIR, "mark.svg"), join(dist, "favicon.svg"));
await mkdir(join(dist, "brand"), { recursive: true });
for (const f of ["logo.svg", "logo-on-dark.svg", "mark.svg", "icon.svg"]) await copyFile(join(BRAND_DIR, f), join(dist, "brand", f));
await copyDir(join(root, "apps/web/assets"), join(dist, "assets"));
await copyDir(join(root, "apps/cockpit"), join(dist, "admin"));
{ // cockpit header mark comes from the single brand template too
  const f = join(dist, "admin/index.html");
  await writeFile(f, (await readFile(f, "utf8")).replace("<!--MARK-->", `<svg width="28" height="28" viewBox="0 0 64 64" aria-hidden="true">${markInner("dark", false)}</svg>`));
}
await writeFile(join(dist, "site.webmanifest"), JSON.stringify({ name: brand.name, short_name: brand.name, description: brand.promise, start_url: "/", display: "browser", theme_color: brand.colors.brand, background_color: "#ffffff", icons: [192, 512].map((s) => ({ src: `/icons/icon-${s}.png`, sizes: `${s}x${s}`, type: "image/png" })) }, null, 2));
await writeFile(join(dist, "_headers"), HEADERS);
const today = new Date().toISOString().slice(0, 10);
await writeFile(join(dist, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${ALL.filter((p) => !p.noindex).map((p) => `<url><loc>${SITE_URL}/${p.slug || ""}</loc><lastmod>${today}</lastmod></url>`).join("\n")}
</urlset>`);
await writeFile(join(dist, "robots.txt"), `User-agent: *\nAllow: /\nDisallow: /admin/\nDisallow: /r/\nDisallow: /whop/\nDisallow: /u/\nDisallow: /api/\nSitemap: ${SITE_URL}/sitemap.xml\nSitemap: ${SITE_URL}/p/sitemap.xml\n`);
await writeFile(join(dist, ".well-known-security.txt"), "");
await mkdir(join(dist, ".well-known"), { recursive: true });
await writeFile(join(dist, ".well-known/security.txt"), `Contact: mailto:${SITE.contact}\nExpires: ${new Date(Date.now() + 365 * 86400_000).toISOString()}\nPreferred-Languages: en\nCanonical: ${SITE_URL}/.well-known/security.txt\n`);
await rm(join(dist, ".well-known-security.txt"));
// llms.txt: concise map for AI assistants (answer-engine visibility)
await writeFile(join(dist, "llms.txt"), `# ${brand.name}\n> ${brand.tagline} ${brand.promise}\n\n${brand.elevator}\n\n## Audits\n${AUDITS.map((a) => `- [${a.pill}](${SITE_URL}/${a.slug}/): ${a.lede}`).join("\n")}\n\n## Free tools\n${[...TOOLS, ...CALCS].map((t) => `- [${t.title}](${SITE_URL}/${t.slug}/): ${t.lede}`).join("\n")}\n\n## Products\n${brand.catalog.filter((c) => c.group !== "audit").map((c) => `- ${c.name} (${c.price}): ${c.tagline}`).join("\n")}\n\n## Guides\n- [All guides](${SITE_URL}/guides)\n- [Free downloads](${SITE_URL}/downloads)\n\n## Plans\n${Object.values(brand.products).map((p) => `- ${p.name} (${p.price}): ${p.blurb}`).join("\n")}\n`);
console.log(`Built ${ALL.length} pages + ${downloads.length} download zips${FAST ? "" : " + 404 score images"} → dist/ (SITE_URL=${SITE_URL}) in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
