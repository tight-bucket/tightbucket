// Page definitions for the static site. `node scripts/build-web.mjs` renders these to /dist.
// Voice rules: docs/BRAND.md. Every claim maps to a real check the engine runs.
import { readFileSync } from "node:fs";
import { brand } from "../../brand/index.mjs";

// The public contact address must receive mail. Until SITE_URL is on the brand domain, @brand.domain addresses
// don't resolve, so CONTACT_FALLBACK (a real inbox, set as a GitHub Actions variable) is shown instead.
const CONTACT = (() => {
  const configured = process.env.CONTACT_EMAIL || brand.legal.contactEmail || `hello@${brand.domain}`;
  let host = "";
  let site = process.env.SITE_URL || "";
  if (!site) try { site = readFileSync(new URL("../../worker/wrangler.toml", import.meta.url), "utf8").match(/^SITE_URL\s*=\s*"([^"]+)"/m)?.[1] || ""; } catch { /* no toml */ }
  try { host = new URL(site).hostname; } catch { /* unset */ }
  const live = host === brand.domain || host.endsWith(`.${brand.domain}`);
  if (live || !configured.toLowerCase().endsWith(`@${brand.domain}`)) return configured;
  if (process.env.CONTACT_FALLBACK) return process.env.CONTACT_FALLBACK;
  if (host) console.warn(`! contact address ${configured} can't receive mail until ${brand.domain} is live: set CONTACT_FALLBACK`);
  return configured;
})();
// The address the crawler names in its user agent (worker/src/audit/fetchPage.ts: +SITE_URL/bot).
const SITE_BASE = (process.env.SITE_URL || (() => { try { return readFileSync(new URL("../../worker/wrangler.toml", import.meta.url), "utf8").match(/^SITE_URL\s*=\s*"([^"]+)"/m)?.[1] || ""; } catch { return ""; } })() || `https://${brand.domain}`).replace(/\/$/, "");
// Measured precision of each check (scripts/precision → worker/src/audit/precision.json), shown on /methodology.
const PRECISION = (() => { try { return JSON.parse(readFileSync(new URL("../../worker/src/audit/precision.json", import.meta.url), "utf8")); } catch { return null; } })();
const CHECK_LABEL = {
  "email.dmarc": "DMARC policy", "email.spf": "SPF record", "seo.title_meta": "Title and meta description", "social.og_image": "Social share preview",
  "mobile.viewport": "Mobile viewport tag", "seo.structured_data": "Structured data (homepage)", "img.alt": "Image alt text",
  "ecom.product_schema": "Product structured data", "ecom.returns": "Returns window stated", "ecom.shipping_clarity": "Shipping cost/time shown",
  "ecom.reviews": "Reviews on the product page", "ecom.payment_trust": "Express payments shown", "ecom.atc_cta": "Add-to-cart button",
};
const precisionSection = () => {
  if (!PRECISION) return "";
  const pct = (v) => (v == null ? "n/a" : `${Math.round(v * 100)}%`);
  const status = { proven: "Proven", "too-few-cases": "Too few cases yet", "below-bar": "Below the bar" };
  const rows = Object.entries(PRECISION.checks).map(([id, c]) =>
    `<tr><td>${CHECK_LABEL[id] || id}</td><td>${c.full.judged}</td><td>${c.full.correct}</td><td>${pct(c.full.precision)}</td><td>${status[c.status] || c.status}</td></tr>`).join("");
  const WHY = {
    "ecom.shipping_clarity": "Shipping cost/time: some stores add their shipping banner with a script after the page loads, which a plain fetch can't see (3 of 30 in this sample). Until we re-check those pages in a real browser, this finding never opens an email.",
    "ecom.atc_cta": "Add-to-cart: almost every store passes, so 4 failures are too few to measure.",
    "ecom.payment_trust": "Express payments: almost every store passes, so 5 failures are too few to measure.",
    "img.alt": "Alt text: 18 failures so far; we report it, but it's low priority and needs more cases.",
    "mobile.viewport": "Viewport: nearly every store has one.",
  };
  const notes = Object.entries(PRECISION.checks).filter(([, c]) => c.status !== "proven").map(([id]) => WHY[id] ? `<li>${WHY[id]}</li>` : "").join("");
  return `<h2 id="precision">How often we're right</h2>
<p>A finding that says something is missing is a claim about your business, so we measure how often each claim is true. On ${PRECISION.date} we audited ${PRECISION.sample.audited} randomly drawn Shopify stores (${PRECISION.sample.withProductPage} with a product page reached). ${PRECISION.method}</p>
<p>A check counts as proven when at least ${Math.round(PRECISION.bar * 100)}% of at least ${PRECISION.minCases} judged failures were confirmed. Only proven checks can open an email from us. Checks for SaaS, sales-team and agency sites have not been measured this way yet: their findings still show the evidence, but they never open an email.</p>
<table><thead><tr><th>Check</th><th>Failures judged</th><th>Confirmed</th><th>Precision</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table>
${notes ? `<ul class="small">${notes}</ul>` : ""}
<h3>When we say nothing</h3><ul><li>Pages longer than we read (big storefronts pass 400 KB): we never report something as missing from a page we didn't read in full.</li><li>Pages not in English: our wording checks only report absence on English pages.</li><li>DNS lookups that fail: a failed lookup is not a missing record.</li><li>Ambiguous evidence (a "Guarantee" link, alt text at 75-79%): no finding.</li></ul>`;
};

export const SITE = {
  brand: brand.name,
  domain: brand.domain,
  tagline: brand.tagline,
  promise: brand.promise,
  contact: CONTACT,
  whopFree: "/go/free?src=site",
  whopPro: "/go/pro?src=site",
  whopAgency: "/go/agency?src=site",
  whopSprint: "/go/sprint?src=site",
};
const P = brand.products;

const auditForm = (module, cta = "Check my bucket") => `
<form class="audit-form" autocomplete="off" action="/api/audit" method="post">
  <input name="url" type="text" inputmode="url" autocapitalize="off" spellcheck="false" placeholder="yourwebsite.com" required aria-label="Website address">
  <input type="hidden" name="module" value="${module}">
  <input class="hp" name="hp" tabindex="-1" autocomplete="off" aria-hidden="true">
  <button class="btn" type="submit">${cta}</button>
  <div class="status" aria-live="polite">Free · no signup · about 20 seconds</div>
</form>`;

const checklist = (items) => `<div class="grid">${items.map(([t, d]) => `<div class="card"><h3 style="margin-top:0">${t}</h3><p class="muted" style="margin:0">${d}</p></div>`).join("")}</div>`;
const faqBlock = (faq) => faq?.length ? `<section><h2 class="section-title">Questions</h2>${faq.map(([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`).join("")}</section>` : "";
const upsell = `<section><div class="cta-band"><h2>Keep the leaks from coming back</h2>
<p>Sites change every week. TightBucket re-checks yours on a schedule and emails you only when something breaks.</p>
<a class="btn" href="${SITE.whopFree}">Monitor one site free</a> <a class="btn alt" href="/pricing">See plans</a></div></section>`;

const AUDITS = [
  {
    slug: "store-audit", module: "ecom", pill: brand.modules.ecom.audit,
    title: `Free Store Leak Audit: find what's costing your store sales | ${brand.name}`,
    h1: "Find the leaks costing your store sales",
    lede: "Mobile speed, shipping and returns clarity, reviews, express checkout and product schema, checked in 20 seconds. Works on Shopify, WooCommerce and any public store.",
    checks: [["Mobile speed", "Google PageSpeed mobile score and Largest Contentful Paint, the numbers Google uses."], ["Shipping & returns", "Are shipping cost, delivery time and your returns window visible near the price?"], ["Reviews & ratings", "Review apps, star counts and AggregateRating schema."], ["Express checkout", "Shop Pay, Apple Pay, PayPal and pay-later options shown on product pages."], ["Product schema", "Product and Offer JSON-LD for rich results and free Google Shopping listings."], ["Add-to-cart clarity", "One clear, high-contrast button on the product page."]],
    faq: [["Do you need access to my store?", "No. We read public pages and DNS, the same way a shopper's browser does."], ["Is it really free?", "Yes. Five audits a day with no signup, and monitoring is free for one store."], ["Does it work for non-Shopify stores?", "Yes, it works on any public store URL. We detect the platform automatically."], ["Will it slow my store down?", "No. We fetch at most three pages, once, identified as TightBucketBot."]],
  },
  {
    slug: "saas-audit", module: "saas", pill: brand.modules.saas.audit,
    title: `Free SaaS Signup & Pricing Leak Audit | ${brand.name}`,
    h1: "Find where your SaaS loses signups",
    lede: "We check your pricing page, signup form, SSO, trial messaging and speed: the usual places self-serve buyers quietly drop off.",
    checks: [["Public pricing", "Can a buyer see a price without talking to sales?"], ["Plan clarity", "Two to four plans, an annual option and one highlighted plan."], ["Signup friction", "The field count on your real signup form (we follow the link)."], ["One-click SSO", "Is 'Continue with Google / Microsoft' there?"], ["Low-risk start", "Free plan, trial or no-card messaging near the CTA."], ["Speed & docs", "Mobile speed, and whether docs and help are easy to find."]],
    faq: [["You followed my signup link?", "Yes, one hop to your signup page (even on app.yourcompany.com) to count the real form fields."], ["Will this create an account on my product?", "Never. We only read the page and never submit anything."]],
  },
  {
    slug: "pipeline-audit", module: "sales", pill: brand.modules.sales.audit,
    title: `Free Pipeline Leak Audit: demo form, booking & email deliverability | ${brand.name}`,
    h1: "Find where inbound demos leak out of your pipeline",
    lede: "Demo-form length, instant booking, response-time promise and proof near the form, plus SPF, DKIM and DMARC for every email your reps send.",
    checks: [["Demo path", "Is 'Book a demo' obvious from the homepage?"], ["Demo form length", "How many fields your demo or contact form asks for."], ["Instant booking", "Does a calendar (Calendly, Chili Piper, HubSpot Meetings) open after submit?"], ["Deliverability", "SPF, DMARC policy and DKIM on common selectors."], ["Response promise", "Do you tell prospects when they'll hear back?"], ["Proof near CTA", "Customer logos or quotes beside the form."]],
    faq: [["Why check DMARC in a pipeline audit?", "Since 2024, Gmail and Yahoo require SPF, DKIM and DMARC from bulk senders. Without them, rep emails quietly land in spam."], ["Can I check just DNS?", "Yes. Use the free DMARC checker."]],
  },
  {
    slug: "agency-audit", module: "agency", pill: brand.modules.agency.audit,
    title: `Free Agency Proof Audit: does your site win clients? | ${brand.name}`,
    h1: "Does your agency site win clients, or lose them?",
    lede: "Niche clarity, case studies, quantified results, testimonials and a low-friction next step. Then run the same report on your prospects, white-labelled on the Agency plan.",
    checks: [["Clear niche", "Do you name who you serve in the headline?"], ["Case studies", "Are they linked from the navigation?"], ["Numbers, not adjectives", "% / $ / x results on the page."], ["Testimonials & reviews", "Named quotes and Clutch or Google ratings."], ["Next step", "A specific offer beyond 'contact us'."], ["Email auth", "SPF and DMARC, which your outreach depends on."]],
    faq: [["Can I put my logo on client reports?", "Yes. The Agency plan white-labels every report and monitors up to 25 client sites."], ["Is there a partner program?", "Yes: 30% recurring commission, tracked and paid by Whop. See Partners."]],
  },
];

const TOOLS = [
  { slug: "dmarc-checker", pill: "Free tool · Sales", title: "Free DMARC, SPF & DKIM Checker", h1: "Will your emails land in the inbox?", lede: "Grade your domain's SPF, DMARC and DKIM in seconds. Gmail and Yahoo now require all three from bulk senders.",
    body: `<form id="dmarc-form" class="tool"><input name="domain" placeholder="yourcompany.com" required style="flex:1 1 280px"><button class="btn">Check domain</button></form><div id="result" class="card" style="margin-top:18px">Results appear here.</div>`, scripts: [] },
  { slug: "shopify-speed-test", pill: "Free tool · E-commerce", title: "Free Shopify Speed Test (with app scan)", h1: "How fast is your store on mobile, and which apps slow it down?", lede: "Google PageSpeed mobile score plus an inventory of the third-party apps and scripts loading on your storefront.",
    body: `<form id="speed-form" class="tool"><input name="url" placeholder="yourstore.com" required style="flex:1 1 280px"><button class="btn">Test speed</button></form><div id="result" class="card" style="margin-top:18px">Results appear here.</div>`, scripts: [] },
  { slug: "pricing-page-grader", pill: "Free tool · SaaS", title: "Pricing Page Grader (free, private)", h1: "Grade your pricing page in 10 seconds", lede: "Paste your pricing page text. It's scored in your browser, so nothing is uploaded unless you ask for AI suggestions.",
    body: `<form id="pricing-form"><textarea name="text" placeholder="Paste the text of your pricing page…" required></textarea><p><button class="btn">Grade it</button></p></form><div id="result"></div><div id="ai-box" hidden class="card"><button class="btn alt" id="ai-btn" data-kind="pricing_copy" type="button">Suggest improvements (AI)</button><pre id="ai-out" style="white-space:pre-wrap"></pre></div>`, scripts: ["graders.js"] },
  { slug: "demo-form-grader", pill: "Free tool · Sales", title: "Demo Form Grader", h1: "Is your demo form costing you meetings?", lede: "Tick the fields on your form. We'll tell you what to cut, what to enrich automatically and what to add after submit.",
    body: `<form id="demo-form" class="card"><div id="demo-fields"></div><hr><label class="chk"><input type="checkbox" name="phone"> Phone is required</label><label class="chk"><input type="checkbox" name="booking"> Calendar opens right after submit</label><label class="chk"><input type="checkbox" name="promise"> We state a response time</label><label class="chk"><input type="checkbox" name="proof"> Logos/quote beside the form</label><p><button class="btn">Grade my form</button></p></form><div id="result"></div>`, scripts: ["graders.js"] },
  { slug: "cold-email-grader", pill: "Free tool · Sales/Agencies", title: "Cold Email Grader (free, private)", h1: "Grade your cold email before you hit send", lede: "Length, spam triggers, you-vs-I focus, links, CTA friction and leftover merge tags, scored instantly in your browser.",
    body: `<form id="cold-email-form"><input name="subject" placeholder="Subject line" style="width:100%;margin-bottom:10px"><textarea name="body" placeholder="Paste your email body…" required></textarea><p><button class="btn">Grade email</button></p></form><div id="result"></div><div id="ai-box" hidden class="card"><button class="btn alt" id="ai-btn" data-kind="cold_email" type="button">Rewrite it for me (AI)</button><pre id="ai-out" style="white-space:pre-wrap"></pre></div>`, scripts: ["graders.js"] },
  { slug: "churn-risk-scorer", pill: "Free tool · SaaS", title: "Churn Risk Scorer (CSV, private, free)", h1: "Which customers are about to churn?", lede: "Drop a CSV export. We score every account in your browser. The file never leaves your computer.",
    body: `<form id="churn-form" class="card"><p class="muted">Columns used if present: <code>last_login_days, seats_used, seats_paid, tickets_30d, nps, days_to_renewal</code>. Others are kept.</p><input type="file" name="file" accept=".csv,text/csv"><p class="muted">…or paste CSV:</p><textarea name="paste" placeholder="customer,last_login_days,seats_used,seats_paid,tickets_30d,nps&#10;Acme,21,3,10,4,6"></textarea><p><button class="btn">Score accounts</button></p></form><div id="result"></div>`, scripts: ["csv.js"] },
  { slug: "lead-list-prioritiser", pill: "Free tool · Sales/Agencies", title: "Lead List Prioritiser (CSV, private, free)", h1: "Sort your lead list by who to call first", lede: "Scores seniority, company-size fit, ICP keywords and signals. Runs in your browser; download the ranked CSV.",
    body: `<form id="leads-form" class="card"><div class="calc"><div><label>Min employees</label><input name="min" value="10"></div><div><label>Max employees</label><input name="max" value="500"></div><div><label>ICP keywords (comma-separated)</label><input name="keywords" placeholder="saas, b2b, shopify"></div></div><p><input type="file" name="file" accept=".csv,text/csv"></p><textarea name="paste" placeholder="name,title,company,employees,industry,hiring&#10;Sam,VP Sales,Acme,120,SaaS,yes"></textarea><p><button class="btn">Prioritise</button></p></form><div id="result"></div>`, scripts: ["csv.js"] },
];

const num = (name, label, value) => `<div><label for="${name}">${label}</label><input id="${name}" name="${name}" type="number" step="any" min="0"${/%/.test(label) ? ' max="100"' : ""} inputmode="decimal" value="${value}"></div>`;
const CALCS = [
  { slug: "cart-abandonment-calculator", pill: "Calculator · E-commerce", title: "Cart Abandonment Revenue Calculator", h1: "How much revenue is sitting in abandoned carts?", lede: "Plug in your numbers to see monthly revenue lost, and what a small checkout improvement is worth.",
    body: `<form id="calc-cart" class="card calc">${num("sessions", "Monthly sessions", 20000)}${num("atcRate", "Add-to-cart rate %", 6)}${num("checkoutRate", "Cart → order %", 30)}${num("aov", "Average order value $", 60)}${num("improvement", "Recover % of abandoners", 10)}</form><div id="result" class="card" style="margin-top:16px"></div>` },
  { slug: "saas-churn-calculator", pill: "Calculator · SaaS", title: "SaaS Churn Cost Calculator", h1: "What is churn really costing you?", lede: "See revenue lost over 12 months, LTV, and what cutting churn by one point is worth.",
    body: `<form id="calc-churn" class="card calc">${num("customers", "Customers", 400)}${num("arpa", "Avg revenue / account / month $", 80)}${num("churnPct", "Monthly churn %", 4)}${num("reduceBy", "Reduce churn by (pts)", 1)}</form><div id="result" class="card" style="margin-top:16px"></div>` },
  { slug: "pipeline-velocity-calculator", pill: "Calculator · Sales", title: "Pipeline Velocity Calculator", h1: "How fast does your pipeline make money?", lede: "Opportunities × win rate × deal size ÷ cycle length, plus what fixing demo-form leaks adds.",
    body: `<form id="calc-velocity" class="card calc">${num("opps", "Open opportunities", 60)}${num("winRate", "Win rate %", 20)}${num("dealSize", "Avg deal size $", 12000)}${num("cycleDays", "Sales cycle (days)", 45)}${num("liftPct", "More opps from fixing leaks %", 10)}</form><div id="result" class="card" style="margin-top:16px"></div>` },
];

const tiles = (items, go = "Open") => `<div class="grid">${items.map((p) => `<a class="card tile" href="/${p.slug}"><span class="pill">${p.pill}</span><h3>${p.h1}</h3><p>${p.lede.split(". ")[0].replace(/\.$/, "")}.</p><span class="go">${go} →</span></a>`).join("")}</div>`;

const heroPreview = `<div class="preview" aria-label="Example report">
<div class="row"><span class="small" style="color:#94A3B8">Example: yourstore.com · Store Leak Audit</span><span class="band band-leaky">Leaky</span></div>
<div class="num" style="margin-top:10px">62<small>/100</small></div>
<div class="small" style="color:#94A3B8">${brand.scoreName}</div>
<ul>
<li><span class="x">✗</span><span><b>Shipping cost hidden</b>: not mentioned within the product page's first screen</span></li>
<li><span class="x">✗</span><span><b>Mobile LCP 4.8s</b>: Google's "good" threshold is 2.5s</span></li>
<li><span class="x">✗</span><span><b>No DMARC record</b>: order emails can be spoofed or land in spam</span></li>
<li><span class="ok">✓</span><span><b>Reviews visible</b>: 4.7★ from 312 reviews, schema present</span></li>
</ul></div>`;

const bandsRow = brand.scoreBands.map((b) => `<span class="band band-${b.label.split(" ")[0].toLowerCase()}">${b.min}+ ${b.label}</span>`).join(" ");

export const PAGES = [
  {
    slug: "", kind: "hub", og: "home", title: `${brand.name}: free website leak audits for stores, SaaS, sales teams & agencies`,
    description: brand.promise,
    body: `<div class="hero-split"><div><span class="pill">Free · no signup · evidence for every finding</span>
<h1>Stop pouring traffic into a <em>leaky bucket</em></h1>
<p class="lede">You pay to get visitors, then lose them to slow pages, confusing pricing, long forms and emails stuck in spam. ${brand.name} finds those leaks in 20 seconds and shows you which one to plug first.</p>
<form class="audit-form" autocomplete="off" action="/api/audit" method="post"><input name="url" type="text" inputmode="url" autocapitalize="off" spellcheck="false" placeholder="yourwebsite.com" required aria-label="Website address">
<select name="module" aria-label="What kind of site?"><option value="ecom">Online store</option><option value="saas" selected>SaaS product</option><option value="sales">B2B sales team</option><option value="agency">Agency</option></select>
<input class="hp" name="hp" tabindex="-1" autocomplete="off" aria-hidden="true"><button class="btn" type="submit">Check my bucket</button><div class="status" aria-live="polite">About 20 seconds. You'll get a shareable report.</div></form></div>
${heroPreview}</div>
<section><h2 class="section-title">Sound familiar?</h2><p class="section-sub">The leak is rarely the thing you are looking at. It is the moment a ready buyer quietly gives up.</p><div class="grid">
<div class="card feel-card"><span class="pill">Online stores</span><p class="before">The ads are working, the carts fill up, and then nothing. You check the store on your own phone and cannot see why.</p><p class="after"><b>With ${brand.name}:</b> a slow product page, a hidden shipping cost, a missing express button: named, measured and ranked, with the fix.</p></div>
<div class="card feel-card"><span class="pill">SaaS</span><p class="before">Trials stall at the sign-up form, and the team argues about the pricing page in every meeting.</p><p class="after"><b>With ${brand.name}:</b> evidence instead of opinions: which field, which plan name, which second of load time loses people.</p></div>
<div class="card feel-card"><span class="pill">B2B sales teams</span><p class="before">Your reps send good emails that land in spam, and the demo form asks for nine fields before anyone can talk to you.</p><p class="after"><b>With ${brand.name}:</b> SPF, DKIM and DMARC graded, the form trimmed to what matters, and buyers reaching a person sooner.</p></div>
<div class="card feel-card"><span class="pill">Agencies</span><p class="before">You know your work is good. The prospect's site does not show it, and your proposal sounds like everyone else's.</p><p class="after"><b>With ${brand.name}:</b> open the call with three real findings on their site, under your own logo.</p></div>
</div></section>
<section><h2 class="section-title">Four audits, one engine</h2><p class="section-sub">Each audit runs the shared speed, SEO, trust and email checks plus the ones that matter for your business model.</p>${tiles(AUDITS, "Run this audit")}</section>
<section><h2 class="section-title">How it works</h2><div class="steps">
<div class="card"><h3>We read what buyers see</h3><p class="muted">Your public pages, Google PageSpeed (mobile) and your DNS. No login, no install, no access needed.</p></div>
<div class="card"><h3>Every finding shows its evidence</h3><p class="muted">The field list, the DNS record, the PageSpeed number. If we're wrong, you can see why.</p></div>
<div class="card"><h3>You get the fix, in order</h3><p class="muted">A ${brand.scoreName} out of 100 and the leaks ranked by impact, each with a one-line fix.</p></div></div>
<p class="small muted" style="margin-top:14px">${bandsRow} · <a href="/methodology">How scoring works</a></p></section>
<section><h2 class="section-title">Free tools</h2><p class="section-sub">Graders and CSV tools run in your browser, so nothing is uploaded unless you ask for an AI suggestion.</p>${tiles(TOOLS, "Use free")}</section>
<section><h2 class="section-title">Calculators</h2><p class="section-sub">Put a dollar figure on the leak before you fix it.</p>${tiles(CALCS, "Calculate")}</section>
${upsell}`,
    jsonLd: { "@type": "Organization" },
  },
  ...AUDITS.map((a) => ({
    slug: a.slug, kind: "audit", og: a.slug, ogKicker: `Free ${a.pill}`, title: a.title, description: a.lede, faq: a.faq,
    body: `<div class="hero"><span class="pill">${a.pill}</span><h1>${a.h1}</h1><p class="lede">${a.lede}</p>${auditForm(a.module)}</div>
<section><h2 class="section-title">What we check</h2><p class="section-sub">Plus the shared checks every audit runs: mobile speed, page weight, title and meta, mobile viewport, HTTPS, structured data, image alt text and social preview.</p>${checklist(a.checks)}</section>${faqBlock(a.faq)}${upsell}`,
    jsonLd: { "@type": "WebApplication", applicationCategory: "BusinessApplication" },
  })),
  ...TOOLS.map((t) => ({
    slug: t.slug, kind: "tool", og: t.slug, ogKicker: t.pill, title: `${t.title} | ${brand.name}`, description: t.lede, scripts: t.scripts,
    body: `<div class="hero"><span class="pill">${t.pill}</span><h1>${t.h1}</h1><p class="lede">${t.lede}</p></div><div style="max-width:820px;margin:0 auto">${t.body}</div>${upsell}`,
    jsonLd: { "@type": "WebApplication", applicationCategory: "BusinessApplication" },
  })),
  ...CALCS.map((c) => ({
    slug: c.slug, kind: "calc", og: c.slug, ogKicker: c.pill, title: `${c.title} | ${brand.name}`, description: c.lede, scripts: ["calculators.js"],
    body: `<div class="hero"><span class="pill">${c.pill}</span><h1>${c.h1}</h1><p class="lede">${c.lede}</p></div><div style="max-width:820px;margin:0 auto">${c.body}</div>${upsell}`,
    jsonLd: { "@type": "WebApplication", applicationCategory: "BusinessApplication" },
  })),
  {
    slug: "pricing", kind: "static", og: "pricing", ogKicker: "Pricing", title: `Pricing | ${brand.name}`, description: "Free forever for one site. Pro for growing teams, Agency for white-label client reporting, and fixed-price Fix Sprints.",
    faq: [["How does billing work?", "Checkout, invoices, sales tax and cancellations are handled by Whop, our payment provider. Cancel anytime from your Whop account and keep access until the end of the period."], ["Do I need a card for Free?", "No."], ["What's a Fix Sprint?", "We implement the top fixes from your report. You approve a fixed scope and price before paying, and you get a before/after report when we're done."], ["Can I switch plans?", "Yes, upgrade or downgrade anytime in Whop. Changes take effect immediately."], ["Do you offer refunds?", "Monthly plans can be cancelled anytime. If something's broken and we can't fix it, email us within 14 days of a charge and we'll refund it."]],
    body: `<div class="hero"><h1>Simple pricing</h1><p class="lede">Start free. Upgrade when monitoring pays for itself, which usually takes one fixed leak.</p></div>
<div class="grid">
 <div class="card price"><span class="pill">Free</span><h3>${P.free.name}</h3><div class="amt">$0</div><p class="feel">See where your site loses money, in the time it takes to make tea.</p><p class="muted small">${P.free.blurb}</p><ul><li>5 instant audits a day</li><li>1 monitored site, re-checked monthly</li><li>Email alert when your score drops</li><li>All free tools and calculators</li></ul><a class="btn alt" href="${SITE.whopFree}">Start free</a></div>
 <div class="card price hot"><span class="pill">Most popular</span><h3>${P.pro.name}</h3><div class="amt">$39<small>/mo</small></div><p class="feel">Know about the leak on Monday. Fix it by Tuesday.</p><p class="muted small">${P.pro.blurb}</p><ul><li>5 monitored sites, weekly</li><li>Competitor tracking</li><li>500 audits a month, history, CSV export</li><li>API key for WordPress, Chrome and your own tools</li></ul><a class="btn" href="${SITE.whopPro}">Go Pro</a></div>
 <div class="card price"><span class="pill">Agencies</span><h3>${P.agency.name}</h3><div class="amt">$149<small>/mo</small></div><p class="feel">Walk into every client meeting with proof, under your own name.</p><p class="muted small">${P.agency.blurb}</p><ul><li>25 client sites, weekly</li><li>White-label reports with your logo and colours</li><li>Prospect audits for sales calls</li><li>Everything in Pro</li></ul><a class="btn alt" href="${SITE.whopAgency}">Start Agency</a></div>
 <div class="card price"><span class="pill leak">Done for you</span><h3>${P.sprint.name}</h3><div class="amt">$300<small>+</small></div><p class="feel">The leaks your audit found, closed this week by someone else.</p><p class="muted small">${P.sprint.blurb}</p><ul><li>We implement your top fixes</li><li>Fixed scope and price, agreed first</li><li>Before/after report</li></ul><a class="btn alt" href="${SITE.whopSprint}">Book a sprint</a></div>
</div><p class="muted" style="text-align:center;margin-top:16px" hidden>Referred by <b data-ref></b>? Enter their code in the app for bonus monitors.</p>`,
    jsonLd: { "@type": "Product", name: P.pro.name, brand: { "@type": "Brand", name: brand.name }, offers: { "@type": "Offer", price: "39", priceCurrency: "USD" } },
  },
  {
    slug: "partners", kind: "static", og: "partners", ogKicker: "Partners", title: `Partners: earn 30% recurring | ${brand.name}`, description: "Agencies, newsletters and tool makers: earn 30% recurring commission, white-label our reports, or embed our audits.",
    body: `<div class="hero"><span class="pill">Partners</span><h1>Help people plug their leaks, and get paid for it</h1><p class="lede">Three ways to work together. All free to join.</p></div>
${checklist([["Affiliates: 30% recurring", "Join our Whop affiliate program. Whop tracks every referral and pays out automatically, for as long as your referral stays subscribed."], ["Agencies: white-label or refer", "On the Agency plan your logo goes on every report, so you can use it to open sales conversations. Or refer clients to a Fix Sprint and earn commission."], ["Embed & integrate", "Free WordPress plugin, Chrome extension and an API for Pro members. Run a newsletter? Ask for a co-branded benchmark for your audience."]])}
<section><div class="cta-band"><h2>Ready?</h2><p>Join free, then switch on affiliate links from your Whop dashboard.</p><a class="btn" href="${SITE.whopFree}">Join on Whop</a> <a class="btn alt" href="mailto:${CONTACT}?subject=Partnership">Email us</a></div></section>`,
  },
  {
    slug: "benchmarks", kind: "static", og: "benchmarks", ogKicker: "Benchmarks", title: `Benchmarks: the most common website leaks | ${brand.name}`, description: "Monthly benchmarks from our automated audits: the most common leaks for stores, SaaS, sales teams and agencies.",
    body: `<div class="hero"><span class="pill">Benchmarks</span><h1>The most common leaks, by industry</h1><p class="lede">Each month we publish anonymised stats from our audits: which checks fail most for stores, SaaS, sales teams and agencies.</p></div><div class="card prose">Reports appear at <code>/p/state-of-…</code> once an audience has at least 30 audits that month. <a href="/p/sitemap.xml">All published reports</a>. Journalists and newsletter writers: <a href="mailto:${CONTACT}?subject=Benchmark%20data">ask for the raw numbers</a>.</div>`,
  },
  {
    slug: "methodology", kind: "static", og: "methodology", ogKicker: "Open methodology", title: `Methodology: how the ${brand.scoreName} works | ${brand.name}`, description: "How our audits work: public pages, Google PageSpeed and DNS. What we check, how it's weighted, and what we can't see.",
    body: `<div class="card prose"><h1>How the ${brand.scoreName} works</h1>
<p>We fetch your homepage, plus up to two relevant subpages such as pricing, signup, demo or a product page, the way a browser would, identified as <code>${brand.botName}</code>. We call Google PageSpeed Insights (mobile) for speed metrics, and query public DNS over HTTPS for SPF, DMARC and DKIM on common selectors.</p>
<h2>Scoring</h2><p>Each check has a weight between 2 and 14. Your score is the weighted share of the applicable checks you pass, from 0 to 100. Checks we can't evaluate (for example, no signup page found) are left out, not counted as fails.</p>
<p>${bandsRow}</p>
<h2>Open checks</h2><p>The full list of checks and weights is generated from the code that scores your site, and published as open source. Each report records the checks version it ran under.</p>
${precisionSection()}
<h2>Limits</h2><ul><li>Heuristics can be wrong. Every finding shows its evidence so you can check us.</li><li>We don't log in, submit forms or run your checkout.</li><li>DKIM can exist under custom selectors we don't probe.</li><li>PageSpeed scores vary run to run by a few points; we show Google's number as-is.</li></ul></div>`,
  },
  {
    slug: "bot", kind: "static", title: `${brand.botName}`, description: `About ${brand.botName}, our audit crawler.`,
    body: `<div class="card prose"><h1>${brand.botName}</h1>
<p>${brand.botName} reads public web pages in two situations, and identifies itself every time with the user agent <code>Mozilla/5.0 (compatible; ${brand.botName}/1.0; +${SITE_BASE}/bot)</code>.</p>
<h2>1. Audits</h2><p>When someone requests an audit of your site, or the site's owner monitors it: at most three pages per audit.</p>
<h2>2. Store research</h2><p>It visits public Shopify storefronts listed in two public top-site lists (Tranco and the Chrome UX Report). Per store it reads <code>/robots.txt</code>, the homepage, one product page, the contact page and Shopify's public <code>/meta.json</code>, plus public DNS records. Each store is read at most once every three weeks (currently about once every three months). The results feed our published statistics and TightBucket Leads, which shows web agencies which stores have a specific, evidenced problem they can fix. If a store publishes a generic business inbox (like hello@ or info@) on its own site, we note it with the page it came from; we never guess addresses or collect names.</p>
<h2>Rules it follows</h2><ul><li>It obeys <code>robots.txt</code> (rules for ${brand.botName}, otherwise those for <code>*</code>). If your robots.txt can't be reached, it reads nothing.</li><li>It never submits forms, logs in, adds to cart or runs checkout.</li><li>A few pages per store, never more than once every three weeks, at a gentle pace.</li></ul>
<h2>Opt out</h2><p>Add <code>User-agent: ${brand.botName}</code> / <code>Disallow: /</code> to your robots.txt, or email <a href="mailto:${CONTACT}?subject=Bot%20opt-out">${CONTACT}</a> with your domain. We block it from audits and research within 2 business days and delete what we stored about it.</p></div>`,
  },
  {
    slug: "privacy", kind: "static", title: `Privacy policy | ${brand.name}`, description: `How ${brand.name} collects, uses and protects data.`,
    body: `<div class="card prose"><h1>Privacy policy</h1><p class="muted">Last updated: ${new Date().toISOString().slice(0, 10)}</p>
<p>${brand.legal.entity} ("we") runs ${brand.domain}. This policy explains what we collect, why, and your choices. Questions: <a href="mailto:${CONTACT}">${CONTACT}</a>.</p>
<h2>What we collect</h2><ul>
<li><b>Audits:</b> the website address you submit, the public data we read from it (page content, PageSpeed metrics, public DNS records) and the resulting report. Reports are public at an unguessable link and marked <code>noindex</code>.</li>
<li><b>Store research:</b> for public Shopify storefronts in the public Tranco and Chrome UX Report top-site lists, the public pages and records described on <a href="/bot">our bot page</a>, the resulting findings, and any generic business inbox (such as hello@ or info@) the store publishes on its own site, with the page it came from. No names, no guessed addresses. Basis: legitimate interest in showing businesses evidenced, fixable problems. Each record is replaced on the next visit (currently about every three months) and deleted on opt-out or request.</li>
<li><b>Rate limiting:</b> your IP address, used only as a daily counter key to stop abuse. Counters are deleted after 35 days.</li>
<li><b>Email address:</b> only if you give it to us (to receive a report, monitoring alerts or a reply). We use it for what you asked for, plus occasional related tips. Every marketing email has a one-click unsubscribe.</li>
<li><b>"Get this fixed" requests:</b> if you ask for help from your report and confirm by email, we share your email, the name and note you typed and the report with <b>one</b> agency that subscribes to TightBucket Leads, so they can contact you about it. Basis: your consent. Unconfirmed requests are deleted after 7 days; requests no agency could take are closed after 14 days and your details removed from them; passed-on requests are deleted after 12 months. The agency becomes responsible for what it does with your email.</li>
<li><b>Account data:</b> if you join via Whop, we receive your Whop user ID, name, email and plan to provide the service.</li>
<li><b>Business contact data:</b> to offer audits to businesses, we may process publicly available work contact details (name, role, work email) under legitimate interest. You can object at any time, and we'll stop and suppress you.</li>
<li><b>Analytics:</b> cookieless Cloudflare Web Analytics (no personal profiles, no cross-site tracking). We set no advertising cookies.</li></ul>
<h2>Browser-only tools</h2><p>The graders, CSV tools and calculators run entirely in your browser. Files and text you paste are not uploaded, unless you click an "AI suggestion" button, which sends only that text to generate the suggestion. It isn't stored.</p>
<h2>Processors we use</h2><ul><li>Cloudflare (hosting, database, analytics, AI inference)</li><li>Google (Gmail for sending email, PageSpeed Insights, Gemini as an AI fallback)</li><li>Whop (checkout, billing, membership)</li><li>Hunter.io (business email lookup for outreach, if used)</li><li>LinkedIn (publishing our own posts)</li></ul>
<h2>Retention</h2><p>Reports: 24 months, then deleted unless you're monitoring the site. Email and contact records: until you unsubscribe or ask for deletion (we keep a suppression entry so we never email you again). Payment records: as required by tax law, held by Whop.</p>
<h2>Your rights</h2><p>You can ask for access, correction, deletion or a copy of your data, or object to processing. Every email has a <b>delete my data</b> link; or email <a href="mailto:${CONTACT}?subject=Data%20request">${CONTACT}</a>, and we'll respond within 30 days. If you're in the EU/UK you can complain to your data protection authority.</p>
<h2>Security</h2><p>Data is encrypted in transit, admin access requires single sign-on, and webhook and API traffic is signed and verified.</p>
<h2>Changes</h2><p>We'll update the date above and, for material changes, email active users.</p></div>`,
  },
  {
    slug: "terms", kind: "static", title: `Terms of service | ${brand.name}`, description: `The terms for using ${brand.name}.`,
    body: `<div class="card prose"><h1>Terms of service</h1><p class="muted">Last updated: ${new Date().toISOString().slice(0, 10)}</p>
<p>By using ${brand.domain} ("the service"), run by ${brand.legal.entity}, you agree to these terms.</p>
<h2>The service</h2><p>${brand.name} produces automated audits of public websites. Audits are heuristic, provided as-is, and for information only. They aren't legal, security or financial advice. Verify findings before acting on them; every finding includes its evidence for that reason.</p>
<h2>Acceptable use</h2><ul><li>Only audit sites you own, work on, or have a legitimate business interest in.</li><li>No automated mass requests, scraping of reports, or attempts to bypass rate limits or quotas.</li><li>No using the service to harass, defame or mislead (for example, presenting a report as something it isn't).</li><li>API keys are personal to your account. Keep them secret.</li></ul>
<h2>Plans and billing</h2><p>Paid plans are sold and billed through Whop, which processes payment, tax and cancellation. Subscriptions renew automatically until cancelled in your Whop account; you keep access until the end of the paid period. If the service is materially broken and we can't fix it, contact us within 14 days of a charge for a refund. Plan limits are listed on the <a href="/pricing">pricing page</a> and may change with 30 days' notice to subscribers.</p>
<h2>Fix Sprints</h2><p>We agree the scope and price in writing before you pay. If we can't deliver the agreed scope, we refund the undelivered portion. You're responsible for backups and for giving us appropriate access; we're not responsible for changes made by others during or after a sprint.</p>
<h2>White-label reports</h2><p>Agency customers may present reports under their own brand to their clients. You're responsible for how you represent them.</p>
<h2>Liability</h2><p>To the extent allowed by law, our total liability for any claim is limited to the amount you paid us in the 12 months before it, and we're not liable for indirect or consequential losses, including lost profits.</p>
<h2>Termination</h2><p>We may suspend accounts that break these terms. You can stop using the service at any time.</p>
<h2>Law</h2><p>These terms are governed by the laws of ${brand.legal.jurisdiction}. Contact: <a href="mailto:${CONTACT}">${CONTACT}</a>.</p></div>`,
  },
];

export const NOT_FOUND = `<div class="hero"><span class="pill leak">404</span><h1>This page leaked out</h1><p class="lede">We couldn't find it. Your website's real leaks are easier to find.</p><a class="btn" href="/">Run a free audit</a></div>`;
export { AUDITS, TOOLS, CALCS };
