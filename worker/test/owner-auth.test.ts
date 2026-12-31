// Built-in cockpit owner login: password + TOTP → signed session cookie; lockout; replay guard; Access fallback.
import { beforeEach, describe, expect, it } from "vitest";
import { makeD1 } from "./helpers/d1";
import { HttpError } from "../src/lib/http";
import { adminApi } from "../src/admin/routes";
import { base32Decode, hashPassword, totpAt, verifyPassword, verifyTotp } from "../src/admin/owner-auth";

const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const PASSWORD = "correct-horse-battery-staple";
let env: any, q: (sql: string, ...b: unknown[]) => any[], HASH: string;

beforeEach(async () => {
  const d = await makeD1();
  q = d.q;
  HASH ||= await hashPassword(PASSWORD, 20_000);
  env = { DB: d.DB, SITE_URL: "https://tightbucket.pages.dev", OWNER_NAME: "Sam", OWNER_EMAIL: "sam@tightbucket.com", APP_SECRET: "s".repeat(32),
    DEV_MODE: "false", OWNER_PASSWORD_HASH: HASH, OWNER_TOTP_SECRET: SECRET, ACCESS_TEAM_DOMAIN: "REPLACE", ACCESS_AUD: "REPLACE" };
});

const BASE = "https://tightbucket.pages.dev/admin/api/";
async function call(path: string, opts: { body?: unknown; cookie?: string; e?: any; ip?: string } = {}) {
  const headers: Record<string, string> = { "x-requested-with": "tightbucket-cockpit", "content-type": "application/json", "cf-connecting-ip": opts.ip || "198.51.100.7" };
  if (opts.cookie) headers.cookie = opts.cookie;
  const init: RequestInit = opts.body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(opts.body) };
  try {
    const r = await adminApi(new Request(BASE + path, init), opts.e ?? env, {} as any);
    return { status: r.status, body: (await r.json()) as any, cookie: r.headers.get("set-cookie") };
  } catch (e) {
    return { status: e instanceof HttpError ? e.status : 500, body: { error: String((e as Error).message), ...(e as any).extra }, cookie: null };
  }
}
const nowCode = () => totpAt(SECRET, Math.floor(Date.now() / 30_000));
const cookieOf = (setCookie: string | null) => (setCookie || "").split(";")[0];

describe("owner login primitives", () => {
  it("TOTP matches the RFC 6238 SHA-1 test vectors", async () => {
    const rfc = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"; // "12345678901234567890"
    expect(new TextDecoder().decode(base32Decode(rfc))).toBe("12345678901234567890");
    expect(await totpAt(rfc, Math.floor(59 / 30))).toBe("287082");
    expect(await totpAt(rfc, Math.floor(1111111109 / 30))).toBe("081804");
    expect(await totpAt(rfc, Math.floor(1234567890 / 30))).toBe("005924");
    expect(await totpAt(rfc, Math.floor(2000000000 / 30))).toBe("279037");
  });
  it("TOTP accepts ±1 step of drift, rejects older codes and junk", async () => {
    const t = 1_800_000_000_000, step = Math.floor(t / 30_000);
    expect(await verifyTotp(SECRET, await totpAt(SECRET, step - 1), t)).toBe(step - 1);
    expect(await verifyTotp(SECRET, await totpAt(SECRET, step + 1), t)).toBe(step + 1);
    expect(await verifyTotp(SECRET, await totpAt(SECRET, step - 2), t)).toBeNull();
    expect(await verifyTotp(SECRET, "12345", t)).toBeNull();
    expect(await verifyTotp(SECRET, "abcdef", t)).toBeNull();
  });
  it("PBKDF2 hashes verify and reject tampering / silly iteration counts", async () => {
    expect(await verifyPassword(PASSWORD, HASH)).toBe(true);
    expect(await verifyPassword(PASSWORD + "x", HASH)).toBe(false);
    expect(await verifyPassword(PASSWORD, HASH.replace("pbkdf2$20000", "pbkdf2$1"))).toBe(false);
    expect(await verifyPassword(PASSWORD, "plain")).toBe(false);
  });
});

describe("owner login flow", () => {
  it("no session → 401 with login hint; nothing leaks", async () => {
    const r = await call("today");
    expect(r.status).toBe(401);
    expect(r.body.login).toBe(true);
  });
  it("password + code → HttpOnly Secure SameSite=Strict cookie that unlocks the API", async () => {
    const r = await call("login", { body: { password: PASSWORD, code: await nowCode() } });
    expect(r.status).toBe(200);
    expect(r.cookie).toMatch(/^tb_owner=[^;]+; Path=\/admin; Max-Age=43200; HttpOnly; Secure; SameSite=Strict$/);
    const me = await call("me", { cookie: cookieOf(r.cookie) });
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ method: "owner-login", email: "sam@tightbucket.com" });
    expect(me.cookie).toMatch(/^tb_owner=/); // sliding renewal
    expect((await call("health", { cookie: cookieOf(r.cookie) })).status).toBe(200);
  });
  it("wrong password or wrong code → same generic 401; a used code cannot be replayed", async () => {
    const code = await nowCode();
    const a = await call("login", { body: { password: "nope-nope-nope", code } });
    const b = await call("login", { body: { password: PASSWORD, code: code === "000000" ? "111111" : "000000" } });
    expect([a.status, b.status]).toEqual([401, 401]);
    expect(a.body.error).toBe(b.body.error);
    expect((await call("login", { body: { password: PASSWORD, code } })).status).toBe(200);
    const replay = await call("login", { body: { password: PASSWORD, code } });
    expect(replay.status).toBe(401);
    expect(replay.body.error).toMatch(/already used/);
  });
  it("8 failures from one IP lock that IP (even with the right answer); other IPs and success reset", async () => {
    for (let i = 0; i < 7; i++) expect((await call("login", { body: { password: "x".repeat(12), code: "000000" } })).status).toBe(401);
    expect(q("SELECT count FROM usage WHERE key LIKE 'ip:%:owner-fail'")[0].count).toBe(7);
    await call("login", { body: { password: "x".repeat(12), code: "000000" } });
    const locked = await call("login", { body: { password: PASSWORD, code: await nowCode() } });
    expect(locked.status).toBe(429);
    expect(locked.body.error).toMatch(/locked/i);
    // the lock is per IP: the owner on another network still gets in, and an attacker can't lock them out
    const other = await call("login", { body: { password: PASSWORD, code: await nowCode() }, ip: "203.0.113.9" });
    expect(other.status).toBe(200);
    // lock expires (counter pruned/next day) → right answer works and clears that IP's counter
    q("UPDATE usage SET count = 3 WHERE key LIKE 'ip:%:owner-fail'");
    q("DELETE FROM settings WHERE key = 'owner_totp_last'"); // same 30 s TOTP step as above: lift the replay guard
    expect((await call("login", { body: { password: PASSWORD, code: await nowCode() } })).status).toBe(200);
    expect(q("SELECT COUNT(*) AS n FROM usage WHERE key LIKE 'ip:%:owner-fail'")[0].n).toBe(0);
  });
  it("burst guard (LOGIN_RL) refuses before any password work", async () => {
    const e = { ...env, LOGIN_RL: { limit: async () => ({ success: false }) } };
    expect((await call("login", { body: { password: PASSWORD, code: await nowCode() }, e })).status).toBe(429);
  });
  it("forged, expired or stale-credential cookies are refused", async () => {
    const r = await call("login", { body: { password: PASSWORD, code: await nowCode() } });
    const c = cookieOf(r.cookie);
    expect((await call("today", { cookie: c.slice(0, -2) + "xx" })).status).toBe(401);
    expect((await call("today", { cookie: c, e: { ...env, APP_SECRET: "t".repeat(32) } })).status).toBe(401);
    // rotating the password (or TOTP secret) signs every session out
    expect((await call("today", { cookie: c, e: { ...env, OWNER_PASSWORD_HASH: await hashPassword("another-password-1", 20_000) } })).status).toBe(401);
  });
  it("logout clears the cookie; login requires the cockpit header (CSRF)", async () => {
    const out = await call("logout", { body: {} });
    expect(out.cookie).toMatch(/^tb_owner=; Path=\/admin; Max-Age=0;/);
    let status = 0;
    try { await adminApi(new Request(BASE + "login", { method: "POST", body: "{}", headers: { "content-type": "application/json" } }), env, {} as any); }
    catch (e) { status = (e as HttpError).status; }
    expect(status).toBe(403);
  });
  it("nothing configured → 503 with setup instructions; dev mode on localhost still bypasses", async () => {
    const bare = { ...env, OWNER_PASSWORD_HASH: undefined, OWNER_TOTP_SECRET: undefined };
    const r = await call("today", { e: bare });
    expect(r.status).toBe(503);
    expect(r.body.error).toMatch(/owner-login\.mjs/);
    expect((await call("login", { body: { password: PASSWORD, code: "123456" }, e: bare })).status).toBe(503);
    const dev = await adminApi(new Request("http://localhost:8787/admin/api/me"), { ...bare, DEV_MODE: "true" }, {} as any);
    expect(((await dev.json()) as any).method).toBe("dev");
  });

  it("password-only mode (no OWNER_TOTP_SECRET): password alone signs in, wrong password is a 401, form hint says totp:false", async () => {
    const e = { ...env, OWNER_TOTP_SECRET: undefined };
    const hint = await call("me", { e });
    expect(hint.status).toBe(401);
    expect(hint.body).toMatchObject({ login: true, totp: false });
    expect((await call("login", { body: { password: "wrong-wrong-wrong" }, e })).status).toBe(401);
    const ok = await call("login", { body: { password: PASSWORD }, e });
    expect(ok.status).toBe(200);
    expect(ok.cookie).toMatch(/HttpOnly; Secure; SameSite=Strict/);
    expect((await call("login", { body: { password: PASSWORD }, e })).status).toBe(200); // no replay guard without codes
    // a session made with the authenticator on is not valid once it is switched off (credentials changed)
    const withTotp = await call("login", { body: { password: PASSWORD, code: await nowCode() } });
    expect(withTotp.status).toBe(200);
    expect((await call("me", { cookie: cookieOf(withTotp.cookie) })).status).toBe(200);
    expect((await call("me", { e, cookie: cookieOf(withTotp.cookie) })).status).toBe(401);
  });
});
