/** Shopify request verification (pure WebCrypto → unit-tested from worker/test). */
const enc = new TextEncoder();

async function hmac(secret: string, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export const isShopDomain = (shop: string | null): shop is string => !!shop && /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop);

/** OAuth/install query HMAC: all params except `hmac` (and legacy `signature`), sorted, `k=v` joined by `&`, hex digest. */
export async function verifyQueryHmac(secret: string, params: URLSearchParams): Promise<boolean> {
  const given = params.get("hmac");
  if (!given) return false;
  const msg = [...params.entries()].filter(([k]) => k !== "hmac" && k !== "signature").sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join("&");
  return safeEqual(hex(await hmac(secret, msg)), given);
}

/** Webhook HMAC: base64(HMAC-SHA256(raw body)) in X-Shopify-Hmac-Sha256. */
export async function verifyWebhookHmac(secret: string, rawBody: string, header: string | null): Promise<boolean> {
  if (!header) return false;
  return safeEqual(b64(await hmac(secret, rawBody)), header);
}

export async function signQueryForTest(secret: string, params: URLSearchParams) {
  const msg = [...params.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("&");
  return hex(await hmac(secret, msg));
}
export async function signWebhookForTest(secret: string, body: string) { return b64(await hmac(secret, body)); }
