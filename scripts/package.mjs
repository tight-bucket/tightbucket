// Build store-ready release artifacts into release/:
//   chrome/tightbucket-chrome-<v>.zip     upload to Chrome Web Store
//   wordpress/tightbucket-leak-monitor-<v>.zip  submit to WordPress.org (folder at zip root)
//   wordpress/assets/                     banner/icon/screenshot files for the WP.org SVN /assets dir
//   art/                                  Chrome promo tiles, Shopify icon, Whop banner + icon, default OG
//   LISTINGS.md                           copy-paste listing text for every store
// Usage: node scripts/package.mjs [--shots http://localhost:8787]   (--shots captures real screenshots with Playwright)
import { mkdir, readFile, rm, writeFile, copyFile, readdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { storeArt, iconSet } from "./brand-assets.mjs";
import { brand } from "../brand/index.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const rel = join(root, "release");
const shotsBase = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : null;
await rm(rel, { recursive: true, force: true });
for (const d of ["chrome", "wordpress/assets", "art"]) await mkdir(join(rel, d), { recursive: true });

const zip = (cwd, out, items) => execFileSync("zip", ["-qr9X", out, ...items, "-x", "*.DS_Store"], { cwd });
const sha = async (f) => createHash("sha256").update(await readFile(f)).digest("hex").slice(0, 16);

// Chrome extension: regenerate icons from the brand, validate manifest, zip with manifest.json at the root.
const ext = join(root, "integrations/chrome-extension");
await iconSet(join(ext, "icons"), [16, 32, 48, 128]);
await rm(join(ext, "icons/icon-maskable-512.png"), { force: true });
const manifest = JSON.parse(await readFile(join(ext, "manifest.json"), "utf8"));
if (manifest.manifest_version !== 3) throw new Error("Chrome: manifest_version must be 3");
if (manifest.name.length > 75) throw new Error("Chrome: name > 75 chars");
if (manifest.description.length > 132) throw new Error(`Chrome: description is ${manifest.description.length} chars (max 132)`);
for (const f of await readdir(ext)) if (/\.(js|html)$/.test(f) && /\son[a-z]+=|eval\(|new Function/.test(await readFile(join(ext, f), "utf8"))) throw new Error(`Chrome: inline handler/eval in ${f}`);
const chromeZip = join(rel, "chrome", `tightbucket-chrome-${manifest.version}.zip`);
zip(ext, chromeZip, ["manifest.json", "popup.html", "popup.css", "popup.js", "options.html", "options.js", "icons"]);

// WordPress plugin: lint (if php is available), check header/readme versions agree, zip folder.
const wpDir = join(root, "integrations/wordpress-plugin");
const slug = brand.integrations.wordpressSlug;
const main = await readFile(join(wpDir, slug, `${slug}.php`), "utf8");
const readme = await readFile(join(wpDir, slug, "readme.txt"), "utf8");
const v = main.match(/^\s*\*\s*Version:\s*(\S+)/m)?.[1];
const stable = readme.match(/^Stable tag:\s*(\S+)/m)?.[1];
if (!v || v !== stable) throw new Error(`WordPress: Version (${v}) and Stable tag (${stable}) differ`);
try { for (const f of [`${slug}.php`, "uninstall.php"]) execFileSync("php", ["-l", join(wpDir, slug, f)], { stdio: "pipe" }); }
catch (e) { if (e.code === "ENOENT") console.warn("! php not installed: skipped php -l"); else throw new Error(`WordPress: php -l failed\n${e.stdout}`); }
const wpZip = join(rel, "wordpress", `${slug}-${v}.zip`);
zip(wpDir, wpZip, [slug]);

// Store art.
const art = await storeArt(join(rel, "art"));
for (const [from, to] of [["wp-banner-772x250.png", "banner-772x250.png"], ["wp-banner-1544x500.png", "banner-1544x500.png"], ["wp-icon-128x128.png", "icon-128x128.png"], ["wp-icon-256x256.png", "icon-256x256.png"]]) {
  await copyFile(join(rel, "art", from), join(rel, "wordpress/assets", to));
}

// Optional: real screenshots from a running instance (Chrome needs 1280x800; WP uses screenshot-N.png).
const shots = [];
if (shotsBase) {
  const { chromium } = await import("playwright");
  // PW_CHANNEL=chrome uses the runner's preinstalled Google Chrome (saves a ~10 min browser + apt install in CI).
  const b = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {});
  const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
  const slugRes = await fetch(`${shotsBase}/api/audit`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: "allbirds.com", module: "ecom" }) }).then((r) => r.json());
  if (slugRes.slug) {
    await p.goto(`${shotsBase}/r/${slugRes.slug}`, { waitUntil: "networkidle" });
    await p.screenshot({ path: join(rel, "art", "chrome-screenshot-1-1280x800.png") });
    await p.screenshot({ path: join(rel, "wordpress/assets", "screenshot-1.png") });
    shots.push("report");
  }
  await p.goto(`${shotsBase}/`, { waitUntil: "networkidle" });
  await p.screenshot({ path: join(rel, "art", "chrome-screenshot-2-1280x800.png") });
  await b.close();
  shots.push("home");
}

// Listing copy (single source: brand.json + manifest/readme).
const listing = `# Store listings (generated by scripts/package.mjs; edit brand/brand.json or the integration files, not this)

## Chrome Web Store: ${manifest.name}
- **Summary (≤132):** ${manifest.description}
- **Category:** Productivity (alt: Developer Tools) · **Language:** English
- **Single purpose:** Check the website in the current tab for conversion and deliverability leaks and show a score with fixes.
- **Permission justification:** \`activeTab\` reads the current tab's URL only when you click the icon. \`storage\` remembers your audit type per site and optional API key. Host permission \`https://tightbucket.com/*\` is the only server the extension talks to.
- **Data usage:** Collects the URL of the page you choose to audit (website content: no; personal data: no). Not sold, not used for unrelated purposes, not used for credit decisions.
- **Privacy policy URL:** https://${brand.domain}/privacy
- **Assets:** art/chrome-icon-128.png, art/chrome-promo-440x280.png, art/chrome-marquee-1400x560.png${shots.length ? ", art/chrome-screenshot-*.png" : " (run with --shots to capture 1280x800 screenshots)"}
- **Fee:** one-time $5 developer registration.

## WordPress.org: ${brand.integrations.wordpress}
- **Slug:** ${slug} · **Zip:** wordpress/${slug}-${v}.zip
- Description, FAQ and the required "External services" section live in readme.txt.
- After approval: commit wordpress/assets/* to the SVN \`/assets\` folder (banners, icons${shots.length ? ", screenshot-1.png" : ""}).

## Shopify App Store: ${brand.integrations.shopify}
- **Tagline:** Find what's costing your store sales, and fix it in order.
- **Pricing:** Free (on-demand audit) · Pro $19/mo, 7-day trial, billed by Shopify (weekly re-checks + email alerts).
- **Key benefits:** 1) A Bucket Score with leaks ranked by impact. 2) Evidence and a one-line fix for every finding. 3) Weekly re-checks that email you when something breaks.
- **Privacy policy URL:** https://${brand.domain}/privacy · **Support:** ${brand.legal.contactEmail || "hello@" + brand.domain}
- **Scopes:** read_themes only. Stores no customer data (compliance webhooks acknowledge and store nothing).
- **Assets:** art/shopify-icon-1200.png. Screenshots: install on a development store and capture the embedded app (1600x900).

## Whop store
- **Name:** ${brand.name} · **Headline:** ${brand.tagline}
- **Products:** ${Object.values(brand.products).map((p) => `${p.name} (${p.price}): ${p.blurb}`).join(" · ")}
- **Assets:** art/whop-banner-1920x1080.png, art/whop-icon-512.png
`;
await writeFile(join(rel, "LISTINGS.md"), listing);

const out = [chromeZip, wpZip];
console.log("release/");
for (const f of out) console.log(`  ${f.replace(rel + "/", "")}  sha256:${await sha(f)}`);
console.log(`  art/ (${art.length} files${shots.length ? " + screenshots" : ""}), wordpress/assets/, LISTINGS.md`);
