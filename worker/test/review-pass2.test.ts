// Regression tests for the second full review pass (findings 33–43 in the review log).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeD1 } from "./helpers/d1";
import { connFromStreams } from "../src/mail/wire";
import { SmtpError, SmtpSession } from "../src/mail/smtp";
import { wantsErasure, ingest } from "../src/mail/triage";
import { handleEvent } from "../src/webhooks/whop";
import { deleteDataFor } from "../src/lib/privacy";
import { portalApp } from "../src/portal/routes";
import { adminApi } from "../src/admin/routes";
import { HttpError } from "../src/lib/http";

const SITE = "https://tightbucket.com";
const PLAN_MAP = JSON.stringify({ plan_FREE: "free", plan_PRO: "pro", plan_AG: "agency", plan_SPRINT: "sprint" });
let env: any, q: (sql: string, ...b: unknown[]) => any[];
const ctx = { waitUntil: () => {} } as any;

beforeEach(async () => {
  const d = await makeD1();
  q = d.q;
  env = { DB: d.DB, SITE_URL: SITE, OWNER_NAME: "Sam", OWNER_EMAIL: "sam@example.org", APP_SECRET: "s".repeat(32), DEV_MODE: "false",
    WHOP_APP_ID: "REPLACE_WITH_WHOP_APP_ID", WHOP_PLAN_MAP: PLAN_MAP, WHOP_FREE_URL: "https://whop.com/x/free", EMAIL_DAILY_CAP: "400" };
});
afterEach(() => vi.unstubAllGlobals());

describe("#33 portal sign-in links: global daily cap on top of the per-address cap", () => {
  it("stops sending after 60 links a day across all addresses, with the same reply", async () => {
    for (let i = 0; i < 70; i++) q("INSERT INTO members (whop_user_id, email, plan, status) VALUES (?, ?, 'free', 'active')", `user_${i}`, `m${i}@example.com`);
    for (let i = 0; i < 70; i++) {
      const r = await portalApp(new Request(`${SITE}/app/auth/email`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin: SITE, "cf-connecting-ip": "203.0.113.9" }, body: `email=m${i}%40example.com` }), env, ctx, "/app/auth/email");
      expect(r.headers.get("location")).toContain("sent=1");
    }
    expect(q("SELECT COUNT(*) AS n FROM outbox")[0].n).toBe(60);
  });
});

describe("#34 HEAD on portal pages", () => {
  it("answers like GET (login page 200, dashboard redirects to sign-in), never 404", async () => {
    const login = await portalApp(new Request(`${SITE}/app/login`, { method: "HEAD" }), env, ctx, "/app/login");
    expect(login.status).toBe(200);
    const root = await portalApp(new Request(`${SITE}/app/`, { method: "HEAD" }), env, ctx, "/app/");
    expect(root.status).toBe(303);
    expect(root.headers.get("location")).toBe("/app/login");
  });
});

describe("#35 erasure only on an explicit request", () => {
  it.each([
    ["Re: x", "delete", true],
    ["Re: x", "Delete please.", true],
    ["Re: x", "Unsubscribe me and delete my data", true],
    ["Re: x", "please erase all of my personal information", true],
    ["Re: x", "GDPR erasure request", true],
    ["Re: x", "How do I delete a monitor? Also unsubscribe me from the newsletter", false],
    ["Re: x", "unsubscribe. we deleted the old page anyway", false],
    ["Re: x", "stop", false],
  ])("%s / %j → %s", (s, b, want) => expect(wantsErasure(s, b)).toBe(want));

  it("an LLM-classified unsubscribe that merely mentions 'delete' opts out but keeps the member's data", async () => {
    q("INSERT INTO members (id, whop_user_id, email, plan, status) VALUES (5, 'user_5', 'kim@shop.io', 'free', 'inactive')");
    q("INSERT INTO monitors (member_id, url, domain, module, active) VALUES (5, 'https://shop.io/', 'shop.io', 'ecom', 1)");
    env.AI = { run: async () => ({ response: "unsubscribe" }) };
    const ok = await ingest(env, { key: "k1", threadId: "t1", from: "kim@shop.io", subject: "Re: your site", snippet: "Can you delete my old monitor and stop the newsletter emails, thanks", mailbox: null } as any, []);
    expect(ok).toBe(true);
    expect(q("SELECT email FROM members WHERE id = 5")[0].email).toBe("kim@shop.io");
    expect(q("SELECT active FROM monitors WHERE member_id = 5")[0].active).toBe(1);
    expect(q("SELECT COUNT(*) AS n FROM optouts WHERE email = 'kim@shop.io'")[0].n).toBe(1);
  });
});

describe("#36 SMTP: a dead socket during RSET doesn't hide the real rejection", () => {
  it("a 550 bad recipient is still a permanent 'recipient' failure when the server hangs up", async () => {
    const enc = new TextEncoder();
    let ctrl!: ReadableStreamDefaultController<Uint8Array>;
    const readable = new ReadableStream<Uint8Array>({ start(c) { ctrl = c; c.enqueue(enc.encode("220 hi\r\n")); } });
    const writable = new WritableStream<Uint8Array>({
      write(chunk) {
        const s = new TextDecoder().decode(chunk);
        if (s.startsWith("EHLO")) ctrl.enqueue(enc.encode("250-x\r\n250 AUTH PLAIN\r\n"));
        else if (s.startsWith("AUTH")) ctrl.enqueue(enc.encode("235 ok\r\n"));
        else if (s.startsWith("MAIL")) ctrl.enqueue(enc.encode("250 ok\r\n"));
        else if (s.startsWith("RCPT")) { ctrl.enqueue(enc.encode("550 5.1.1 no such user\r\n")); }
        else if (s.startsWith("RSET")) { ctrl.close(); throw new Error("broken pipe"); } // server dropped the connection
      },
    });
    const s = await SmtpSession.handshake(connFromStreams(readable, writable, 1000), { user: "a@gmail.com", pass: "p" });
    const err = await s.send("a@gmail.com", "ghost@x.com", "Subject: hi\r\n\r\nhello").catch((e) => e);
    expect(err).toBeInstanceOf(SmtpError);
    expect((err as SmtpError).failure).toBe("recipient");
    expect((err as SmtpError).permanent).toBe(true);
  });
});

describe("#37/#38 Whop webhooks respect comped accounts; $0 payments aren't conversions", () => {
  const ev = (type: string, id: string, plan: string, extra: Record<string, unknown> = {}) =>
    handleEvent(env, { type, data: { id, user: { id: "user_c", email: "comp@example.com", name: "C" }, plan: { id: plan }, ...extra } });
  const row = () => q("SELECT plan, status FROM members WHERE id = 9")[0];
  beforeEach(() => {
    // A comped Agency portal account that has been linked to a Whop user (Sign in with Whop claim).
    q("INSERT INTO members (id, whop_user_id, email, plan, status, comped, comp_plan) VALUES (9, 'user_c', 'comp@example.com', 'agency', 'active', 1, 'agency')");
  });

  it("buying then cancelling Pro never lowers the comp", async () => {
    await ev("membership.activated", "mem_p", "plan_PRO");
    expect(row()).toMatchObject({ plan: "agency", status: "active" });
    await ev("membership.deactivated", "mem_p", "plan_PRO");
    expect(row()).toMatchObject({ plan: "agency", status: "active" });
  });

  it("a comped Pro who buys Agency gets Agency, and falls back to Pro (not free) when it ends", async () => {
    q("UPDATE members SET plan = 'pro', comp_plan = 'pro' WHERE id = 9");
    await ev("membership.activated", "mem_a", "plan_AG");
    expect(row()).toMatchObject({ plan: "agency", status: "active" });
    await ev("membership.went_invalid", "mem_a", "plan_AG");
    expect(row()).toMatchObject({ plan: "pro", status: "active" });
  });

  it("a failed payment never marks a comped account past due", async () => {
    await ev("payment.failed", "pay_x", "plan_AG", { total: 149 });
    expect(row()).toMatchObject({ plan: "agency", status: "active" });
  });

  it("$0 payments don't activate a referral; payments without an id aren't stored twice", async () => {
    q("INSERT INTO members (id, whop_user_id, email, plan, status) VALUES (20, 'user_r', 'ref@example.com', 'pro', 'active')");
    q("INSERT INTO referrals (referrer_member_id, referred_member_id, code, status) VALUES (20, 9, 'abc', 'pending')");
    await ev("payment.succeeded", "pay_0", "plan_FREE", { total: 0 });
    expect(q("SELECT status FROM referrals")[0].status).toBe("pending");
    await handleEvent(env, { type: "payment.succeeded", data: { user: { id: "user_c" }, membership: { id: "m1" }, plan: { id: "plan_PRO" }, total: 39 } });
    await handleEvent(env, { type: "payment.succeeded", data: { user: { id: "user_c" }, membership: { id: "m1" }, plan: { id: "plan_PRO" }, total: 39 } });
    expect(q("SELECT COUNT(*) AS n FROM payments WHERE whop_payment_id IS NULL")[0].n).toBe(0);
  });
});

describe("#39 cockpit touch update validates before writing", () => {
  it("a bad LinkedIn URL returns 400 and leaves the card's status unchanged", async () => {
    q("INSERT INTO companies (id, domain) VALUES (1, 'acme.io')");
    q("INSERT INTO touches (id, company_id, channel, status) VALUES (1, 1, 'linkedin', 'queued')");
    const e2 = { ...env, DEV_MODE: "true" };
    const req = new Request("http://localhost:8787/admin/api/touches/1", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "tightbucket-cockpit", origin: "http://localhost:8787" }, body: JSON.stringify({ status: "sent", linkedinUrl: "https://evil.example/x" }) });
    const err = await adminApi(req, e2, ctx).catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).status).toBe(400);
    expect(q("SELECT status FROM touches WHERE id = 1")[0].status).toBe("queued");
  });
});

describe("#40 data deletion covers every account with the address", () => {
  it("scrubs both a Whop member row and a portal row that share an email", async () => {
    q("INSERT INTO members (id, whop_user_id, email, plan, status) VALUES (30, 'user_x', 'dup@example.com', 'free', 'inactive')");
    q("INSERT INTO members (id, whop_user_id, email, plan, status, password_hash) VALUES (31, NULL, 'Dup@Example.com', 'free', 'inactive', 'pbkdf2$1$a$b')");
    await deleteDataFor(env, "dup@example.com");
    expect(q("SELECT COUNT(*) AS n FROM members WHERE email IS NOT NULL")[0].n).toBe(0);
    expect(q("SELECT password_hash FROM members WHERE id = 31")[0].password_hash).toBeNull();
  });
});

describe("#43 cockpit header never shows the OWNER_NAME template value", () => {
  it("/admin/api/me falls back to 'Owner'", async () => {
    const e2 = { ...env, DEV_MODE: "true", OWNER_NAME: "REPLACE_WITH_YOUR_FIRST_NAME" };
    const r = await adminApi(new Request("http://localhost:8787/admin/api/me"), e2, ctx);
    expect(((await r.json()) as any).name).toBe("Owner");
  });
});
