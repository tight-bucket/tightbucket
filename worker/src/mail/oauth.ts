import type { Env } from "../env";
import { decryptString, encryptString, signToken, verifyToken, b64urlToStr } from "../lib/crypto";
import { getSetting, setSetting, logError } from "../lib/db";
import { HttpError, redirect } from "../lib/http";

/** Google OAuth for the owner's own Gmail (single user). Publish the consent screen to
 *  "In production" — in Testing, refresh tokens expire after 7 days. Unverified-app warning is OK for personal use. */
const SCOPES = (env: Env) => [
  "openid", "email",
  "https://www.googleapis.com/auth/gmail.send",
  ...(env.GMAIL_MODE === "modify" ? ["https://www.googleapis.com/auth/gmail.modify"] : []),
];
const redirectUri = (env: Env) => `${env.SITE_URL}/oauth/google/callback`;

/** Mounted behind Cloudflare Access at /admin/api/oauth/google/start. */
export async function googleStart(env: Env): Promise<Response> {
  if (!env.GOOGLE_CLIENT_ID) throw new HttpError(500, "GOOGLE_CLIENT_ID not set");
  const state = await signToken(env.APP_SECRET, { k: "google" }, 600);
  const qs = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID, redirect_uri: redirectUri(env), response_type: "code",
    scope: SCOPES(env).join(" "), access_type: "offline", prompt: "consent", include_granted_scopes: "true", state,
  });
  return redirect(`https://accounts.google.com/o/oauth2/v2/auth?${qs}`);
}

export async function googleCallback(req: Request, env: Env): Promise<Response> {
  const u = new URL(req.url);
  const st = await verifyToken<{ k: string }>(env.APP_SECRET, u.searchParams.get("state") || "");
  if (!st || st.k !== "google") throw new HttpError(400, "Bad OAuth state");
  const code = u.searchParams.get("code");
  if (!code) throw new HttpError(400, u.searchParams.get("error") || "Missing code");
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID!, client_secret: env.GOOGLE_CLIENT_SECRET!, redirect_uri: redirectUri(env), grant_type: "authorization_code" }),
  });
  const tok: any = await res.json().catch(() => ({}));
  if (!res.ok || !tok.refresh_token) throw new HttpError(400, `Token exchange failed: ${tok.error_description || tok.error || "no refresh_token (revoke app access and retry)"}`);
  let email = "";
  try { email = JSON.parse(b64urlToStr(String(tok.id_token).split(".")[1])).email || ""; } catch { /* optional */ }
  await setSetting(env, "google_refresh", await encryptString(env.APP_SECRET, tok.refresh_token));
  await setSetting(env, "google_email", email);
  await setSetting(env, "google_status", "ok");
  await setSetting(env, "google_scopes", tok.scope || "");
  await env.KV.put("google_at", tok.access_token, { expirationTtl: Math.max(60, (tok.expires_in ?? 3600) - 120) });
  return redirect("/admin/#health");
}

export async function getGoogleAccessToken(env: Env): Promise<string> {
  const cached = await env.KV.get("google_at");
  if (cached) return cached;
  const blob = await getSetting(env, "google_refresh");
  if (!blob) throw new HttpError(503, "Gmail not connected (cockpit → Health → Connect Gmail)");
  let refresh: string;
  try { refresh = await decryptString(env.APP_SECRET, blob); }
  catch (e) {
    // The stored token is unusable (APP_SECRET rotated): stop the outbox and ask for a reconnect, once.
    await setSetting(env, "google_status", "reauth_needed");
    await logError(env, "google_oauth", e);
    throw new HttpError(503, "Stored Gmail token is unreadable. Reconnect Gmail in the cockpit.");
  }
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ refresh_token: refresh, client_id: env.GOOGLE_CLIENT_ID || "", client_secret: env.GOOGLE_CLIENT_SECRET || "", grant_type: "refresh_token" }),
    signal: AbortSignal.timeout(10000),
  });
  const tok: any = await res.json().catch(() => ({}));
  if (!res.ok || !tok.access_token) {
    if (tok.error === "invalid_grant" || tok.error === "unauthorized_client") await setSetting(env, "google_status", "reauth_needed");
    await logError(env, "google_oauth", `${tok.error}: ${tok.error_description}`);
    throw new HttpError(503, "Gmail token refresh failed. Reconnect Gmail in the cockpit.");
  }
  await env.KV.put("google_at", tok.access_token, { expirationTtl: Math.max(60, (tok.expires_in ?? 3600) - 120) });
  return tok.access_token;
}
