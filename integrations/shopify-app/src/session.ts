/** Shopify embedded-app auth (managed install + session tokens + token exchange). Pure WebCrypto; unit-tested.
 *  Docs: shopify.dev/docs/apps/build/authentication-authorization/session-tokens
 *        shopify.dev/docs/apps/build/authentication-authorization/get-access-tokens/token-exchange */
import { b64urlToStr, hmacSha256, b64url, timingSafeEqual } from "../../../worker/src/lib/crypto";
import { isShopDomain } from "./hmac";

export interface IdTokenClaims { iss: string; dest: string; aud: string; sub?: string; exp: number; nbf: number; iat: number; jti?: string; sid?: string }

/** Verify an App Bridge ID token (HS256 JWT signed with the app's client secret). Returns the shop domain + claims. */
export async function verifyIdToken(token: string, apiKey: string, apiSecret: string, nowSec = Math.floor(Date.now() / 1000)): Promise<{ shop: string; claims: IdTokenClaims }> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("malformed token");
  const [h, p, s] = parts;
  const header = JSON.parse(b64urlToStr(h));
  if (header.alg !== "HS256") throw new Error("unexpected alg");
  const expected = b64url(await hmacSha256(apiSecret, `${h}.${p}`));
  if (!timingSafeEqual(expected, s)) throw new Error("bad signature");
  const c = JSON.parse(b64urlToStr(p)) as IdTokenClaims;
  const leeway = 10; // seconds of clock skew tolerated
  if (typeof c.exp !== "number" || c.exp + leeway < nowSec) throw new Error("token expired");
  if (typeof c.nbf === "number" && c.nbf - leeway > nowSec) throw new Error("token not yet valid");
  const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
  if (!aud.includes(apiKey)) throw new Error("wrong audience");
  let shop: string, issHost: string;
  try { shop = new URL(c.dest).hostname; issHost = new URL(c.iss).hostname; } catch { throw new Error("bad dest/iss"); }
  if (!isShopDomain(shop) || issHost !== shop) throw new Error("dest/iss mismatch");
  return { shop, claims: c };
}

export interface ExchangedToken { accessToken: string; scope: string; expiresAt: string | null }

/** Exchange an ID token for an EXPIRING offline access token (required for new public apps; lives ~1h).
 *  We do not keep refresh tokens: every Admin API call happens inside a merchant session, where a fresh ID token
 *  is available, so we simply exchange again when the stored token is near expiry. */
export async function exchangeToken(shop: string, idToken: string, apiKey: string, apiSecret: string, fetcher: typeof fetch = fetch): Promise<ExchangedToken> {
  const body = new URLSearchParams({
    client_id: apiKey, client_secret: apiSecret,
    grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
    subject_token: idToken, subject_token_type: "urn:ietf:params:oauth:token-type:id_token",
    requested_token_type: "urn:shopify:params:oauth:token-type:offline-access-token",
    expiring: "1",
  });
  const r = await fetcher(`https://${shop}/admin/oauth/access_token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body });
  const t: any = await r.json().catch(() => ({}));
  if (!r.ok || !t.access_token) throw new Error(`token exchange failed (${r.status}): ${t.error_description || t.error || "no token"}`);
  const expiresAt = typeof t.expires_in === "number" ? new Date(Date.now() + t.expires_in * 1000).toISOString() : null;
  return { accessToken: t.access_token, scope: t.scope || "", expiresAt };
}

/** Treat tokens as expired 5 minutes early so a call never races the expiry. */
export const isFresh = (expiresAt: string | null | undefined, now = Date.now()) => !!expiresAt && Date.parse(expiresAt) - 5 * 60_000 > now;

/** Test helper: mint an ID token the way Shopify does. */
export async function signIdTokenForTest(claims: Partial<IdTokenClaims>, apiSecret: string): Promise<string> {
  const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const h = enc({ alg: "HS256", typ: "JWT" }), p = enc(claims);
  return `${h}.${p}.${b64url(await hmacSha256(apiSecret, `${h}.${p}`))}`;
}
