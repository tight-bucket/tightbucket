/**
 * Precision harness, part 1 (Node, not deployed). Runs the real audit (collect + evaluate, exactly the Worker code)
 * on a list of stores twice:
 *   worker  - the production Worker caps (400 KB per page, 250 KB literal window)
 *   full    - whole pages (what the Actions harvest will use)
 * Every HTTP body is saved under OUT/cache so part 2 (reference.py) judges the very bytes the audit saw.
 *
 *   npx esbuild scripts/precision/run.ts --bundle --platform=node --format=esm --outfile=OUT/run.mjs
 *   node OUT/run.mjs domains.txt OUT
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { collect } from "../../worker/src/audit/runner";
import { evaluate } from "../../worker/src/audit/registry";
import type { Env } from "../../worker/src/env";

const [listFile, out] = process.argv.slice(2);
const cacheDir = path.join(out, "cache");
fs.mkdirSync(cacheDir, { recursive: true });

// Body cache: the second mode replays the first mode's bytes, so both judge identical pages.
const realFetch = globalThis.fetch;
const key = (u: string) => crypto.createHash("sha1").update(u).digest("hex");
globalThis.fetch = (async (input: any, init?: any) => {
  const url = typeof input === "string" ? input : input.url;
  if (url.startsWith("https://cloudflare-dns.com/")) return realFetch(input, init);
  const f = path.join(cacheDir, key(url));
  if (!fs.existsSync(f + ".json")) {
    const res = await realFetch(input, { ...init, signal: AbortSignal.timeout(20000) });
    const buf = Buffer.from(await res.arrayBuffer());
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => { headers[k] = v; });
    fs.writeFileSync(f, buf);
    fs.writeFileSync(f + ".json", JSON.stringify({ url, status: res.status, headers }));
  }
  const meta = JSON.parse(fs.readFileSync(f + ".json", "utf8"));
  const body = meta.status >= 300 && meta.status < 400 ? null : fs.readFileSync(f);
  return new Response(body, { status: meta.status, headers: meta.headers });
}) as typeof fetch;

const noop = { first: async () => null, all: async () => ({ results: [] }), run: async () => ({}) };
const env = { SITE_URL: "https://0x.tightbucket.workers.dev", DB: { prepare: () => ({ bind: () => noop, ...noop }) } } as unknown as Env;

const MODES = { worker: {}, full: { maxBytes: 6_000_000, rawBytes: 6_000_000, textChars: 6_000_000 } } as const;
const domains = fs.readFileSync(listFile, "utf8").split(/\s+/).filter(Boolean);
const results: unknown[] = [];
for (const d of domains) {
  const row: Record<string, unknown> = { domain: d };
  for (const [mode, opts] of Object.entries(MODES)) {
    try {
      const ctx = await collect(env, new URL(`https://${d}/`), "ecom", true, false, opts);
      const r = evaluate(ctx);
      row[mode] = {
        pages: { home: ctx.page.finalUrl, product: ctx.sub.product?.finalUrl ?? null },
        truncated: { home: ctx.page.truncated, product: ctx.sub.product?.truncated ?? null },
        bytes: { home: ctx.page.bytes, product: ctx.sub.product?.bytes ?? null },
        dns: ctx.dns,
        findings: r.findings.map((f) => ({ id: f.checkId, pass: f.pass, severity: f.severity, metric: f.metric, evidence: f.evidence.slice(0, 200) })),
      };
    } catch (e) {
      row[mode] = { error: String((e as Error).message ?? e).slice(0, 200) };
    }
  }
  results.push(row);
  process.stdout.write(`${d} ${(row.worker as any)?.error ? "ERR" : "ok"}\n`);
}
fs.writeFileSync(path.join(out, "results.json"), JSON.stringify(results, null, 1));
fs.writeFileSync(path.join(out, "cache-index.json"), JSON.stringify(Object.fromEntries(
  fs.readdirSync(cacheDir).filter((f) => f.endsWith(".json")).map((f) => { const m = JSON.parse(fs.readFileSync(path.join(cacheDir, f), "utf8")); return [m.url, f.replace(/\.json$/, "")]; }))));
