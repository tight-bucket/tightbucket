// Refuse to deploy a misconfigured build. Run automatically by `npm run deploy` and in CI.
// Usage: node scripts/preflight.mjs [--ci] [--preview]
//   --ci       skip checks that need Cloudflare credentials
//   --preview  (or PREFLIGHT_PREVIEW=1) pre-launch deploy: owner/Whop/Access placeholders and the Whop/Google secrets
//              are warnings instead of failures. Infrastructure (D1 id, SITE_URL, DEV_MODE, APP_SECRET) is always enforced.
import { readFile, readdir, stat } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ci = process.argv.includes("--ci");
const preview = process.argv.includes("--preview") || process.env.PREFLIGHT_PREVIEW === "1";
const fails = [], warns = [];
const fail = (m) => fails.push(m), warn = (m) => warns.push(m);
const read = (p) => readFile(join(root, p), "utf8");

const toml = await read("worker/wrangler.toml");
const v = (k) => toml.match(new RegExp(`^${k}\\s*=\\s*"([^"]*)"`, "m"))?.[1];
const placeholders = [...toml.matchAll(/^([A-Z_a-z]+)\s*=.*REPLACE/gm)].map((m) => m[1]);
const infra = placeholders.filter((k) => ["database_id", "id", "SITE_URL", "CF_ACCOUNT_ID", "D1_DATABASE_ID"].includes(k));
if (infra.length) fail(`worker/wrangler.toml infrastructure placeholders: ${infra.join(", ")}`);
const launch = placeholders.filter((k) => !infra.includes(k) && !k.startsWith("ACCESS_")); // Access is optional (built-in owner login)
if (launch.length) (ci || preview ? warn : fail)(`worker/wrangler.toml launch placeholders${preview ? " (preview deploy)" : ""}: ${launch.join(", ")}`);
// Quota hygiene: free plan = 5 cron triggers per ACCOUNT (shared with other Workers); KV writes are scarce (1k/day).
const crons = toml.match(/^crons\s*=\s*\[([^\]]*)\]/m)?.[1].split(",").filter((c) => c.trim()).length ?? 0;
if (crons > 2) fail(`worker/wrangler.toml declares ${crons} cron triggers; keep it at 2 (the account-wide free limit is 5)`);
if (/^\[\[kv_namespaces\]\]/m.test(toml)) warn("a KV namespace is bound again: KV allows only 1,000 writes/day on the free plan (see src/lib/quota.ts)");
if (v("DEV_MODE") !== "false") fail(`DEV_MODE must be "false" in worker/wrangler.toml (is "${v("DEV_MODE")}")`);
if (!/^https:\/\//.test(v("SITE_URL") || "")) fail(`SITE_URL must be https (is "${v("SITE_URL")}")`);
if (!/^\S+@\S+\.\S+$/.test(v("OWNER_EMAIL") || "")) (ci || preview ? warn : fail)("OWNER_EMAIL is not a real address");

const brand = JSON.parse(await read("brand/brand.json"));
if (!brand.legal?.entity) fail("brand.json legal.entity is empty (shown in footer, Terms)");
if (!brand.legal?.jurisdiction) warn("brand.json legal.jurisdiction is empty (Terms governing-law clause)");

// Build output must exist and match the production URL.
try {
  const idx = await read("dist/index.html");
  if (!idx.includes(`"${v("SITE_URL")}/"`) && !idx.includes(`${v("SITE_URL")}/`)) fail(`dist/ was built for a different SITE_URL; run: SITE_URL=${v("SITE_URL")} npm run build:web`);
  const headers = await read("dist/_headers");
  if (!/Content-Security-Policy/.test(headers)) fail("dist/_headers has no CSP");
  const ogCount = (await readdir(join(root, "dist/og/score"))).length;
  if (ogCount < 404) fail(`dist/og/score has ${ogCount} images (expected 404). Did you build with FAST_BUILD=1?`);
  const zips = (await readdir(join(root, "dist/downloads"))).filter((f) => f.endsWith(".zip"));
  if (zips.length < 2) fail(`dist/downloads has ${zips.length} zip(s); expected the Chrome extension and WordPress plugin`);
  for (const d of ["shots", "covers", "promo"]) if (!(await readdir(join(root, "dist", d))).length) fail(`dist/${d}/ is empty (apps/web/static not copied?)`);
  for (const p of ["products.html", "downloads.html", "guides.html", "tools.html", "guides/getting-started.html"]) await stat(join(root, "dist", p)).catch(() => fail(`dist/${p} missing`));
  const pdfs = await readdir(join(root, "dist/downloads/guides")).catch(() => []);
  if (!pdfs.includes("manual.pdf")) warn("guide PDFs missing: run node scripts/guides-pdf.mjs against a local build, then rebuild");
} catch (e) { fail(`dist/ missing or incomplete (${e.code || e.message}); run npm run build:web`); }

// No inline handlers anywhere the CSP applies.
const scan = async (dir, re, label) => {
  for (const f of await readdir(join(root, dir), { recursive: true })) {
    const p = join(root, dir, f);
    if ((await stat(p)).isFile() && /\.(ts|js|mjs|html)$/.test(f) && re.test(await readFile(p, "utf8"))) fail(`${label}: ${dir}/${f}`);
  }
};
await scan("apps", /\son(click|change|submit|load|input)=/, "inline event handler (blocked by CSP)");
await scan("worker/src", /\son(click|change|submit|load|input)=/, "inline event handler (blocked by CSP)");
await scan("worker/src", /<script>(?!<\/script>)/, "inline <script> (blocked by CSP)");

// Migrations are sequential.
const migs = (await readdir(join(root, "worker/migrations"))).filter((f) => f.endsWith(".sql")).sort();
migs.forEach((m, i) => { if (!m.startsWith(String(i + 1).padStart(4, "0"))) fail(`migration numbering gap at ${m}`); });

// Secrets set on Cloudflare (needs wrangler auth).
if (!ci) {
  try {
    const out = execFileSync("npx", ["wrangler", "secret", "list", "--format", "json"], { cwd: join(root, "worker"), stdio: ["ignore", "pipe", "pipe"] }).toString();
    const have = new Set(JSON.parse(out).map((s) => s.name));
    if (!have.has("APP_SECRET")) fail("secret APP_SECRET not set (npx wrangler secret put APP_SECRET)");
    for (const s of ["WHOP_WEBHOOK_SECRET", "WHOP_API_KEY"]) if (!have.has(s)) (preview ? warn : fail)(`secret ${s} not set (npx wrangler secret put ${s})`);
    // Gmail OAuth lane (mail/oauth.ts) is optional: the SMTP mailboxes are the sending lanes and this
    // venture has no Google OAuth client configured (env.ts agrees: both are optional there too).
    for (const s of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]) if (!have.has(s)) warn(`optional secret ${s} not set (Gmail OAuth lane off; SMTP mailboxes carry sending)`);
    // Owner login = OWNER_PASSWORD_HASH; OWNER_TOTP_SECRET is an optional second factor (password-only is supported).
    const ownerLogin = have.has("OWNER_PASSWORD_HASH");
    const access = !!(v("ACCESS_TEAM_DOMAIN") && v("ACCESS_AUD") && !/REPLACE/.test(v("ACCESS_TEAM_DOMAIN") + v("ACCESS_AUD")));
    if (!ownerLogin && !access) fail("no cockpit login configured: run `node scripts/owner-login.mjs --no-totp --set` (or configure Cloudflare Access). /admin answers 503 until then");
    else if (!ownerLogin && have.has("OWNER_TOTP_SECRET")) warn("OWNER_TOTP_SECRET is set without OWNER_PASSWORD_HASH: it has no effect");
    if (!have.has("CF_ANALYTICS_TOKEN")) warn("optional secret CF_ANALYTICS_TOKEN not set: the quota governor will rely on its own meter only");
    for (const s of ["PSI_API_KEY", "GEMINI_API_KEY", "HUNTER_API_KEY", "LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET"]) if (!have.has(s)) warn(`optional secret ${s} not set`);
  } catch { warn("could not list Cloudflare secrets (run `npx wrangler login`), skipped"); }
}

for (const w of warns) console.log(`  ! ${w}`);
for (const f of fails) console.log(`  ✗ ${f}`);
if (fails.length) { console.log(`\nPreflight FAILED (${fails.length}). Nothing was deployed.`); process.exit(1); }
console.log(`Preflight OK${warns.length ? ` with ${warns.length} warning(s)` : ""}.`);
