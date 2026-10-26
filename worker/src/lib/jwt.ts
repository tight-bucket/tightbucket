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
const FORCED_REFRESH_MIN_MS = 60 * 1000; // an unknown kid can't make us refetch more than once a minute

async function loadKeys(opts: VerifyOptions, force = false): Promise<Jwk[]> {
  if (opts.keys) return opts.keys;
  if (!opts.jwksUrl) throw new Error("No JWKS source");
  const hit = jwksCache.get(opts.jwksUrl);
  const age = hit ? Date.now() - hit.at : Infinity;
  if (hit && age < JWKS_TTL_MS && (!force || age < FORCED_REFRESH_MIN_MS)) return hit.keys;
  let keys: Jwk[];
  try {
    const res = await (opts.fetcher || fetch)(opts.jwksUrl, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`JWKS fetch failed: ${res.status}`);
    const body = (await res.json().catch(() => null)) as { keys?: unknown } | null;
    if (!body || !Array.isArray(body.keys)) throw new Error("JWKS response has no keys array");
    keys = body.keys.filter((k): k is Jwk => !!k && typeof k === "object" && typeof (k as Jwk).kty === "string");
  } catch (e) {
    if (hit) return hit.keys; // keep serving the last good set if the JWKS endpoint blips
    throw e;
  }
  jwksCache.set(opts.jwksUrl, { keys, at: Date.now() });
  return keys;
}

async function importKey(jwk: Jwk, alg: VerifyOptions["alg"]): Promise<CryptoKey> {
  const { kid, alg: _a, ...clean } = jwk as any;
  if (alg === "ES256") return crypto.subtle.importKey("jwk", { ...clean, ext: true }, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  return crypto.subtle.importKey("jwk", { ...clean, ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
}

export async function verifyJwt<T = Record<string, any>>(token: string, opts: VerifyOptions): Promise<T> {
  const parts = typeof token === "string" ? token.split(".") : [];
  if (parts.length !== 3) throw new Error("Malformed JWT");
  let header: any, payload: any;
  try { header = JSON.parse(b64urlToStr(parts[0])); payload = JSON.parse(b64urlToStr(parts[1])); } catch { throw new Error("Malformed JWT"); }
  if (!header || typeof header !== "object" || !payload || typeof payload !== "object") throw new Error("Malformed JWT");
  if (header.alg !== opts.alg) throw new Error(`Unexpected alg ${header.alg}`);

  let keys = await loadKeys(opts);
  let candidates = header.kid ? keys.filter((k) => k.kid === header.kid) : keys;
  if (!candidates.length && header.kid) {
    keys = await loadKeys(opts, true); // key rotation
    candidates = keys.filter((k) => k.kid === header.kid);
  }
  if (!candidates.length) throw new Error("No matching key");

  const data = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  let sig: Uint8Array;
  try { sig = b64urlToBytes(parts[2]); } catch { throw new Error("Malformed JWT"); }
  const algo = opts.alg === "ES256" ? { name: "ECDSA", hash: "SHA-256" } : { name: "RSASSA-PKCS1-v1_5" };
  let valid = false;
  for (const jwk of candidates) {
    try {
      if (await crypto.subtle.verify(algo, await importKey(jwk, opts.alg), sig, data)) { valid = true; break; }
    } catch { /* unusable key (wrong type/curve): try the next one */ }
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
