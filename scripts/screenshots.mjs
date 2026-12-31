#!/usr/bin/env node
// Real product screenshots for guides, covers and store listings. Everything shown is the actual UI, driven
// against a LOCAL dev engine seeded with real audits (scripts/seed-demo.mjs):
//   • website, report, tools          → local engine (npm run dev)
//   • cockpit                         → real owner sign-in (password; TOTP from worker/.dev.vars only if enabled)
//   • Whop member app                 → /whop/experiences/… with DEV_MODE's dev_user (Whop auth bypassed locally)
//   • Chrome extension                → the real popup/options files with a stubbed chrome.* API, calls proxied to the engine
//   • Shopify app                     → the real app Worker (bundled), Shopify session bypassed, real audit data
//   • WordPress plugin                → a real WordPress install (php -S) with the plugin active  [--wp URL]
//
//   node scripts/screenshots.mjs [--base http://localhost:8787] [--wp http://localhost:8090] [--only name,name]
// Env: SHOT_OWNER_PASSWORD (the local cockpit password you put in worker/.dev.vars).
// Output: apps/web/static/shots/*.jpg (committed; copied to /shots/ by build-web).
import { chromium } from "playwright";
import { createHmac } from "node:crypto";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join, dirname, extname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tmpdir } from "node:os";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const BASE = arg("--base", "http://localhost:8787");
const WP = arg("--wp", "");
const ONLY = (arg("--only", "") || "").split(",").filter(Boolean);
const OUT = join(ROOT, "apps/web/static/shots");
await mkdir(OUT, { recursive: true });
const want = (name) => !ONLY.length || ONLY.some((o) => name.startsWith(o) || o.startsWith(name));
const done = [];

const devVars = await readFile(join(ROOT, "worker/.dev.vars"), "utf8").catch(() => "");
const TOTP_SECRET = devVars.match(/^OWNER_TOTP_SECRET=['"]?([A-Z2-7]+)/m)?.[1];
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const totp = (secret) => {
  let bits = 0, val = 0; const key = [];
  for (const c of secret) { val = (val << 5) | B32.indexOf(c); bits += 5; if (bits >= 8) { key.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = createHmac("sha1", Buffer.from(key)).update(msg).digest(); const o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, "0");
};

const browser = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1.5, colorScheme: "light" });
const page = await ctx.newPage();
async function shot(name, opts = {}) {
  if (!want(name)) return;
  const p = opts.page || page;
  await p.waitForTimeout(opts.wait ?? 250);
  await (opts.el ? p.locator(opts.el).first().screenshot({ path: join(OUT, `${name}.jpg`), type: "jpeg", quality: 84 })
    : p.screenshot({ path: join(OUT, `${name}.jpg`), type: "jpeg", quality: 84, fullPage: !!opts.full, clip: opts.clip }));
  done.push(name);
  console.log("  ✓", name);
}
// Local only: clear the anonymous 5/day counters so steps that run real audits aren't refused.
const resetLimits = () => { if (/localhost|127\.0\.0\.1/.test(BASE)) execFileSync("npx", ["wrangler", "d1", "execute", "tightbucket", "--local", "-c", "wrangler.dev.toml", "--command", "DELETE FROM usage WHERE key LIKE 'ip:%'"], { cwd: join(ROOT, "worker"), stdio: "ignore", env: { ...process.env, CI: "1" } }); };
const go = (path, p = page) => p.goto(BASE + path, { waitUntil: "networkidle" });

// Latest seeded audits (one per module) for report shots.
const slugs = JSON.parse(await readFile(join(tmpdir(), "tb-demo-slugs.json"), "utf8").catch(() => "{}"));
const reportSlug = slugs["hydrogen.shop"] || Object.values(slugs)[0];

console.log("Website");
await go("/"); await shot("home");
for (const [slug, name] of [["store-audit", "audit-ecom"], ["saas-audit", "audit-saas"], ["pipeline-audit", "audit-sales"], ["agency-audit", "audit-agency"]]) { await go(`/${slug}`); await shot(name); }
await go("/pricing"); await shot("pricing");
if (reportSlug) {
  await go(`/r/${reportSlug}`); await shot("report");
  const leaks = page.locator(".finding, .f, details").first();
  if (await leaks.count()) { await leaks.scrollIntoViewIfNeeded(); await page.evaluate(() => scrollBy(0, -120)); }
  await shot("report-leaks");
}
if (slugs["example.org"]) { await go(`/r/${slugs["example.org"]}`); await shot("report-whitelabel"); }
if (want("tool-")) {
  await go("/dmarc-checker"); await page.fill("#dmarc-form [name=domain]", "example.com"); await page.click("#dmarc-form button");
  await page.waitForFunction(() => !/Results appear here/.test(document.querySelector("#result")?.textContent || ""), null, { timeout: 15000 }).catch(() => {});
  await shot("tool-dmarc", { wait: 600 });
  await go("/cart-abandonment-calculator"); await shot("tool-calculator");
  await go("/cold-email-grader");
  await page.fill("#cold-email-form [name=subject]", "Quick question about your demo form");
  await page.fill("#cold-email-form [name=body]", "Hi {{first_name}},\n\nI noticed your demo form asks for 9 fields. We help teams like yours get more meetings, guaranteed! Click here to learn more: https://example.com https://example.org\n\nWould you be open to a 30 minute call this week?\n\nBest,\nSam");
  await page.click("#cold-email-form button"); await shot("tool-grader", { wait: 500 });
}

if (want("cockpit")) {
  console.log("Cockpit");
  if (!process.env.SHOT_OWNER_PASSWORD) console.log("  (skipped: set SHOT_OWNER_PASSWORD; OWNER_TOTP_SECRET in worker/.dev.vars only if the second factor is on)");
  else {
    await go("/admin/"); await page.waitForSelector("#login");
    await shot("cockpit-login");
    await page.fill("[name=password]", process.env.SHOT_OWNER_PASSWORD);
    if (TOTP_SECRET && (await page.locator("[name=code]").count())) await page.fill("[name=code]", totp(TOTP_SECRET)); // password-only login has no code field
    await page.click("#login button"); await page.waitForSelector(".kpis", { timeout: 15000 });
    await shot("cockpit-today");
    for (const tab of ["outreach", "inbox", "community", "content", "gates", "seeds", "privacy", "health"]) {
      await page.goto(`${BASE}/admin/#${tab}`); await page.waitForLoadState("networkidle"); await page.waitForTimeout(400);
      await shot(`cockpit-${tab}`);
    }
  }
}

if (want("whop")) {
  console.log("Whop member app");
  for (const [user, name] of [["user_demo_pro", "whop-dashboard"], ["user_demo_agency", "whop-agency"], ["user_demo_free", "whop-free"]]) {
    await go(`/whop/experiences/exp_demo?dev_user=${user}`);
    await shot(name);
    if (name === "whop-agency") {
      await page.locator("#branding").scrollIntoViewIfNeeded(); await page.evaluate(() => scrollBy(0, -80)); await shot("whop-agency-branding");
      await page.locator("#tools").scrollIntoViewIfNeeded(); await page.evaluate(() => scrollBy(0, -80)); await shot("whop-tools");
      // The team workspace: open it from the Whop app's button, invite two teammates, shoot the Team card.
      if (want("portal-team")) {
        const href = await page.locator("a:has-text('Open workspace')").first().getAttribute("href").catch(() => null);
        if (!href) console.log("  (skipped portal-team: no Open workspace button)");
        else {
          const p = await ctx.newPage();
          await p.goto(href.replace(/^https?:\/\/[^/]+/, BASE)); await p.click("form[action='/app/auth/link'] button"); await p.waitForLoadState("networkidle");
          const base = new URL(p.url()).pathname;
          for (const email of ["sam@brightlane.example", "priya@brightlane.example"]) {
            const f = p.locator(`form[action='${base}api/team/invite']:has(input[type=email])`);
            if (!(await f.count()) || (await p.locator("#team").innerText()).includes(email)) continue;
            await f.locator("[name=email]").fill(email); await f.locator("button").click(); await p.waitForLoadState("networkidle");
          }
          await p.addStyleTag({ content: ".nav{position:static!important}" }); // keep the sticky bar off the element shot
          await shot("portal-team", { page: p, el: "#team" });
          await p.close();
        }
      }
    }
  }
}

if (want("chrome")) {
  console.log("Chrome extension");
  resetLimits();
  const ext = join(ROOT, "integrations/chrome-extension");
  const p = await ctx.newPage();
  await p.setViewportSize({ width: 420, height: 620 });
  await p.addInitScript(() => {
    const store = { modules: {}, apiKey: "" };
    window.chrome = {
      tabs: { query: async () => [{ url: "https://hydrogen.shop/", title: "Hydrogen demo store" }], create: async () => {} },
      storage: { sync: { get: async (k) => Object.fromEntries((Array.isArray(k) ? k : [k]).map((x) => [x, store[x]])), set: async (o) => Object.assign(store, o) } },
      runtime: { openOptionsPage: () => {}, getURL: (x) => x },
    };
  });
  // Serve the extension's own files from a fake origin; its API calls (https://tightbucket.pages.dev) go to the local engine.
  await p.route("https://ext.local/**", async (r) => {
    const f = new URL(r.request().url()).pathname.slice(1);
    const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png" };
    r.fulfill({ body: await readFile(join(ext, f)), contentType: types[extname(f)] || "application/octet-stream" });
  });
  await p.route("https://tightbucket.pages.dev/**", async (r) => {
    const u = new URL(r.request().url());
    const res = await fetch(BASE + u.pathname + u.search, { method: r.request().method(), headers: { "content-type": "application/json", "x-forwarded-for": "10.9.9.9" }, body: r.request().postData() || undefined });
    r.fulfill({ status: res.status, body: Buffer.from(await res.arrayBuffer()), headers: { "content-type": res.headers.get("content-type") || "application/json", "access-control-allow-origin": "*" } });
  });
  await p.goto("https://ext.local/popup.html", { waitUntil: "networkidle" });
  await p.waitForTimeout(400);
  const btn = p.locator("button").first();
  if (await btn.count()) { await btn.click().catch(() => {}); }
  await p.waitForFunction(() => /\d{1,3}\s*\/\s*100|Bucket Score|score/i.test(document.body.innerText), null, { timeout: 30000 }).catch(() => {});
  await p.waitForTimeout(800);
  await shot("chrome-popup", { page: p, el: "body" });
  await p.goto("https://ext.local/options.html", { waitUntil: "networkidle" }); await p.setViewportSize({ width: 900, height: 560 });
  await shot("chrome-options", { page: p });
  await p.close();
}

if (want("shopify")) {
  console.log("Shopify app");
  resetLimits();
  const bundle = join(tmpdir(), "tb-shopify-app.mjs");
  execFileSync(join(ROOT, "node_modules/.bin/esbuild"), [join(ROOT, "integrations/shopify-app/src/index.ts"), "--bundle", "--format=esm", "--platform=neutral", `--outfile=${bundle}`, "--log-level=error"]);
  const app = (await import(pathToFileURL(bundle).href + `?t=${Date.now()}`)).default;
  const env = { SHOPIFY_API_KEY: "demo", ENGINE_URL: BASE, PRO_PRICE_USD: "19.00", TRIAL_DAYS: "7" };
  // Same shaping as engineAudit() in the app: failed checks only, top 5.
  const audit = await fetch(`${BASE}/api/audit`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "10.9.9.8" }, body: JSON.stringify({ url: "hydrogen.shop", module: "ecom" }) }).then((r) => r.json());
  if (!audit.slug) throw new Error(`Shopify shot: audit failed (${audit.error})`);
  const overview = { shop: "Hydrogen demo store", domain: "hydrogen.shop", plan: "free", price: "19.00", trialDays: 7,
    audit: { score: audit.score, url: audit.url, summary: audit.summary, findings: (audit.findings || []).filter((f) => !f.pass).slice(0, 5) } };
  const p = await ctx.newPage();
  await p.route("https://shopify-app.local/**", async (r) => {
    const u = new URL(r.request().url());
    if (u.pathname === "/api/overview") return r.fulfill({ body: JSON.stringify(overview), contentType: "application/json" });
    const res = await app.fetch(new Request(u.toString()), env);
    r.fulfill({ status: res.status, body: await res.text(), headers: Object.fromEntries(res.headers) });
  });
  await p.route("https://cdn.shopify.com/**", (r) => r.fulfill({ body: "", contentType: "text/javascript" })); // App Bridge needs a real admin
  await p.goto("https://shopify-app.local/?shop=hydrogen-demo.myshopify.com&embedded=1", { waitUntil: "networkidle" });
  await p.waitForSelector(".score", { timeout: 20000 });
  await shot("shopify-app", { page: p, wait: 400 });
  await p.close();
}

if (WP && want("wp")) {
  console.log("WordPress plugin");
  resetLimits();
  const p = await ctx.newPage();
  await p.goto(`${WP}/wp-login.php`); await p.fill("#user_login", "admin"); await p.fill("#user_pass", process.env.WP_PASS || "admin-pass-123"); await p.click("#wp-submit");
  await p.waitForURL(/wp-admin/);
  await p.goto(`${WP}/wp-admin/tools.php?page=tightbucket-leak-monitor`, { waitUntil: "networkidle" });
  const run = p.locator("form button.button-primary").first();
  if (await run.count()) { await run.click(); await p.waitForURL(/tblm_(done|error)/, { timeout: 60000 }); await p.waitForLoadState("networkidle"); }
  await shot("wp-admin", { page: p });
  await p.goto(`${WP}/wp-admin/index.php`, { waitUntil: "networkidle" });
  // Same as dragging the widget to the top of the first column (WordPress remembers that per user).
  await p.evaluate(() => { const w = document.getElementById("tblm_widget"), col = document.getElementById("normal-sortables"); if (w && col) col.prepend(w); });
  await shot("wp-widget", { page: p });
  await p.close();
}

await browser.close();
console.log(`\n${done.length} screenshots → ${OUT.replace(ROOT + "/", "")}`);
const files = await readdir(OUT); console.log(files.length, "files in folder");
