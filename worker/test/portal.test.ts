// Customer portal (/app): sign-in (email link, password, Whop OAuth), sessions, CSRF/origin checks, dashboard parity.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeD1 } from "./helpers/d1";
import { HttpError } from "../src/lib/http";
import { portalApp } from "../src/portal/routes";
import { hashPassword } from "../src/admin/owner-auth";
import { deleteDataFor } from "../src/lib/privacy";
import { strToB64url } from "../src/lib/crypto";

const SITE = "https://tightbucket.pages.dev";
let env: any, q: (sql: string, ...b: unknown[]) => any[];
const waits: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => waits.push(p) } as any;

beforeEach(async () => {
  const d = await makeD1();
  q = d.q;
  env = { DB: d.DB, SITE_URL: SITE, OWNER_NAME: "Sam", OWNER_EMAIL: "sam@example.org", APP_SECRET: "s".repeat(32), DEV_MODE: "false",
    WHOP_APP_ID: "REPLACE_WITH_WHOP_APP_ID", WHOP_PLAN_MAP: "{}", WHOP_FREE_URL: "https://whop.com/x/free" };
  q("INSERT INTO members (id, whop_user_id, email, name, plan, status) VALUES (1, 'user_abc', 'Pat@Example.com', 'Pat Lee', 'pro', 'active')");
});
afterEach(() => vi.unstubAllGlobals());

type Res = { status: number; location: string; cookies: string[]; body: string };
async function call(path: string, o: { method?: string; form?: Record<string, string>; cookie?: string; origin?: string | null; ip?: string; e?: any } = {}): Promise<Res> {
  const headers: Record<string, string> = { "cf-connecting-ip": o.ip || "198.51.100.7" };
  if (o.cookie) headers.cookie = o.cookie;
  const method = o.method || (o.form ? "POST" : "GET");
  if (method === "POST") { headers["content-type"] = "application/x-www-form-urlencoded"; if (o.origin !== null) headers.origin = o.origin ?? SITE; }
  const req = new Request(SITE + path, { method, headers, body: o.form ? new URLSearchParams(o.form).toString() : undefined });
  try {
    const r = await portalApp(req, o.e ?? env, ctx, new URL(req.url).pathname);
    const cookies: string[] = (r.headers as any).getSetCookie?.() ?? (r.headers.get("set-cookie") ? [r.headers.get("set-cookie")!] : []);
    return { status: r.status, location: r.headers.get("location") || "", cookies, body: await r.text() };
  } catch (e) {
    return { status: e instanceof HttpError ? e.status : 500, location: "", cookies: [], body: String((e as Error).message) };
  }
}
const sessionOf = (r: Res) => (r.cookies.find((c) => c.startsWith("tb_member=") && !c.includes("Max-Age=0")) || "").split(";")[0];
const msg = (loc: string) => new URL(loc, SITE).searchParams.get("err") || "";
const csrfOf = (html: string) => html.match(/name="csrf" value="([^"]+)"/)?.[1] || "";
const lastLink = () => {
  const row = q("SELECT body_text FROM outbox WHERE subject LIKE '%sign-in link%' ORDER BY id DESC LIMIT 1")[0];
  return row ? decodeURIComponent(row.body_text.match(/\/app\/auth\/link\?t=(\S+)/)?.[1] || "") : "";
};
/** /app/ for a signed-in member, following the redirect into their workspace (paid members land there). */
async function dashOf(cookie: string): Promise<Res> {
  const r = await call("/app/", { cookie });
  return r.status === 303 && r.location.startsWith("/app/w/") ? call(r.location, { cookie }) : r;
}
async function signIn(): Promise<string> {
  await call("/app/auth/email", { form: { email: "pat@example.com" } });
  return sessionOf(await call("/app/auth/link", { form: { t: lastLink() } }));
}

describe("portal sign-in", () => {
  it("unauthenticated visitors go to the login page; it offers password + email link, Whop only when configured", async () => {
    expect((await call("/app/")).location).toBe("/app/login");
    expect((await call("/app")).status).toBe(301);
    const page = await call("/app/login");
    expect(page.status).toBe(200);
    expect(page.body).toContain("Email me a sign-in link");
    expect(page.body).not.toContain("Sign in with Whop");
    expect((await call("/app/login", { e: { ...env, WHOP_APP_ID: "app_123abc" } })).body).toContain("Sign in with Whop");
  });

  it("email link: sent only to existing members, same answer either way, case-insensitive address", async () => {
    const a = await call("/app/auth/email", { form: { email: "PAT@example.com " } });
    const b = await call("/app/auth/email", { form: { email: "nobody@example.com" } });
    expect(a.location).toContain("sent=1");
    expect(b.location).toContain("sent=1");
    const rows = q("SELECT to_email, class, body_text FROM outbox");
    expect(rows).toHaveLength(1);
    expect(rows[0].to_email).toBe("pat@example.com");
    expect(rows[0].class).toBe("transactional");
    expect(rows[0].body_text).toContain(`${SITE}/app/auth/link?t=`);
    expect(rows[0].body_text).toContain("Hi Pat,");
  });

  it("email link: GET never signs in (mail scanners), POST signs in once; the link can't be reused", async () => {
    await call("/app/auth/email", { form: { email: "pat@example.com" } });
    const t = lastLink();
    const confirm = await call(`/app/auth/link?t=${encodeURIComponent(t)}`);
    expect(confirm.status).toBe(200);
    expect(confirm.cookies).toHaveLength(0);
    const ok = await call("/app/auth/link", { form: { t } });
    expect(ok.location).toBe("/app/");
    const cookie = sessionOf(ok);
    expect(cookie).toMatch(/^tb_member=/);
    expect(ok.cookies.join(" ")).toMatch(/HttpOnly; Secure; SameSite=Lax/);
    expect((await call("/app/auth/link", { form: { t } })).location).toContain("err=");
    const dash = await dashOf(cookie);
    expect(dash.status).toBe(200);
    expect(dash.body).toContain("Signed in as");
    expect(dash.body).toMatch(/action="\/app\/w\/[a-z0-9-]+\/api\/audit"/); // a Pro member lands in their workspace
  });

  it("email links are capped at 5 per address per day", async () => {
    for (let i = 0; i < 7; i++) await call("/app/auth/email", { form: { email: "pat@example.com" } });
    expect(q("SELECT COUNT(*) AS n FROM outbox")[0].n).toBe(5);
  });

  it("forged, tampered and other-kind tokens are refused", async () => {
    const forged = await call("/app/", { cookie: "tb_member=eyJrIjoibWVtYmVyIiwibSI6MSwidiI6MH0.xxx" });
    expect(forged.location).toBe("/app/login");
    const cookie = await signIn();
    expect((await call("/app/", { cookie: cookie.slice(0, -3) + "abc" })).location).toBe("/app/login");
    expect((await call("/app/auth/link", { form: { t: cookie.replace("tb_member=", "") } })).location).toContain("err="); // a session isn't a link
  });

  it("password: set from the dashboard, then sign in; wrong ones fail generically and pause the account after 10", async () => {
    const cookie = await signIn();
    const dash = await dashOf(cookie);
    const set = await call("/app/api/account/password", { cookie, form: { csrf: csrfOf(dash.body), password: "a-long-password-1", confirm: "a-long-password-1" } });
    expect(set.location).toContain("ok=1");
    const fresh = sessionOf(set);
    expect(fresh).toMatch(/^tb_member=/);
    expect((await call("/app/", { cookie })).location).toBe("/app/login"); // other sessions signed out
    expect((await dashOf(fresh)).status).toBe(200);     // this browser stays in

    const good = await call("/app/auth/password", { form: { email: "PAT@example.com", password: "a-long-password-1" } });
    expect(good.location).toBe("/app/");
    expect(sessionOf(good)).toMatch(/^tb_member=/);
    const bad = await call("/app/auth/password", { form: { email: "pat@example.com", password: "nope-nope-nope" } });
    expect(msg(bad.location)).toContain("Wrong email or password");
    const ghost = await call("/app/auth/password", { form: { email: "ghost@example.com", password: "nope-nope-nope" } });
    expect(msg(ghost.location)).toContain("Wrong email or password");

    for (let i = 0; i < 9; i++) await call("/app/auth/password", { form: { email: "pat@example.com", password: "x".repeat(12) }, ip: `203.0.113.${i}` });
    const paused = await call("/app/auth/password", { form: { email: "pat@example.com", password: "a-long-password-1" }, ip: "192.0.2.1" });
    expect(msg(paused.location)).toMatch(/paused until midnight UTC/);
  });

  it("password change needs the current password, matching confirmation and 10+ characters", async () => {
    q("UPDATE members SET password_hash = ? WHERE id = 1", await hashPassword("old-password-11", 20_000));
    const cookie = await signIn();
    const csrf = csrfOf((await dashOf(cookie)).body);
    const tryPw = async (form: Record<string, string>) => msg((await call("/app/api/account/password", { cookie, form: { csrf, ...form } })).location);
    expect(await tryPw({ password: "short", confirm: "short", current: "old-password-11" })).toMatch(/at least 10/);
    expect(await tryPw({ password: "new-password-11", confirm: "new-password-12", current: "old-password-11" })).toMatch(/don't match/);
    expect(await tryPw({ password: "new-password-11", confirm: "new-password-11", current: "wrong" })).toMatch(/current password is wrong/);
  });

  it("burst guard refuses before any password work", async () => {
    const e = { ...env, LOGIN_RL: { limit: async () => ({ success: false }) } };
    const r = await call("/app/auth/password", { form: { email: "pat@example.com", password: "whatever-123" }, e });
    expect(msg(r.location)).toMatch(/Too many attempts/);
  });
});

describe("portal actions", () => {
  it("cross-site POSTs are refused; a missing/stale CSRF token never runs the action", async () => {
    const cookie = await signIn();
    expect((await call("/app/api/monitors", { cookie, form: { url: "acme.io" }, origin: "https://evil.example" })).status).toBe(403);
    const noCsrf = await call("/app/api/monitors", { cookie, form: { url: "acme.io" } });
    expect(msg(noCsrf.location)).toContain("form expired");
    expect(q("SELECT COUNT(*) AS n FROM monitors")[0].n).toBe(0);
  });

  it("shares the dashboard actions: add a monitor, refuse a duplicate, export CSV on Pro", async () => {
    const cookie = await signIn();
    const csrf = csrfOf((await dashOf(cookie)).body);
    expect((await call("/app/api/monitors", { cookie, form: { csrf, url: "acme.io", module: "saas" } })).location).toBe("/app/?ok=1");
    const dup = await call("/app/api/monitors", { cookie, form: { csrf, url: "https://acme.io/", module: "saas" } });
    expect(msg(dup.location)).toContain("already monitoring acme.io");
    expect(q("SELECT COUNT(*) AS n FROM monitors WHERE member_id = 1 AND active = 1")[0].n).toBe(1);
    const csv = await call("/app/api/export.csv", { cookie });
    expect(csv.status).toBe(200);
    expect(csv.body.split("\n")[0]).toContain("domain,module,score");
  });

  it("sign out everywhere and data deletion end every session", async () => {
    const cookie = await signIn();
    const csrf = csrfOf((await dashOf(cookie)).body);
    expect((await call("/app/api/account/signout-all", { cookie, form: { csrf } })).location).toContain("login");
    expect((await call("/app/", { cookie })).location).toBe("/app/login");
    q("UPDATE members SET plan = 'free' WHERE id = 1");
    const again = await signIn();
    await deleteDataFor(env, "pat@example.com");
    expect((await call("/app/", { cookie: again })).location).toBe("/app/login");
  });

  it("a comped account says so instead of showing Whop billing or upgrade buttons", async () => {
    q("INSERT INTO members (id, whop_user_id, email, name, plan, status, comped) VALUES (2, NULL, 'owner@example.org', 'Owner', 'agency', 'active', 1)");
    q("UPDATE members SET password_hash = ? WHERE id = 2", await hashPassword("owner-password-1", 20_000));
    const r = await call("/app/auth/password", { form: { email: "owner@example.org", password: "owner-password-1" } });
    const dash = await dashOf(sessionOf(r));
    expect(dash.body).toContain("Complimentary plan");
    expect(dash.body).toContain("White-label branding");
    expect(dash.body).not.toContain("Upgrade to");
  });
});

describe("Sign in with Whop", () => {
  const e = () => ({ ...env, WHOP_APP_ID: "app_123abc" });
  const claims = (o: object) => `h.${strToB64url(JSON.stringify(o))}.s`;

  it("start: PKCE S256 + state + nonce, short-lived cookie scoped to the callback", async () => {
    const r = await call("/app/auth/whop", { e: e() });
    expect(r.status).toBe(302);
    const u = new URL(r.location);
    expect(u.origin + u.pathname).toBe("https://api.whop.com/oauth/authorize");
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("redirect_uri")).toBe(`${SITE}/app/auth/whop/callback`);
    expect(u.searchParams.get("scope")).toBe("openid profile email");
    expect(r.cookies[0]).toMatch(/^tb_oauth=.*Path=\/app\/auth\/whop; Max-Age=600; HttpOnly; Secure; SameSite=Lax/);
    expect((await call("/app/auth/whop")).location).toContain("err="); // not configured → back to login
  });

  async function roundTrip(userinfo: object, opts: { badState?: boolean; nonce?: string } = {}) {
    const start = await call("/app/auth/whop", { e: e() });
    const u = new URL(start.location);
    const oauth = start.cookies[0].split(";")[0];
    const nonce = opts.nonce ?? u.searchParams.get("nonce");
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: any) => {
      calls.push(String(url));
      if (String(url).endsWith("/oauth/token")) {
        const b = JSON.parse(init.body);
        expect(b.code_verifier).toBeTruthy();
        return new Response(JSON.stringify({ access_token: "at", refresh_token: "rt", id_token: claims({ nonce }) }), { status: 200 });
      }
      if (String(url).endsWith("/oauth/userinfo")) return new Response(JSON.stringify(userinfo), { status: 200 });
      return new Response("{}", { status: 200 });
    });
    const state = opts.badState ? "nope" : u.searchParams.get("state");
    const r = await call(`/app/auth/whop/callback?code=c1&state=${state}`, { cookie: oauth, e: e() });
    await Promise.all(waits.splice(0));
    return { r, calls };
  }

  it("callback: existing Whop member signs in; refresh token is revoked", async () => {
    const { r, calls } = await roundTrip({ sub: "user_abc", email: "pat@example.com", email_verified: true });
    expect(r.location).toBe("/app/");
    expect(sessionOf(r)).toMatch(/^tb_member=/);
    expect(calls.some((c) => c.endsWith("/oauth/revoke"))).toBe(true);
  });

  it("callback: a verified email claims a comped portal account; an unknown user gets a free member", async () => {
    q("INSERT INTO members (id, whop_user_id, email, plan, status, comped) VALUES (2, NULL, 'owner@example.org', 'agency', 'active', 1)");
    await roundTrip({ sub: "user_own", email: "Owner@example.org", email_verified: true });
    expect(q("SELECT whop_user_id FROM members WHERE id = 2")[0].whop_user_id).toBe("user_own");
    await roundTrip({ sub: "user_new", email: "new@example.org", email_verified: true });
    expect(q("SELECT plan FROM members WHERE whop_user_id = 'user_new'")[0].plan).toBe("free");
  });

  it("callback: unverified email never claims an account; bad state or nonce fails closed", async () => {
    q("INSERT INTO members (id, whop_user_id, email, plan, status, comped) VALUES (2, NULL, 'owner@example.org', 'agency', 'active', 1)");
    await roundTrip({ sub: "user_x", email: "owner@example.org", email_verified: false });
    expect(q("SELECT whop_user_id FROM members WHERE id = 2")[0].whop_user_id).toBeNull();
    expect((await roundTrip({ sub: "user_abc" }, { badState: true })).r.location).toContain("err=");
    const n = await roundTrip({ sub: "user_abc" }, { nonce: "wrong" });
    expect(n.r.location).toContain("err=");
    expect(sessionOf(n.r)).toBe("");
  });
});
