// Product catalogue, downloads, tools hub and the guides help centre. Built from brand.json → catalog, the real
// screenshots in apps/web/static/shots and the covers in apps/web/static/covers (scripts/covers.mjs).
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { brand, esc } from "../../brand/index.mjs";
import { TOOLS, CALCS, AUDITS, SITE } from "./pages.mjs";
import { GUIDES, guideBySlug } from "./guides.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const STATIC = join(HERE, "static");
const CAT = brand.catalog;
const byKey = Object.fromEntries(CAT.map((c) => [c.key, c]));
const N = brand.name;

const dims = {};
async function img(name, alt, cls = "") {
  const f = join(STATIC, "shots", `${name}.jpg`);
  if (!dims[name]) dims[name] = existsSync(f) ? await sharp(f).metadata() : { width: 1600, height: 1000 };
  const { width, height } = dims[name];
  return `<img class="${cls}" loading="lazy" decoding="async" src="/shots/${name}.jpg" width="${width}" height="${height}" alt="${esc(alt)}">`;
}
const cover = (key, alt) => `<img loading="lazy" decoding="async" src="/covers/${key}-card.jpg" width="800" height="500" alt="${esc(alt)}">`;
const pdfExists = (slug) => existsSync(join(STATIC, "downloads/guides", `${slug}.pdf`));

/** Primary action for a catalogue item: checkout on Whop (/go/*), a site page, or the downloads anchor. */
export function action(c, src) {
  if (c.download) return { href: `/downloads#${c.key}`, label: c.cta };
  if (c.go) return { href: `/go/${c.go}?src=${src}`, label: c.cta };
  return { href: c.href, label: c.cta };
}

function productCard(c, src, { compact = false } = {}) {
  const a = action(c, src);
  return `<article class="card pcard" id="${c.key}" style="--accent:${c.accent}">
<a class="pcover" href="${a.href}">${cover(c.key, `${c.name}: ${c.title}`)}</a>
<div class="pbody"><div class="pmeta"><span class="pill">${esc(c.kicker)}</span><span class="pprice">${esc(c.price)}</span></div>
<h3>${esc(c.name)}</h3><p class="muted">${esc(c.tagline)}</p>
${compact || !c.bullets?.length ? "" : `<ul class="pbul">${c.bullets.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>`}
<div class="pact"><a class="btn sm" href="${a.href}">${esc(a.label)}</a>${c.guide ? `<a class="small" href="/guides/${c.guide}">Guide →</a>` : ""}</div></div></article>`;
}

const storeBand = (src, h = `Everything paid lives on Whop`, p = `Checkout, billing, receipts and your member dashboard are all inside Whop. One account, cancel any time.`) =>
  `<section><div class="cta-band"><h2>${h}</h2><p>${p}</p><a class="btn" href="/go/whop?src=${src}">Visit the ${N} store</a> <a class="btn alt" href="/go/free?src=${src}">Join free</a></div></section>`;

/** Home page section: plans + freebies with their covers. */
export function homeProducts() {
  const plans = CAT.filter((c) => c.group === "plan" || c.group === "service");
  const free = CAT.filter((c) => c.group === "freebie");
  return `<section id="products"><h2 class="section-title">Products</h2><p class="section-sub">Start free. Upgrade on Whop when you want the leaks watched for you, or fixed for you.</p>
<div class="pgrid">${plans.map((c) => productCard(c, "home", { compact: true })).join("")}</div>
<h3 class="subhead">Free apps &amp; downloads</h3><div class="pgrid">${free.map((c) => productCard(c, "home", { compact: true })).join("")}</div>
<p style="margin-top:18px"><a class="btn alt" href="/products">All products</a> <a class="btn alt" href="/guides">Guides &amp; manuals</a> <a class="btn" href="/go/whop?src=home">Visit the store</a></p></section>`;
}

function guideNav(g) {
  return `<nav class="toc" aria-label="On this page"><b>On this page</b>${g.sections.map((s, i) => `<a href="#s${i + 1}">${esc(s.h.replace(/^\d+\.\s*/, ""))}</a>`).join("")}${g.faq?.length ? `<a href="#faq">Questions</a>` : ""}</nav>`;
}
async function guideBody(g, { standalone = true } = {}) {
  const c = byKey[g.product];
  let s = "";
  for (const [i, sec] of g.sections.entries()) {
    s += `<section class="gsec" id="${standalone ? "" : g.slug + "-"}s${i + 1}"><h2>${esc(sec.h)}</h2>${sec.body}`;
    if (sec.shot) s += `<figure>${await img(sec.shot, sec.caption)}<figcaption>${esc(sec.caption)}</figcaption></figure>`;
    s += `</section>`;
  }
  if (g.faq?.length) s += `<section class="gsec" id="${standalone ? "" : g.slug + "-"}faq"><h2>Questions</h2>${g.faq.map(([q, a]) => `<details open><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join("")}</section>`;
  if (standalone && c) {
    const a = action(c, "guide");
    s += `<aside class="card gprod noprint" style="--accent:${c.accent}">${cover(c.key, c.name)}<div><span class="pill">${esc(c.kicker)}</span><h3>${esc(c.name)} <span class="pprice">${esc(c.price)}</span></h3><p class="muted">${esc(c.tagline)}</p><a class="btn sm" href="${a.href}">${esc(a.label)}</a></div></aside>`;
  }
  return s;
}

export async function catalogPages({ downloads = [] } = {}) {
  const pages = [];
  const groups = [
    ["Memberships", "Join on Whop. Your dashboard lives inside Whop, along with billing and cancellation.", ["free", "pro", "agency"]],
    ["Done-for-you", "Prefer we fix it? Fixed price, scoped in writing first.", ["sprint"]],
    ["Free apps & downloads", "Run audits where you already work. Free, no account needed.", ["chrome", "wordpress", "shopify", "tools"]],
    ["Free audits", "Four 20-second audits on one engine. Pick your business model.", ["store-audit", "saas-audit", "pipeline-audit", "agency-audit"]],
  ];
  pages.push({
    slug: "products", title: `Products: plans, apps and free audits | ${N}`, description: `Every ${N} product: free audits, Chrome, WordPress and Shopify apps, Pro and Agency monitoring, and Fix Sprints.`,
    ogImage: "/promo/og-default-1200x630.jpg",
    body: `<div class="hero"><span class="pill">${CAT.length} products · start free</span><h1>Everything ${N} makes</h1><p class="lede">Free audits and apps to find the leaks, memberships that watch for new ones, and a service that fixes them for you.</p>
<p><a class="btn" href="/go/whop?src=products">Visit the store on Whop</a> <a class="btn alt" href="/downloads">Free downloads</a></p></div>
${groups.map(([h, sub, keys]) => `<section id="${h.toLowerCase().replace(/[^a-z]+/g, "-")}"><h2 class="section-title">${esc(h)}</h2><p class="section-sub">${esc(sub)}</p><div class="pgrid">${keys.map((k) => productCard(byKey[k], "products")).join("")}</div></section>`).join("\n")}
${storeBand("products")}`,
  });

  pages.push({
    slug: "tools", title: `Free leak tools | ${N}`, description: `${TOOLS.length} free tools and ${CALCS.length} calculators for stores, SaaS, sales teams and agencies. Most run entirely in your browser.`,
    ogImage: "/covers/tools-og.jpg",
    body: `<div class="hero"><span class="pill">Free · no signup</span><h1>Free leak tools</h1><p class="lede">Graders and CSV tools run in your browser, so nothing is uploaded unless you ask for an AI suggestion. <a href="/guides/free-tools">How to use them →</a></p></div>
<section><h2 class="section-title">Tools</h2><div class="grid">${TOOLS.map((t) => `<a class="card tile" href="/${t.slug}"><span class="pill">${esc(t.pill)}</span><h3>${esc(t.title)}</h3><p>${esc(t.lede)}</p><span class="go">Open →</span></a>`).join("")}</div></section>
<section><h2 class="section-title">Calculators</h2><div class="grid">${CALCS.map((t) => `<a class="card tile" href="/${t.slug}"><span class="pill">${esc(t.pill)}</span><h3>${esc(t.title)}</h3><p>${esc(t.lede)}</p><span class="go">Open →</span></a>`).join("")}</div></section>
<section><h2 class="section-title">Full audits</h2><div class="grid">${AUDITS.map((a) => `<a class="card tile" href="/${a.slug}"><span class="pill">${esc(a.pill)}</span><h3>${esc(a.h1 || a.title)}</h3><p>${esc(a.lede)}</p><span class="go">Run it →</span></a>`).join("")}</div></section>`,
  });

  const dl = Object.fromEntries(downloads.map((d) => [d.key, d]));
  const kb = (n) => `${Math.max(1, Math.round(n / 1024))} KB`;
  const pdfs = GUIDES.filter((g) => pdfExists(g.slug));
  pages.push({
    slug: "downloads", title: `Free downloads: Chrome, WordPress, Shopify & PDF guides | ${N}`, description: `Download the free ${N} Chrome extension and WordPress plugin, install the Shopify app, and get every user guide as a PDF.`,
    ogImage: "/promo/og-default-1200x630.jpg",
    body: `<div class="hero"><span class="pill">Free · no account needed</span><h1>Free downloads</h1><p class="lede">Find leaks from your browser, your WordPress dashboard or your Shopify admin. Paste a member API key any time to use your plan.</p></div>
<section class="dl" id="chrome"><div class="dlcover">${cover("chrome", "TightBucket for Chrome")}</div><div><span class="pill">Chrome extension</span><h2>${esc(brand.integrations.chrome)}</h2><p class="muted">${esc(byKey.chrome.tagline)}</p>
${dl.chrome ? `<p><a class="btn" href="/downloads/${dl.chrome.file}" download>Download for Chrome</a> <span class="small muted">v${dl.chrome.version} · ${kb(dl.chrome.bytes)} zip</span></p>` : ""}
<ol class="small"><li>Unzip the download.</li><li>Open <code>chrome://extensions</code> and turn on <b>Developer mode</b>.</li><li>Press <b>Load unpacked</b> and pick the folder.</li></ol><p class="small"><a href="/guides/chrome-extension">Full guide with screenshots →</a></p></div></section>
<section class="dl" id="wordpress"><div class="dlcover">${cover("wordpress", "TightBucket Leak Monitor for WordPress")}</div><div><span class="pill">WordPress plugin</span><h2>${esc(brand.integrations.wordpress)}</h2><p class="muted">${esc(byKey.wordpress.tagline)}</p>
${dl.wordpress ? `<p><a class="btn" href="/downloads/${dl.wordpress.file}" download>Download the plugin</a> <span class="small muted">v${dl.wordpress.version} · ${kb(dl.wordpress.bytes)} zip · WordPress 6.0+</span></p>` : ""}
<ol class="small"><li>In wp-admin open <b>Plugins → Add New → Upload Plugin</b>.</li><li>Choose the zip, <b>Install Now</b>, then <b>Activate</b>.</li><li>Open <b>Tools → ${N}</b> and run your free audit.</li></ol><p class="small"><a href="/guides/wordpress-plugin">Full guide with screenshots →</a></p></div></section>
<section class="dl" id="shopify"><div class="dlcover">${cover("shopify", "TightBucket for Shopify")}</div><div><span class="pill">Shopify app</span><h2>${esc(brand.integrations.shopify)}</h2><p class="muted">${esc(byKey.shopify.tagline)}</p>
<p><a class="btn" href="/go/shopify?src=downloads">Get it on Shopify</a> <a class="btn alt" href="/store-audit">Run the Store Leak Audit on the web</a></p><p class="small muted">The App Store listing is in review. Until it's live the button takes you to the same audit on the web.</p><p class="small"><a href="/guides/shopify-app">Guide →</a></p></div></section>
<section class="dl" id="tools"><div class="dlcover">${cover("tools", "Free leak tools")}</div><div><span class="pill">In your browser</span><h2>Free leak tools</h2><p class="muted">${esc(byKey.tools.tagline)}</p><p><a class="btn" href="/tools">Open the tools</a></p></div></section>
<section id="guides"><h2 class="section-title">User guides (PDF)</h2><p class="section-sub">Every guide uses real screenshots of the product. Read them online at <a href="/guides">/guides</a> or download them.</p>
<div class="pdfs">${pdfExists("manual") ? `<a class="card tile" href="/downloads/guides/manual.pdf" download><span class="pill">Complete</span><h3>${N} User Manual</h3><p>All ${GUIDES.length} guides in one PDF.</p><span class="go">Download PDF →</span></a>` : ""}${pdfs.map((g) => `<a class="card tile" href="/downloads/guides/${g.slug}.pdf" download><span class="pill">${g.minutes} min read</span><h3>${esc(g.title)}</h3><p>${esc(g.summary)}</p><span class="go">Download PDF →</span></a>`).join("")}</div></section>
<section id="brand"><h2 class="section-title">Brand assets</h2><p class="section-sub">For partners, press and affiliates.</p><p><a class="btn alt sm" href="/brand/logo.svg" download>Logo (SVG)</a> <a class="btn alt sm" href="/brand/logo-on-dark.svg" download>Logo on dark</a> <a class="btn alt sm" href="/brand/mark.svg" download>Mark</a> <a class="btn alt sm" href="/promo/launch-square-1080x1080.jpg" download>Square promo</a> <a class="btn alt sm" href="/promo/linkedin-banner-1584x396.jpg" download>LinkedIn banner</a></p></section>
${storeBand("downloads", "Want the leaks watched for you?", "Pro re-checks five sites every week and emails you only when something breaks. Join on Whop.")}`,
  });

  pages.push({
    slug: "guides", title: `Guides & manuals | ${N}`, description: `Step-by-step ${N} guides with real screenshots: audits, the member dashboard, white-label, Chrome, WordPress and Shopify.`,
    ogImage: "/promo/og-default-1200x630.jpg",
    body: `<div class="hero"><span class="pill">Help centre</span><h1>Guides &amp; manuals</h1><p class="lede">Short, step-by-step guides with real screenshots.${pdfExists("manual") ? ` <a href="/downloads/guides/manual.pdf" download>Download the complete user manual (PDF)</a>.` : ""}</p></div>
<section><div class="pgrid">${(await Promise.all(GUIDES.map(async (g) => {
      const c = byKey[g.product];
      return `<a class="card pcard tile" href="/guides/${g.slug}" style="--accent:${c?.accent || brand.colors.brand}"><span class="pcover">${await img(g.sections.find((s) => s.shot)?.shot || "home", "", "gthumb")}</span><div class="pbody"><div class="pmeta"><span class="pill">${esc(c?.name || N)}</span><span class="small muted">${g.minutes} min</span></div><h3>${esc(g.title)}</h3><p class="muted">${esc(g.summary)}</p></div></a>`;
    }))).join("")}</div></section>
<section><div class="card"><h2 style="margin-top:0">Still stuck?</h2><p>Email <a href="mailto:${esc(SITE.contact)}">${esc(SITE.contact)}</a>. Members can also message us from the Whop dashboard. Billing questions: manage your plan at <a href="https://whop.com/@me/settings/memberships" rel="noopener">whop.com → Memberships</a>.</p></div></section>`,
  });

  for (const g of GUIDES) {
    const c = byKey[g.product];
    pages.push({
      slug: `guides/${g.slug}`, title: `${g.title} | ${N} guide`, description: g.summary, ogImage: `/covers/${g.product}-og.jpg`,
      faq: g.faq,
      body: `<article class="guide"><p class="crumbs noprint"><a href="/guides">Guides</a> / ${esc(c?.name || "")}</p><h1>${esc(g.title)}</h1><p class="lede">${esc(g.summary)}</p>
<p class="gmeta noprint"><span>${g.minutes} min read</span>${pdfExists(g.slug) ? ` · <a href="/downloads/guides/${g.slug}.pdf" download>Download PDF</a>` : ""} · <a href="/guides">All guides</a></p>
<div class="glayout">${guideNav(g)}<div class="gmain">${await guideBody(g)}</div></div></article>`,
    });
  }

  // Combined manual: the source page for the complete PDF (scripts/guides-pdf.mjs). Indexed=no; the guides are the canonical pages.
  let manual = `<article class="guide manual"><div class="mcover"><img src="/promo/whop-store-banner-1920x1080.jpg" alt="" width="1920" height="1080"><h1>${N} User Manual</h1><p class="lede">${GUIDES.length} guides · real screenshots · ${new Date().toISOString().slice(0, 7)}</p></div>
<nav class="toc mtoc"><b>Contents</b>${GUIDES.map((g, i) => `<a href="#${g.slug}">${i + 1}. ${esc(g.title)}</a>`).join("")}</nav>`;
  for (const [i, g] of GUIDES.entries()) manual += `<div class="mchap" id="${g.slug}"><p class="pill">Guide ${i + 1}</p><h1>${esc(g.title)}</h1><p class="lede">${esc(g.summary)}</p>${await guideBody(g, { standalone: false })}</div>`;
  pages.push({ slug: "guides/manual", title: `${N} User Manual`, description: `All ${N} user guides in one document.`, ogImage: "/promo/og-default-1200x630.jpg", noindex: true, body: manual + "</article>" });
  return pages;
}
export { GUIDES, guideBySlug };
