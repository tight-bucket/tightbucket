import type { Env } from "../env";
import { isDev } from "../env";
import { verifyJwt } from "../lib/jwt";
import { HttpError } from "../lib/http";

/** Cloudflare Access (Zero Trust, free ≤50 users) protects /admin/* at the edge.
 *  Defence in depth: the Worker ALSO verifies the Access JWT on every admin API call. */
export async function requireAdmin(req: Request, env: Env): Promise<{ email: string }> {
  const token = req.headers.get("cf-access-jwt-assertion") || cookie(req, "CF_Authorization");
  if (!token) {
    if (isDev(env)) return { email: env.OWNER_EMAIL };
    if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD || /REPLACE/.test(env.ACCESS_TEAM_DOMAIN + env.ACCESS_AUD)) throw new HttpError(503, "Cloudflare Access is not configured (ACCESS_TEAM_DOMAIN / ACCESS_AUD)");
    throw new HttpError(401, "Cloudflare Access required");
  }
  try {
    const p = await verifyJwt<{ email?: string }>(token, {
      jwksUrl: `https://${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`,
      alg: "RS256",
      issuer: `https://${env.ACCESS_TEAM_DOMAIN}`,
      audience: env.ACCESS_AUD,
    });
    return { email: p.email || "" };
  } catch (e) {
    throw new HttpError(403, `Access token rejected: ${e instanceof Error ? e.message : "error"}`);
  }
}

function cookie(req: Request, name: string): string | null {
  const m = (req.headers.get("cookie") || "").match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return m[1]; } // malformed %-escape → let JWT verification reject it
}
