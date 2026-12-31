// Post-deploy smoke test. Usage: node scripts/smoke.mjs https://tightbucket.pages.dev [--browser]
//   --browser  also loads every sitemap page in headless Chromium and fails on JS errors / CSP violations.
const base = (process.argv[2] || "http://localhost:8787").replace(/\/$/, "");
const browser = process.argv.includes("--browser");
const prod = /^https:\/\/(www\.)?tightbucket\.com$/.test(base);
let failed = 0;
const ok = (c, m) => { console.log(`${c ? "  ✓" : "  ✗"} ${m}`); if (!c) failed++; };
const get = (p, init = {}) => fetch(base + p, { redirect: "manual", ...init });

const home = await get("/");
ok(home.status === 200, `GET / → ${home.status}`);
ok(/content-security-policy/i.test([...home.headers.keys()].join(" ")), "home has a CSP header");
ok((await home.text()).includes("TightBucket"), "home mentions TightBucket");
for (const p of ["/pricing", "/store-audit", "/saas-audit", "/pipeline-audit", "/agency-audit", "/privacy", "/terms", "/bot", "/robots.txt", "/sitemap.xml", "/llms.txt", "/.well-known/security.txt", "/favicon.svg", "/site.webmanifest", "/admin/"]) {
  const r = await get(p);
  ok(r.status === 200, `GET ${p} → ${r.status}`);
}
const og = await get("/og/score/ecom-72.png");
ok(og.status === 200 && og.headers.get("content-type") === "image/png", "score OG image is a PNG");
const h = await (await get("/api/health")).json().catch(() => ({}));
ok(h.ok === true, "/api/health ok");
const bad = await get("/api/audit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: "localhost", module: "ecom" }) });
ok(bad.status === 400, `SSRF guard: audit of localhost → ${bad.status}`);
const nf = await get("/r/does-not-exist-xyz");
ok(nf.status === 404, `unknown report → ${nf.status}`);
const big = await get("/api/subscribe", { method: "POST", headers: { "content-type": "application/json" }, body: "x".repeat(300_000) });
ok(big.status === 413, `oversized body → ${big.status}`);
const csrf = await get("/admin/api/settings", { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example" }, body: "{}" });
ok(csrf.status === 403 || csrf.status === 401 || csrf.status === 302, `cross-origin admin write refused → ${csrf.status}`);
const whop = await get("/whop/");
ok(/whop\.com/.test(whop.headers.get("content-security-policy") || ""), "Whop view may be framed by whop.com only");
if (prod) {
  const admin = await get("/admin/api/today");
  ok(admin.status === 302 || admin.status === 401 || admin.status === 403, `admin API is protected in production → ${admin.status}`);
  const www = await fetch("https://tightbucket.pages.dev/pricing", { redirect: "manual" }).catch(() => null);
  ok(www && www.status >= 300 && www.status < 400 && (www.headers.get("location") || "").startsWith("https://tightbucket.pages.dev"), "www redirects to apex");
}

if (browser) {
  const { chromium } = await import("playwright");
  const sm = await (await get("/sitemap.xml")).text();
  const urls = [...sm.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].replace(/^https:\/\/tightbucket\.com/, base));
  // PW_CHANNEL=chrome uses the runner's preinstalled Google Chrome (saves a ~10 min browser + apt install in CI).
  const b = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {});
  for (const u of [...urls, `${base}/admin/`]) {
    const p = await b.newPage();
    const errs = [];
    const isAdmin = u.endsWith("/admin/");
    // The cockpit probes /admin/api/me first; 401 there is the expected "show the sign-in form" answer.
    p.on("console", (m) => { if (m.type() === "error" && !/favicon|404 \(Not Found\)/.test(m.text()) && !(isAdmin && /401/.test(m.text()))) errs.push(m.text()); });
    p.on("pageerror", (e) => errs.push(e.message));
    await p.goto(u, { waitUntil: "networkidle" }).catch((e) => errs.push(e.message));
    if (isAdmin && !(await p.locator("#login").isVisible().catch(() => false)) && !(await p.locator("#tabs").isVisible().catch(() => false))) errs.push("cockpit showed neither the sign-in form nor the tabs");
    ok(!errs.length, `browser: ${u.replace(base, "") || "/"}${errs.length ? `  ${errs[0].slice(0, 120)}` : ""}`);
    await p.close();
  }
  await b.close();
}
console.log(failed ? `\n${failed} check(s) failed.` : "\nAll smoke checks passed.");
process.exit(failed ? 1 : 0);
