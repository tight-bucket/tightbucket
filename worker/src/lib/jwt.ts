import { b64urlToBytes, b64urlToStr } from "./crypto";

/** Minimal JWT verification (ES256 / RS256) against a JWKS URL. Used for:
 *  - Whop iframe user token (x-whop-user-token, ES256, iss urn:whopcom:exp-proxy, aud = app id)
 *  - Cloudflare Access (Cf-Access-Jwt-Assertion, RS256, aud = Access application AUD)
 */
export interface Jwk { kid?: string; kty: string; alg?: string; crv?: string; x?: string; y?: string; n?: string; e?: string }
export interface VerifyOptions {
  jwksUrl?: string;
  keys?: Jwk[];                       // inject for tests
  alg: "ES256" | "RS256";
  issuer?: string;
  audience?: string;
  fetcher?: typeof fetch;
}

const jwksCache = new Map<string, { keys: Jwk[]; at: number }>();
const JWKS_TTL_MS = 12 * 60 * 60 * 1000;

async function loadKeys(opts: VerifyOptions, force = false): Promise<Jwk[]> {
  if (opts.keys) return opts.keys;
  if (!opts.jwksUrl) throw new Error("No JWKS source");
  const hit = jwksCache.get(opts.jwksUrl);
  if (hit && !force && Date.now() - hit.at < JWKS_TTL_MS) return hit.keys;
  const res = await (opts.fetcher || fetch)(opts.jwksUrl);
  if (!res.ok) throw new Error(`JWKS fetch failed: ${res.status}`);
  const body = (await res.json()) as { keys: Jwk[] };
  jwksCache.set(opts.jwksUrl, { keys: body.keys, at: Date.now() });
  return body.keys;
}

async function importKey(jwk: Jwk, alg: VerifyOptions["alg"]): Promise<CryptoKey> {
  const { kid, alg: _a, ...clean } = jwk as any;
  if (alg === "ES256") return crypto.subtle.importKey("jwk", { ...clean, ext: true }, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  return crypto.subtle.importKey("jwk", { ...clean, ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
}

export async function verifyJwt<T = Record<string, any>>(token: string, opts: VerifyOptions): Promise<T> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Malformed JWT");
  const header = JSON.parse(b64urlToStr(parts[0]));
  const payload = JSON.parse(b64urlToStr(parts[1]));
  if (header.alg !== opts.alg) throw new Error(`Unexpected alg ${header.alg}`);

  let keys = await loadKeys(opts);
  let candidates = header.kid ? keys.filter((k) => k.kid === header.kid) : keys;
  if (!candidates.length && header.kid) {
    keys = await loadKeys(opts, true); // key rotation
    candidates = keys.filter((k) => k.kid === header.kid);
  }
  if (!candidates.length) throw new Error("No matching key");

  const data = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const sig = b64urlToBytes(parts[2]);
  const algo = opts.alg === "ES256" ? { name: "ECDSA", hash: "SHA-256" } : { name: "RSASSA-PKCS1-v1_5" };
  let valid = false;
  for (const jwk of candidates) {
    if (await crypto.subtle.verify(algo, await importKey(jwk, opts.alg), sig, data)) { valid = true; break; }
  }
  if (!valid) throw new Error("Bad signature");

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp < now - 30) throw new Error("Expired");
  if (payload.nbf && payload.nbf > now + 30) throw new Error("Not yet valid");
  if (opts.issuer && payload.iss !== opts.issuer) throw new Error("Bad issuer");
  if (opts.audience) {
    const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!aud.includes(opts.audience)) throw new Error("Bad audience");
  }
  return payload as T;
}
