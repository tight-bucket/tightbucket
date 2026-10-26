// Regression tests for the line-by-line audit: each block pins a bug that was found and fixed.
import { beforeEach, describe, expect, it } from "vitest";
import { makeD1 } from "./helpers/d1";
import { handleEvent } from "../src/webhooks/whop";
import { goRedirect } from "../src/api/public";
import { safeTarget } from "../src/audit/fetchPage";
import { HttpError, readObject, str } from "../src/lib/http";
import { normalizeUrl, emailOnDomain, safeJson } from "../src/lib/util";
import { processOutbox } from "../src/mail/outbox";
import { runJobs } from "../src/jobs";

const PLAN_MAP = JSON.stringify({ plan_FREE: "free", plan_PRO: "pro", plan_AG: "agency", plan_SPRINT: "sprint" });
let env: any, q: (sql: string, ...b: unknown[]) => any[];

beforeEach(async () => {
  const d = await makeD1();
  q = d.q;
  const kv = new Map<string, string>();
  const KV = { get: async (k: string) => kv.get(k) ?? null, put: async (k: string, v: string) => { kv.set(k, v); }, delete: async (k: string) => { kv.delete(k); } };
  env = { DB: d.DB, KV, WHOP_PLAN_MAP: PLAN_MAP, SITE_URL: "https://tightbucket.com", OWNER_NAME: "Sam", OWNER_EMAIL: "sam@tightbucket.com", APP_SECRET: "x".repeat(32), DEV_MODE: "false", EMAIL_DAILY_CAP: "400" };
});

const mem = (type: string, id: string, plan: string, extra: Record<string, unknown> = {}) =>
  handleEvent(env, { type, data: { id, user: { id: "user_1", email: "Pat@Shop.com", name: "Pat" }, plan: { id: plan }, ...extra } });
const member = () => q("SELECT plan, status, whop_membership_id FROM members WHERE whop_user_id = 'user_1'")[0];

describe("Whop entitlements: plan = highest live membership", () => {
  it("Free pass + Pro: Pro wins, and the Free pass ending later leaves Pro alone", async () => {
    await mem("membership.activated", "mem_free", "plan_FREE");
    await mem("membership.activated", "mem_pro", "plan_PRO");
    expect(member()).toMatchObject({ plan: "pro", status: "active" });
    await mem("membership.deactivated", "mem_free", "plan_FREE");
    expect(member()).toMatchObject({ plan: "pro", status: "active", whop_membership_id: "mem_pro" });
  });
  it("a late lower-tier activation never downgrades a payer", async () => {
    await mem("membership.activated", "mem_pro", "plan_PRO");
    await mem("membership.activated", "mem_free", "plan_FREE");
    expect(member().plan).toBe("pro");
  });
  it("Agency → Pro downgrade: when Agency ends, the member keeps Pro (not free)", async () => {
    await mem("membership.activated", "mem_ag", "plan_AG");
    await mem("membership.activated", "mem_pro", "plan_PRO"); // bought while Agency still runs to period end
    expect(member().plan).toBe("agency");
    await mem("membership.deactivated", "mem_ag", "plan_AG");
    expect(member()).toMatchObject({ plan: "pro", status: "active", whop_membership_id: "mem_pro" });
  });
  it("the last live membership ending drops to free/inactive and pauses extra monitors (oldest kept)", async () => {
    await mem("membership.activated", "mem_pro", "plan_PRO");
    const id = q("SELECT id FROM members")[0].id;
    for (let i = 0; i < 4; i++) q("INSERT INTO monitors (member_id, url, domain, module) VALUES (?, ?, ?, 'saas')", id, `https://s${i}.com/`, `s${i}.com`);
    await mem("membership.deactivated", "mem_pro", "plan_PRO");
    expect(member()).toMatchObject({ plan: "free", status: "inactive" });
    expect(q("SELECT domain FROM monitors WHERE active = 1").map((r) => r.domain)).toEqual(["s0.com"]);
  });
  it("Sprint purchases never touch plan or status", async () => {
    await mem("membership.activated", "mem_pro", "plan_PRO");
    await mem("membership.activated", "mem_sp", "plan_SPRINT");
    await mem("membership.deactivated", "mem_sp", "plan_SPRINT");
    expect(member()).toMatchObject({ plan: "pro", status: "active" });
  });
  it("payment failed → past_due only for the current plan; success restores active", async () => {
    await mem("membership.activated", "mem_pro", "plan_PRO");
    await handleEvent(env, { type: "payment.failed", data: { id: "pay_s", user: { id: "user_1" }, plan: { id: "plan_SPRINT" }, total: 300 } });
    expect(member().status).toBe("active");
    await handleEvent(env, { type: "payment.failed", data: { id: "pay_1", user: { id: "user_1" }, plan: { id: "plan_PRO" }, total: 39 } });
    expect(member().status).toBe("past_due");
    await handleEvent(env, { type: "payment.succeeded", data: { id: "pay_1", user: { id: "user_1" }, plan: { id: "plan_PRO" }, usd_total: 39 } });
    expect(member().status).toBe("active");
    expect(q("SELECT amount_cents, status FROM payments WHERE whop_payment_id = 'pay_1'")[0]).toEqual({ amount_cents: 3900, status: "succeeded" });
  });
  it("a payment that arrives before any membership event still creates and links the member", async () => {
    await handleEvent(env, { type: "payment.succeeded", data: { id: "pay_9", user: { id: "user_1", email: "p@x.com" }, plan: { id: "plan_PRO" }, total: 39 } });
    expect(q("SELECT p.member_id IS NOT NULL AS linked FROM payments p")[0].linked).toBe(1);
  });
});

describe("goRedirect", () => {
  it("only resolves its own keys: prototype names fall back to the home page", async () => {
    for (const key of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      const r = await goRedirect(new Request(`https://tightbucket.com/go/${key}`), env, key);
      expect(r.status).toBeGreaterThanOrEqual(300);
      expect(r.status).toBeLessThan(400);
      expect(new URL(r.headers.get("location")!, "https://tightbucket.com").pathname).toBe("/");
    }
  });
});

describe("input coercion and SSRF guards", () => {
  it("readObject rejects arrays/primitives and str() coerces safely", async () => {
    const mk = (b: string) => new Request("https://x/", { method: "POST", body: b, headers: { "content-type": "application/json" } });
    await expect(readObject(mk("[1,2]"))).rejects.toBeInstanceOf(HttpError);
    await expect(readObject(mk("\"x\""))).rejects.toBeInstanceOf(HttpError);
    expect(await readObject(mk('{"url":"a.com"}'))).toEqual({ url: "a.com" });
    expect(str({ evil: true })).toBe("");
    expect(str(42)).toBe("42");
    expect(str("x".repeat(5000), 10)).toHaveLength(10);
  });
  it("safeTarget and normalizeUrl throw HttpError(400), never a raw TypeError (→ 500)", () => {
    for (const bad of ["http://127.0.0.1/", "http://localhost/", "http://10.0.0.1/", "http://[::1]/", "file:///etc/passwd", "http://169.254.169.254/latest"]) {
      let err: unknown;
      try { safeTarget(env, bad); } catch (e) { err = e; }
      expect(err, bad).toBeInstanceOf(HttpError);
      expect((err as HttpError).status).toBe(400);
    }
    for (const bad of ["", "   ", "http://", "::::", {} as any]) expect(() => normalizeUrl(bad)).toThrow(HttpError);
  });
  it("emailOnDomain requires an exact host or a real subdomain", () => {
    expect(emailOnDomain("a@shop.com", "shop.com")).toBe(true);
    expect(emailOnDomain("a@mail.shop.com", "shop.com")).toBe(true);
    expect(emailOnDomain("a@evilshop.com", "shop.com")).toBe(false);
    expect(emailOnDomain("a@shop.com.evil.io", "shop.com")).toBe(false);
  });
  it("safeJson never throws", () => {
    expect(safeJson("{bad", { ok: 1 })).toEqual({ ok: 1 });
    expect(safeJson(null, [])).toEqual([]);
  });
});

describe("outbox resilience", () => {
  const queue = (cls = "transactional") => q("INSERT INTO outbox (to_email, subject, body_text, class, priority) VALUES ('a@b.com', 's', 'hi', ?, 1)", cls);
  beforeEach(() => { q("INSERT INTO settings (key, value) VALUES ('google_status', 'ok')"); });
  it("a connection problem (token unusable) keeps the mail pending and backs off, instead of failing it", async () => {
    queue();
    const s = await processOutbox(env, 5);
    const row = q("SELECT status, send_after > datetime('now') AS later FROM outbox")[0];
    expect(row).toEqual({ status: "pending", later: 1 });
    expect(s).toMatchObject({ sent: 0, failed: 0, deferred: 1 });
  });
  it("kill_cold holds already-queued cold mail", async () => {
    q("INSERT INTO settings (key, value) VALUES ('kill_cold', '1')");
    q("INSERT INTO settings (key, value) VALUES ('postal_address', '1 Main St')");
    queue("cold");
    const s = await processOutbox(env, 5);
    expect(q("SELECT status FROM outbox")[0].status).toBe("pending");
    expect(s.deferred).toBeGreaterThanOrEqual(1);
  });
});

describe("job queue", () => {
  it("unknown job types and corrupt payloads fail permanently (no silent 'done', no retry storm)", async () => {
    q("INSERT INTO jobs (type, payload_json) VALUES ('nope', '{}'), ('audit', '{oops')");
    const r = await runJobs(env, 5);
    expect(r).toEqual({ done: 0, failed: 2 });
    expect(q("SELECT status FROM jobs").map((x) => x.status)).toEqual(["failed", "failed"]);
  });
});

describe("cockpit API validation", async () => {
  const { adminApi } = await import("../src/admin/routes");
  const call = async (path: string, body?: unknown) => {
    const init: RequestInit = body === undefined ? {} : { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", "x-requested-with": "tightbucket-cockpit" } };
    try {
      const r = await adminApi(new Request(`http://localhost:8787/admin/api/${path}`, init), { ...env, DEV_MODE: "true" }, {} as any);
      return { status: r.status, body: await r.json() };
    } catch (e) { return { status: e instanceof HttpError ? e.status : 500, body: { error: String(e) } }; }
  };
  it("content: channel whitelist, required body, scheduledFor normalised to D1 time", async () => {
    expect((await call("content", { channel: "myspace", body: "x" })).status).toBe(400);
    expect((await call("content", { channel: "linkedin", body: "   " })).status).toBe(400);
    expect((await call("content", { channel: "linkedin", body: "Hi", scheduledFor: "2026-11-01T09:30:00.000Z" })).status).toBe(200);
    expect(q("SELECT status, scheduled_for FROM content_items")[0]).toEqual({ status: "scheduled", scheduled_for: "2026-11-01 09:30:00" });
    expect((await call("content", { channel: "x", body: "Hi", scheduledFor: "next tuesday-ish" })).status).toBe(400);
  });
  it("content: 404 for a missing item, Post now only for LinkedIn, Mark posted still works", async () => {
    expect((await call("content/999", { postNow: true })).status).toBe(404);
    q("INSERT INTO content_items (channel, body) VALUES ('x', 'tweet')");
    const id = q("SELECT id FROM content_items")[0].id;
    expect((await call(`content/${id}`, { postNow: true })).status).toBe(400);
    expect((await call(`content/${id}`, { status: "posted" })).status).toBe(200);
    expect((await call(`content/${id}`, { status: "hacked" })).status).toBe(400);
    expect((await call("content/abc", { status: "draft" })).status).toBe(400);
  });
  it("settings: numeric cap validated, kill switches normalised", async () => {
    expect((await call("settings", { key: "linkedin_daily_cap", value: "lots" })).status).toBe(400);
    expect((await call("settings", { key: "linkedin_daily_cap", value: "12" })).status).toBe(200);
    expect((await call("settings", { key: "kill_cold", value: "true" })).status).toBe(200);
    expect(q("SELECT value FROM settings WHERE key = 'kill_cold'")[0].value).toBe("1");
    expect((await call("settings", { key: "google_status", value: "ok" })).status).toBe(400);
  });
  it("inbox: the cockpit's 'Sent in Gmail' and 'Skip' statuses are accepted; junk becomes skipped", async () => {
    q("INSERT INTO email_threads (gmail_message_id, gmail_thread_id, from_email, subject) VALUES ('m1', 't1', 'a@b.com', 'Hi')");
    expect((await call("inbox/1", { status: "sent" })).status).toBe(200);
    expect(q("SELECT status FROM email_threads")[0].status).toBe("sent");
    expect((await call("inbox/1", { status: "<script>" })).status).toBe(200);
    expect(q("SELECT status FROM email_threads")[0].status).toBe("skipped");
  });
  it("contacts: junk domain → 400 (not 500), bad email → 400", async () => {
    expect((await call("contacts", { domain: "" })).status).toBe(400);
    expect((await call("contacts", { domain: "::::" })).status).toBe(400);
    expect((await call("contacts", { domain: "acme.com", email: "not-an-email" })).status).toBe(400);
    expect((await call("contacts", { domain: "acme.com", email: "Jo@Acme.com" })).status).toBe(200);
    expect(q("SELECT email FROM contacts")[0].email).toBe("jo@acme.com");
  });
  it("health reports a numeric email cap even when the var is unset", async () => {
    const r = await adminApi(new Request("http://localhost:8787/admin/api/health"), { ...env, DEV_MODE: "true", EMAIL_DAILY_CAP: undefined }, {} as any);
    expect(((await r.json()) as any).email.cap).toBe(400);
  });
});

describe("referral codes", async () => {
  const { recordReferral, ensureRefCode } = await import("../src/growth/referrals");
  it("rejects unknown, own, second and mutual codes", async () => {
    q("INSERT INTO members (whop_user_id) VALUES ('a'), ('b'), ('c')");
    const [a, b, c] = q("SELECT id FROM members ORDER BY id").map((r) => r.id);
    const codeA = await ensureRefCode(env, a), codeB = await ensureRefCode(env, b), codeC = await ensureRefCode(env, c);
    expect(await recordReferral(env, "NOPE123", b)).toBe("unknown");
    expect(await recordReferral(env, codeB, b)).toBe("self");
    expect(await recordReferral(env, codeA, b)).toBe("ok");
    expect(await recordReferral(env, codeC, b)).toBe("already");
    expect(await recordReferral(env, codeB, a)).toBe("mutual");
  });
});
