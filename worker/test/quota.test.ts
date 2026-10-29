// Quota-lean storage + the quota governor: TightBucket must stay ≤ 20% of every Cloudflare free quota.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeD1 } from "./helpers/d1";
import { meter } from "../src/lib/db";
import { BUDGET, _resetQuotaState, canBackground, canInteractive, canUseAi, flushMeter, reconcileWithCloudflare, usage, utcDay } from "../src/lib/quota";
import { checksMap, packFindings, unpackFindings } from "../src/audit/store";
import { loadAudit, persistAudit, runAudit } from "../src/audit/runner";
import { mailBudget } from "../src/mail/budget";
import { runJobs } from "../src/jobs";
import { generate, neuronsFor } from "../src/llm";
import type { Finding } from "../src/audit/types";

let env: any, q: (sql: string, ...b: unknown[]) => any[];
const base = { SITE_URL: "https://0x.tightbucket.workers.dev", OWNER_NAME: "Sam", OWNER_EMAIL: "sam@x.com", APP_SECRET: "x".repeat(32), DEV_MODE: "false", EMAIL_DAILY_CAP: "400", LLM_MODEL: "@cf/meta/llama-3.1-8b-instruct-fp8-fast" };
beforeEach(async () => { const d = await makeD1(); q = d.q; env = { DB: d.DB, ...base }; _resetQuotaState(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const F = (id: string, pass: boolean, severity: Finding["severity"] = "med"): Finding =>
  ({ checkId: id, title: `Title ${id}`, pass, severity, weight: 1, metric: `m-${id}`, evidence: `evidence ${id}`, fix: `fix ${id}` });
const findings = [F("a", true, "high"), F("b", false, "low"), F("c", false, "high"), ...Array.from({ length: 35 }, (_, i) => F(`x${i}`, i % 3 === 0))];
const result = { module: "saas" as const, url: "https://acme.io/", domain: "acme.io", score: 61, findings, checksVersion: "t", facts: { title: "Acme", psi: { performance: 30 }, dns: { dmarcPolicy: null } } };
const setUsage = (cols: Record<string, number>) => {
  const keys = Object.keys(cols);
  q(`INSERT OR REPLACE INTO quota_daily (day, ${keys.join(", ")}) VALUES (?, ${keys.map(() => "?").join(", ")})`, utcDay(), ...Object.values(cols));
  _resetQuotaState();
};

describe("findings on the audit row", () => {
  it("round-trips through gzip; passing checks drop the fix text", async () => {
    const z = await packFindings(findings);
    expect(z.length).toBeLessThan(JSON.stringify(findings).length / 3); // compressed
    const back = await unpackFindings(z);
    expect(back).toHaveLength(findings.length);
    expect(back.find((f) => f.checkId === "c")).toMatchObject({ pass: false, severity: "high", fix: "fix c", metric: "m-c" });
    expect(back.find((f) => f.checkId === "a")?.fix).toBe("");
    expect(JSON.parse(checksMap(findings))).toMatchObject({ a: 1, b: 0, c: 0 });
    expect(await unpackFindings("not base64 gzip")).toEqual([]);
  });

  it("an audit costs a handful of row writes (was ~115), and loads in report order", async () => {
    meter.writes = 0;
    const a = await persistAudit(env, result as any, { url: "acme.io", module: "saas", source: "auto", summary: "s", contacts: [{ email: "hi@acme.io", quality: 2, url: "https://acme.io/contact" }] });
    expect(meter.writes).toBeLessThanOrEqual(6); // company + audit + 2 signals + contact (+ index rows on D1)
    expect(q("SELECT name FROM sqlite_master WHERE name = 'findings'")).toHaveLength(0);
    const back = await loadAudit(env, a.slug);
    expect(back!.findings).toHaveLength(findings.length);
    expect(back!.findings.slice(0, 2).map((f) => f.checkId)).toEqual(["c", "x1"]); // failing+high first
    expect(back!.findings.every((f, i, arr) => i === 0 || Number(arr[i - 1].pass) <= Number(f.pass))).toBe(true);
  });

  it("migration 0005 carries legacy findings rows onto the audit row", async () => {
    const d = await makeD1({ upTo: "0004" });
    d.q("INSERT INTO audits (slug, domain, url, module, score) VALUES ('old-1', 'old.com', 'https://old.com/', 'ecom', 40)");
    d.q("INSERT INTO findings (audit_id, check_id, title, pass, severity, metric, evidence, fix) VALUES (1, 'k1', 'Kay one', 0, 'high', '9s', 'slow', 'Compress images')");
    d.q("INSERT INTO findings (audit_id, check_id, title, pass, severity, metric, evidence, fix) VALUES (1, 'k2', 'Kay two', 1, 'low', 'ok', 'fine', '')");
    d.migrate("0005");
    const e = { DB: d.DB, ...base };
    const a = await loadAudit(e as any, "old-1");
    expect(a!.findings.map((f) => [f.checkId, f.pass, f.fix])).toEqual([["k1", false, "Compress images"], ["k2", true, ""]]);
    expect(JSON.parse(d.q("SELECT checks FROM audits")[0].checks)).toEqual({ k1: 0, k2: 1 });
  });
});

describe("quota governor", () => {
  it("flushes measured usage as ONE row per day, adding up", async () => {
    meter.reads = 1200; meter.writes = 20; meter.neurons = 4.5;
    await flushMeter(env); // not worth a write yet (< 25 writes, < 10 neurons, < 10 minutes)
    expect(q("SELECT * FROM quota_daily")).toHaveLength(0);
    await flushMeter(env, true);
    meter.writes += 10;
    await flushMeter(env, true);
    const rows = q("SELECT * FROM quota_daily");
    expect(rows).toHaveLength(1);
    expect(rows[0].d1w).toBeGreaterThanOrEqual(30);
    expect(rows[0].d1r).toBeGreaterThanOrEqual(1200);
    expect(rows[0].ai).toBe(4.5);
  });

  it("an idle meter goes idle: no flush loop, the save counts its own write once", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const t0 = Date.now(); vi.setSystemTime(t0); _resetQuotaState();
    meter.reads = 6; // one idle cron tick
    await flushMeter(env); // reads only, < 30 min since the last save → nothing written
    expect(q("SELECT * FROM quota_daily")).toHaveLength(0);
    vi.setSystemTime(t0 + 31 * 60_000);
    await flushMeter(env);
    expect(q("SELECT d1r, d1w FROM quota_daily")[0]).toMatchObject({ d1r: 6, d1w: 1 }); // +1 = this upsert
    expect(meter.writes).toBe(0); // the save did NOT re-queue its own write
    vi.setSystemTime(t0 + 32 * 60_000);
    await flushMeter(env); // nothing pending at all → no write
    vi.setSystemTime(t0 + 120 * 60_000);
    await flushMeter(env);
    expect(q("SELECT d1w FROM quota_daily")[0].d1w).toBe(1);
  });

  it("pending writes are saved within 10 minutes; big deltas at once", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const t0 = Date.now(); vi.setSystemTime(t0); _resetQuotaState();
    meter.writes = 3;
    await flushMeter(env);
    expect(q("SELECT * FROM quota_daily")).toHaveLength(0);
    vi.setSystemTime(t0 + 11 * 60_000);
    await flushMeter(env);
    expect(q("SELECT d1w FROM quota_daily")[0].d1w).toBe(4);
    meter.writes = 25;
    await flushMeter(env);
    expect(q("SELECT d1w FROM quota_daily")[0].d1w).toBe(30);
  });

  it("the 30-minute reconcile saves Cloudflare's numbers, the meter and the heartbeat in ONE write", async () => {
    _resetQuotaState();
    meter.reads = 40; meter.writes = 2;
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ data: { viewer: { accounts: [{
      w: [{ sum: { requests: 10 } }], d: [{ sum: { rowsRead: 5, rowsWritten: 3 } }], ai: [{ sum: { totalNeurons: 0 } }] }] } } })));
    await reconcileWithCloudflare({ ...env, CF_ANALYTICS_TOKEN: "t", CF_ACCOUNT_ID: "acc", D1_DATABASE_ID: "db" });
    const row = q("SELECT * FROM quota_daily")[0];
    expect(row).toMatchObject({ d1w: 3, cf_d1w: 3, cf_req: 10 });
    expect(row.d1r).toBeGreaterThanOrEqual(40);
    expect(row.beat).toBeTruthy();
    expect(meter.writes).toBe(0);
  });

  it("paces background work across the UTC day; visitors get the full 20%", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(`${new Date().toISOString().slice(0, 10)}T01:00:00Z`));
    setUsage({ d1w: 5000 });
    expect((await canBackground(env)).ok).toBe(false); // 01:00 → allowance ≈ 1,167 writes
    expect(await canInteractive(env, { d1w: 20 })).toBe(true);
    vi.setSystemTime(new Date(`${new Date().toISOString().slice(0, 10)}T23:00:00Z`));
    _resetQuotaState();
    expect((await canBackground(env)).ok).toBe(true); // 23:00 → 14,000
    setUsage({ d1w: 0 });
    q("UPDATE quota_daily SET d1w = ?", BUDGET.d1w); _resetQuotaState();
    expect(await canInteractive(env, { d1w: 20 })).toBe(false);
  });

  it("uses the higher of its own meter and Cloudflare's analytics", async () => {
    setUsage({ d1w: 100, d1r: 50 });
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ data: { viewer: { accounts: [{
      w: [{ sum: { requests: 900 } }], d: [{ sum: { rowsRead: 40, rowsWritten: 7000 } }], ai: [{ sum: { totalNeurons: 12 } }] }] } } })));
    await reconcileWithCloudflare({ ...env, CF_ANALYTICS_TOKEN: "t", CF_ACCOUNT_ID: "acc", D1_DATABASE_ID: "db" });
    const u = await usage(env);
    expect(u).toMatchObject({ d1w: 7000, req: 900, ai: 12 });
    expect(u.d1r).toBeGreaterThanOrEqual(50); // own meter (it also counts the governor's own reads)
  });

  it("over budget: anonymous audits reuse a recent report or say 'try after 00:00 UTC'; nothing is fetched", async () => {
    await persistAudit(env, result as any, { url: "acme.io", module: "saas", source: "instant", summary: "s" });
    q("INSERT INTO quota_daily (day, d1w) VALUES (?, ?)", utcDay(), BUDGET.d1w); _resetQuotaState();
    const fetchSpy = vi.fn(); vi.stubGlobal("fetch", fetchSpy);
    const reused = await runAudit(env, { url: "https://acme.io", module: "saas", source: "instant" });
    expect(reused.domain).toBe("acme.io");
    await expect(runAudit(env, { url: "https://other.io", module: "saas", source: "instant" })).rejects.toMatchObject({ status: 503 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("paused prospecting still runs customer jobs (monitors), and finished jobs are deleted", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(`${new Date().toISOString().slice(0, 10)}T01:00:00Z`));
    setUsage({ d1w: 5000 });
    q("INSERT INTO jobs (type, payload_json, run_after) VALUES ('audit', '{\"companyId\":1,\"domain\":\"a.com\",\"module\":\"saas\"}', '2000-01-01 00:00:00')");
    q("INSERT INTO jobs (type, payload_json, run_after) VALUES ('monitor', '{\"monitorId\":999}', '2000-01-01 00:00:00')");
    const r = await runJobs(env, 2);
    expect(r.done).toBe(1);
    expect(q("SELECT type, status FROM jobs")).toEqual([{ type: "audit", status: "pending" }]);
    q("UPDATE quota_daily SET d1w = ?", BUDGET.d1w); _resetQuotaState();
    expect((await runJobs(env, 2)).paused).toMatch(/d1w/);
  });

  it("an idle job-queue minute writes nothing", async () => {
    meter.writes = 0;
    await runJobs(env, 2);
    expect(meter.writes).toBe(0);
  });
});

describe("mail budget: one query per run", () => {
  it("enforces the cold cap and the transactional reserve from a single grouped count", async () => {
    for (let i = 0; i < 40; i++) q("INSERT INTO outbox (to_email, subject, body_text, class, priority, status, sent_at) VALUES (?, 's', 'b', 'cold', 4, 'sent', datetime('now','-1 hour'))", `p${i}@x.com`);
    const b = await mailBudget(env);
    expect(b.check("cold")).toMatchObject({ ok: false, reason: "cold cap" });
    expect(b.check("transactional").ok).toBe(true);
    for (let i = 0; i < 320; i++) b.record("nurture");
    expect(b.check("nurture")).toMatchObject({ ok: false });
    expect(b.check("reply").ok).toBe(true);
    for (let i = 0; i < 40; i++) b.record("reply");
    expect(b.check("transactional")).toMatchObject({ ok: false, reason: "daily cap" });
  });
});

describe("Workers AI metering", () => {
  it("meters real neurons, and stops calling the model once the budget is spent", async () => {
    const run = vi.fn(async () => ({ response: "A tidy two sentence summary that is long enough.", usage: { prompt_tokens: 300, completion_tokens: 60 } }));
    const e = { ...env, AI: { run } };
    const out = await generate(e, { system: "s", prompt: "p", maxTokens: 100, priority: "interactive" });
    expect(out).toMatch(/summary/);
    expect(meter.neurons).toBeCloseTo(neuronsFor(base.LLM_MODEL, 300, 60), 5);
    expect(neuronsFor(base.LLM_MODEL, 300, 60)).toBeLessThan(4); // a summary costs ~3 neurons (was ~20 on the non-fast 8B)
    q("INSERT INTO quota_daily (day, ai) VALUES (?, ?)", utcDay(), BUDGET.ai); _resetQuotaState();
    expect(await generate(e, { system: "s", prompt: "p", priority: "interactive" })).toBeNull();
    expect(run).toHaveBeenCalledTimes(1);
    expect(await canUseAi(env, 1, "background")).toBe(false);
  });
});
