// Generates checks-oss/CHECKS.md from worker/src/audit/checks/*.ts so the public methodology
// always matches the code that scores sites. Run: node checks-oss/generate.mjs (also run by CI).
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, "../worker/src/audit/checks");
const registry = await readFile(join(here, "../worker/src/audit/registry.ts"), "utf8").catch(() => "");
const version = registry.match(/CHECKS_VERSION\s*=\s*"([^"]+)"/)?.[1] ?? "unknown";
const re = /id:\s*"([^"]+)",\s*title:\s*"([^"]+)",\s*modules:\s*(\[[^\]]*\]|"all"),\s*weight:\s*(\d+),\s*severity:\s*"(\w+)"/g;

const rows = [];
for (const f of (await readdir(dir)).filter((f) => f.endsWith(".ts") && f !== "helpers.ts").sort()) {
  const src = await readFile(join(dir, f), "utf8");
  for (const m of src.matchAll(re)) rows.push({ id: m[1], title: m[2], modules: m[3] === '"all"' ? ["ecom", "saas", "sales", "agency"] : m[3].replace(/[[\]"\s]/g, "").split(",").filter(Boolean), weight: +m[4], severity: m[5] });
}
if (!rows.length) { console.error("No checks matched — did the check object shape change?"); process.exit(1); }

const mods = ["ecom", "saas", "sales", "agency"];
const label = { ecom: "E-commerce store", saas: "SaaS signup & pricing", sales: "Sales pipeline", agency: "Agency proof" };
let md = `# ${rows.length} checks · version ${version}\n\n_Generated from \`worker/src/audit/checks/\` — do not edit by hand._\n\n`;
md += `**Scoring:** score = round(100 × Σ weight of passed checks ÷ Σ weight of evaluated checks). Checks that cannot be evaluated (e.g. PageSpeed unavailable) are excluded rather than failed.\n\n`;
for (const mod of mods) {
  const list = rows.filter((r) => r.modules.includes(mod)).sort((a, b) => b.weight - a.weight);
  const total = list.reduce((s, r) => s + r.weight, 0);
  md += `## ${label[mod]} (\`${mod}\`): ${list.length} checks, ${total} points\n\n| Check | ID | Weight | Share | Severity |\n|---|---|---:|---:|---|\n`;
  for (const r of list) md += `| ${r.title} | \`${r.id}\` | ${r.weight} | ${Math.round((100 * r.weight) / total)}% | ${r.severity} |\n`;
  md += "\n";
}
await writeFile(join(here, "CHECKS.md"), md);
console.log(`CHECKS.md: ${rows.length} checks, version ${version}`);
