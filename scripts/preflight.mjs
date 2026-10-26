// Refuse to deploy a misconfigured build. Run automatically by `npm run deploy` and in CI.
// Usage: node scripts/preflight.mjs [--ci]     (--ci: skip checks that need Cloudflare credentials)
import { readFile, readdir, stat } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ci = process.argv.includes("--ci");
const fails = [], warns = [];
const fail = (m) => fails.push(m), warn = (m) => warns.push(m);
const read = (p) => readFile(join(root, p), "utf8");

const toml = await read("worker/wrangler.toml");
const v = (k) => toml.match(new RegExp(`^${k}\\s*=\\s*"([^"]*)"`, "m"))?.[1];
const placeholders = [...toml.matchAll(/^([A-Z_a-z]+)\s*=.*REPLACE/gm)].map((m) => m[1]);
if (placeholders.length) (ci ? warn : fail)(`worker/wrangler.toml still has placeholders: ${placeholders.join(", ")}`);
if (v("DEV_MODE") !== "false") fail(`DEV_MODE must be "false" in worker/wrangler.toml (is "${v("DEV_MODE")}")`);
if (!/^https:\/\//.test(v("SITE_URL") || "")) fail(`SITE_URL must be https (is "${v("SITE_URL")}")`);
if (!/^\S+@\S+\.\S+$/.test(v("OWNER_EMAIL") || "")) (ci ? warn : fail)("OWNER_EMAIL is not a real address");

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
    for (const s of ["APP_SECRET", "WHOP_WEBHOOK_SECRET", "WHOP_API_KEY", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]) if (!have.has(s)) fail(`secret ${s} not set (npx wrangler secret put ${s})`);
    for (const s of ["PSI_API_KEY", "GEMINI_API_KEY", "HUNTER_API_KEY", "LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET"]) if (!have.has(s)) warn(`optional secret ${s} not set`);
  } catch { warn("could not list Cloudflare secrets (run `npx wrangler login`), skipped"); }
}

for (const w of warns) console.log(`  ! ${w}`);
for (const f of fails) console.log(`  ✗ ${f}`);
if (fails.length) { console.log(`\nPreflight FAILED (${fails.length}). Nothing was deployed.`); process.exit(1); }
console.log(`Preflight OK${warns.length ? ` with ${warns.length} warning(s)` : ""}.`);
