// Builds the downloadable Chrome extension + WordPress plugin zips, pointed at the given engine origin.
// The source files talk to https://tightbucket.pages.dev; until that domain is live, site downloads must talk to the
// deployed origin (e.g. workers.dev) or they'd be dead on arrival. Store packages (package.mjs) use the same code.
import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { join, relative, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { zip } from "./zip.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const CANONICAL = "https://tightbucket.pages.dev";

async function walk(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p))); else out.push(p);
  }
  return out;
}
const TEXT = /\.(js|json|html|css|php|txt|md)$/;

/** outDir: one folder for both zips, or { chrome, wordpress } folders. */
export async function buildIntegrationZips(siteUrl, outDir) {
  const dirFor = (k) => (typeof outDir === "string" ? outDir : outDir[k]);
  const origin = new URL(siteUrl).origin;
  const swap = (f, buf) => (TEXT.test(f) && origin !== CANONICAL ? Buffer.from(buf.toString("utf8").replaceAll(CANONICAL, origin)) : buf);
  for (const k of ["chrome", "wordpress"]) await mkdir(dirFor(k), { recursive: true });
  const results = [];

  const ext = join(ROOT, "integrations/chrome-extension");
  const manifest = JSON.parse(await readFile(join(ext, "manifest.json"), "utf8"));
  const extFiles = ["manifest.json", "popup.html", "popup.css", "popup.js", "options.html", "options.js", ...(await walk(join(ext, "icons"))).map((f) => relative(ext, f))];
  const chrome = zip(await Promise.all(extFiles.map(async (f) => ({ name: f, data: swap(f, await readFile(join(ext, f))) }))));
  const chromeName = `tightbucket-chrome-${manifest.version}.zip`;
  await writeFile(join(dirFor("chrome"), chromeName), chrome);
  results.push({ key: "chrome", file: chromeName, version: manifest.version, bytes: chrome.length });

  const slug = "tightbucket-leak-monitor";
  const wpDir = join(ROOT, "integrations/wordpress-plugin", slug);
  const php = await readFile(join(wpDir, `${slug}.php`), "utf8");
  const version = php.match(/^\s*\*\s*Version:\s*([\d.]+)/m)?.[1] || "1.0.0";
  const wp = zip(await Promise.all((await walk(wpDir)).map(async (f) => ({ name: `${slug}/${relative(wpDir, f)}`, data: swap(f, await readFile(f)) }))));
  const wpName = `${slug}-${version}.zip`;
  await writeFile(join(dirFor("wordpress"), wpName), wp);
  results.push({ key: "wordpress", file: wpName, version, bytes: wp.length });
  return results;
}
