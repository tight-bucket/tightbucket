import type { Env } from "../env";
import { getSetting, setSetting } from "../lib/db";
import { b64ToBytes, bytesToB64, sha256Hex, signToken, timingSafeEqual, verifyToken } from "../lib/crypto";
import { HttpError, clientIp, json, readJson } from "../lib/http";

/** Built-in owner login for the cockpit: password (PBKDF2-SHA256), plus an authenticator code (RFC 6238 TOTP)
 *  only when OWNER_TOTP_SECRET is set (the owner chose password-only: leave it unset),
 *  then an HMAC-signed session cookie. Cloudflare Access stays available as an alternative (see access.ts).
 *
 *  Secrets (wrangler secret put):
 *   OWNER_PASSWORD_HASH  "pbkdf2$<iterations>$<salt b64>$<hash b64>"  (make with: node scripts/owner-login.mjs)
 *   OWNER_TOTP_SECRET    optional base32 secret shown as a QR code by the same script (omit = password only)
 *   APP_SECRET           signs the session cookie (already set)
 *
 *  Quota: a login costs ~2 D1 reads + 1 write (TOTP replay guard). Failed attempts write a lockout counter.
 *  Every authenticated cockpit call verifies the cookie with zero D1 work. */

export const SESSION_COOKIE = "tb_owner";
const SESSION_TTL = 12 * 60 * 60; // 12 h, re-issued on activity via /me
const MAX_FAILS = 8;               // consecutive failures before a lockout
const BASE_LOCK = 15 * 60;         // first lockout 15 min, doubling, capped at 24 h

export function ownerLoginConfigured(env: Env): boolean {
  return !!(env.OWNER_PASSWORD_HASH && env.APP_SECRET);
}
/** Second factor on? Off when OWNER_TOTP_SECRET is unset (password-only login). */
export const totpEnabled = (env: Env): boolean => !!env.OWNER_TOTP_SECRET;

// ---------- password ----------
const enc = new TextEncoder();
export async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256));
}
/** Workers caps PBKDF2 at 100k iterations; that is what the setup script uses. */
export async function hashPassword(password: string, iterations = 100_000): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${iterations}$${bytesToB64(salt)}$${bytesToB64(await pbkdf2(password, salt, iterations))}`;
}
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [kind, it, salt, hash] = (stored || "").split("$");
  const iterations = Number(it);
  if (kind !== "pbkdf2" || !salt || !hash || !Number.isInteger(iterations) || iterations < 10_000 || iterations > 100_000) return false;
  const got = bytesToB64(await pbkdf2(password, b64ToBytes(salt), iterations));
  return timingSafeEqual(got, hash);
}

// ---------- TOTP (RFC 6238, SHA-1, 6 digits, 30 s) ----------
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function base32Decode(s: string): Uint8Array {
  const clean = s.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0, val = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error("bad base32");
    val = (val << 5) | i; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(out);
}
export async function totpAt(secret: string, counter: number): Promise<string> {
  const msg = new Uint8Array(8);
  let c = counter;
  for (let i = 7; i >= 0; i--) { msg[i] = c & 255; c = Math.floor(c / 256); }
  const key = await crypto.subtle.importKey("raw", base32Decode(secret), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const h = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg));
  const o = h[19] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1_000_000).padStart(6, "0");
}
/** Returns the matching time-step counter (±1 step of clock drift) or null. */
export async function verifyTotp(secret: string, code: string, nowMs = Date.now()): Promise<number | null> {
  if (!/^\d{6}$/.test(code)) return null;
  const now = Math.floor(nowMs / 30_000);
  for (const c of [now, now - 1, now + 1]) if (timingSafeEqual(await totpAt(secret, c), code)) return c;
  return null;
}

// ---------- session ----------
/** Binds sessions to the current password hash + TOTP secret: rotating either logs every device out. */
async function credFingerprint(env: Env): Promise<string> {
  return (await sha256Hex(`${env.OWNER_PASSWORD_HASH}|${env.OWNER_TOTP_SECRET || ""}`)).slice(0, 16);
}
export async function issueSession(env: Env): Promise<string> {
  return signToken(env.APP_SECRET, { sub: "owner", fp: await credFingerprint(env), iat: Math.floor(Date.now() / 1000) }, SESSION_TTL);
}
export async function readSession(req: Request, env: Env): Promise<{ iat: number; exp: number } | null> {
  if (!ownerLoginConfigured(env)) return null;
  const tok = readCookie(req, SESSION_COOKIE);
  if (!tok) return null;
  const p = await verifyToken<{ sub: string; fp: string; iat: number; exp: number }>(env.APP_SECRET, tok);
  if (!p || p.sub !== "owner" || p.fp !== (await credFingerprint(env))) return null;
  return { iat: p.iat, exp: p.exp };
}
export function sessionCookie(value: string, maxAge = SESSION_TTL): string {
  return `${SESSION_COOKIE}=${value}; Path=/admin; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
}
export function readCookie(req: Request, name: string): string | null {
  const m = (req.headers.get("cookie") || "").match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return m[1]; }
}

// ---------- lockout ----------
type Lock = { fails: number; until: number; strikes: number };
async function getLock(env: Env): Promise<Lock> {
  try { return { fails: 0, until: 0, strikes: 0, ...JSON.parse((await getSetting(env, "owner_login_lock")) || "{}") }; }
  catch { return { fails: 0, until: 0, strikes: 0 }; }
}

// ---------- endpoints (mounted before requireAdmin) ----------
export async function ownerAuthRoute(req: Request, env: Env, path: string): Promise<Response | null> {
  if (path === "/admin/api/login" && req.method === "POST") return login(req, env);
  if (path === "/admin/api/logout" && req.method === "POST") {
    return json({ ok: true }, 200, { "set-cookie": sessionCookie("", 0), "cache-control": "no-store" });
  }
  return null;
}

async function login(req: Request, env: Env): Promise<Response> {
  if (!ownerLoginConfigured(env)) throw new HttpError(503, "Owner login is not configured: run `node scripts/owner-login.mjs` and set OWNER_PASSWORD_HASH");
  // Burst guard first (in-memory, free): 5 tries/min per IP before any D1 or PBKDF2 work.
  if (env.LOGIN_RL && !(await env.LOGIN_RL.limit({ key: `login:${clientIp(req)}` })).success) {
    throw new HttpError(429, "Too many attempts. Wait a minute and try again.");
  }
  const now = Math.floor(Date.now() / 1000);
  const lock = await getLock(env);
  if (lock.until > now) throw new HttpError(429, `Login locked after repeated failures. Try again in ${Math.ceil((lock.until - now) / 60)} min (or sign in through Cloudflare Access).`);

  const b = await readJson<{ password?: unknown; code?: unknown }>(req);
  const password = typeof b.password === "string" ? b.password.slice(0, 256) : "";
  const code = typeof b.code === "string" ? b.code.replace(/\s/g, "") : "";
  const pwOk = await verifyPassword(password, env.OWNER_PASSWORD_HASH!);
  const totp = totpEnabled(env);
  const step = !pwOk ? null : totp ? await verifyTotp(env.OWNER_TOTP_SECRET!, code) : 0;
  const lastStep = totp ? Number((await getSetting(env, "owner_totp_last")) || 0) : -1;

  if (!pwOk || step === null || step <= lastStep) {
    const fails = lock.fails + 1;
    const next: Lock = fails >= MAX_FAILS
      ? { fails: 0, strikes: lock.strikes + 1, until: now + Math.min(BASE_LOCK * 2 ** lock.strikes, 86_400) }
      : { ...lock, fails };
    await setSetting(env, "owner_login_lock", JSON.stringify(next));
    // One generic message: never reveal which factor was wrong.
    throw new HttpError(401, step !== null && step <= lastStep ? "That code was already used. Wait for the next one." : totp ? "Wrong password or code." : "Wrong password.");
  }
  if (totp) await setSetting(env, "owner_totp_last", String(step)); // replay guard: each code works once
  if (lock.fails || lock.strikes || lock.until) await setSetting(env, "owner_login_lock", "{}");
  return json({ ok: true }, 200, { "set-cookie": sessionCookie(await issueSession(env)), "cache-control": "no-store" });
}
