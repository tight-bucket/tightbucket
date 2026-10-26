import type { Env } from "../env";
import { isDev } from "../env";
import { verifyJwt } from "../lib/jwt";
import { HttpError } from "../lib/http";
import { ownerLoginConfigured, totpEnabled, readCookie, readSession } from "./owner-auth";

export type AdminIdentity = { email: string; method: "owner-login" | "cloudflare-access" | "dev" };

const accessConfigured = (env: Env) =>
  !!env.ACCESS_TEAM_DOMAIN && !!env.ACCESS_AUD && !/REPLACE/.test(env.ACCESS_TEAM_DOMAIN + env.ACCESS_AUD);

/** Who may call /admin/api/*. Accepted, in order:
 *   1. Built-in owner login session cookie (password; an authenticator code only if OWNER_TOTP_SECRET is set), see owner-auth.ts
 *   2. Cloudflare Access JWT (optional alternative, free ≤50 users), verified here as well as at the edge
 *   3. Local dev with no owner login configured (never on a production host) */
export async function requireAdmin(req: Request, env: Env): Promise<AdminIdentity> {
  if (await readSession(req, env)) return { email: env.OWNER_EMAIL, method: "owner-login" };

  const token = req.headers.get("cf-access-jwt-assertion") || readCookie(req, "CF_Authorization");
  if (token && accessConfigured(env)) {
    try {
      const p = await verifyJwt<{ email?: string }>(token, {
        jwksUrl: `https://${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`,
        alg: "RS256",
        issuer: `https://${env.ACCESS_TEAM_DOMAIN}`,
        audience: env.ACCESS_AUD,
      });
      return { email: p.email || "", method: "cloudflare-access" };
    } catch (e) {
      throw new HttpError(403, `Access token rejected: ${e instanceof Error ? e.message : "error"}`);
    }
  }
  // Local dev skips sign-in only while no owner login is configured (set one in .dev.vars to test the real flow).
  if (isDev(env) && !ownerLoginConfigured(env)) return { email: env.OWNER_EMAIL, method: "dev" };
  if (!ownerLoginConfigured(env) && !accessConfigured(env)) {
    throw new HttpError(503, "Owner login is not configured. Run `node scripts/owner-login.mjs`, then set OWNER_PASSWORD_HASH (OWNER_TOTP_SECRET is optional).");
  }
  throw new HttpError(401, "Sign in required", { login: ownerLoginConfigured(env), totp: totpEnabled(env) });
}
