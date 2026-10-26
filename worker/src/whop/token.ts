import type { Env } from "../env";
import { isDev } from "../env";
import { verifyJwt } from "../lib/jwt";
import { HttpError } from "../lib/http";

/** Whop proxies the app iframe and injects x-whop-user-token (ES256 JWT, iss urn:whopcom:exp-proxy, aud = app id). */
export async function whopUserId(req: Request, env: Env): Promise<string> {
  const token = req.headers.get("x-whop-user-token");
  if (!token) {
    const dev = new URL(req.url).searchParams.get("dev_user");
    if (isDev(env) && dev) return dev; // local preview only
    throw new HttpError(401, "Open this app from inside Whop.");
  }
  try {
    const p = await verifyJwt<{ sub: string }>(token, { jwksUrl: env.WHOP_JWKS_URL, alg: "ES256", issuer: "urn:whopcom:exp-proxy", audience: env.WHOP_APP_ID });
    if (!p.sub) throw new Error("no sub");
    return p.sub;
  } catch (e) {
    throw new HttpError(401, `Invalid Whop session (${e instanceof Error ? e.message : "error"})`);
  }
}
