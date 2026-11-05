import type { Env } from "../env";
import { all, getSetting, logError, run, setSetting } from "../lib/db";
import { decryptString, encryptString, signToken, verifyToken } from "../lib/crypto";
import { HttpError, redirect } from "../lib/http";

/** LinkedIn "Share on LinkedIn" (w_member_social) — posts the OWNER's own approved content on schedule.
 *  This is an official API use (not automation of connections/DMs). Tokens last ~60 days → cockpit warns before expiry. */
const redirectUri = (env: Env) => `${env.SITE_URL}/oauth/linkedin/callback`;

export async function linkedinStart(env: Env): Promise<Response> {
  if (!env.LINKEDIN_CLIENT_ID) throw new HttpError(500, "LINKEDIN_CLIENT_ID not set");
  const state = await signToken(env.APP_SECRET, { k: "linkedin" }, 600);
  const qs = new URLSearchParams({ response_type: "code", client_id: env.LINKEDIN_CLIENT_ID, redirect_uri: redirectUri(env), scope: "openid profile w_member_social", state });
  return redirect(`https://www.linkedin.com/oauth/v2/authorization?${qs}`);
}

export async function linkedinCallback(req: Request, env: Env): Promise<Response> {
  const u = new URL(req.url);
  const st = await verifyToken<{ k: string }>(env.APP_SECRET, u.searchParams.get("state") || "");
  if (!st || st.k !== "linkedin") throw new HttpError(400, "Bad OAuth state");
  // The owner pressed "Cancel" on LinkedIn (or the app lacks a product): say so instead of a failed token exchange.
  if (u.searchParams.get("error")) throw new HttpError(400, `LinkedIn sign-in was not completed: ${(u.searchParams.get("error_description") || u.searchParams.get("error") || "").slice(0, 200)}`);
  // Timeouts + tolerant parsing: an outage page (HTML) must give a readable error, not "Unexpected token <".
  const res = await fetch("https://www.linkedin.com/oauth/v2/accessToken", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code: u.searchParams.get("code") || "", redirect_uri: redirectUri(env), client_id: env.LINKEDIN_CLIENT_ID!, client_secret: env.LINKEDIN_CLIENT_SECRET! }),
    signal: AbortSignal.timeout(10_000),
  });
  const tok: any = await res.json().catch(() => ({}));
  if (!res.ok || !tok.access_token) throw new HttpError(400, `LinkedIn token exchange failed: ${tok.error_description || tok.error || `HTTP ${res.status}`}`);
  const meRes = await fetch("https://api.linkedin.com/v2/userinfo", { headers: { authorization: `Bearer ${tok.access_token}` }, signal: AbortSignal.timeout(10_000) });
  const me: any = await meRes.json().catch(() => ({}));
  if (!meRes.ok || !me.sub) throw new HttpError(400, `LinkedIn profile lookup failed (HTTP ${meRes.status}). Check the app has "Sign In with LinkedIn using OpenID Connect".`);
  await setSetting(env, "linkedin_token", await encryptString(env.APP_SECRET, tok.access_token));
  await setSetting(env, "linkedin_sub", me.sub);
  await setSetting(env, "linkedin_expires", new Date(Date.now() + (tok.expires_in ?? 5184000) * 1000).toISOString());
  return redirect("/admin/#health");
}

export async function postToLinkedIn(env: Env, text: string): Promise<string> {
  const blob = await getSetting(env, "linkedin_token");
  const sub = await getSetting(env, "linkedin_sub");
  if (!blob || !sub) throw new Error("LinkedIn not connected");
  let token: string;
  try { token = await decryptString(env.APP_SECRET, blob); }
  catch { throw new Error("Stored LinkedIn token is unreadable (APP_SECRET changed). Reconnect LinkedIn in Health."); }
  // /v2/ugcPosts is the retired surface. The current Posts API is POST /rest/posts and REQUIRES a
  // Linkedin-Version: YYYYMM header (omitting it fails the call). Link visibility moved from the nested
  // specificContent block to flat fields. LINKEDIN_API_VERSION is the pinned version, bumped in wrangler.toml.
  const res = await fetch("https://api.linkedin.com/rest/posts", {
    signal: AbortSignal.timeout(15000),
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "X-Restli-Protocol-Version": "2.0.0",
      "Linkedin-Version": env.LINKEDIN_API_VERSION || "202509",
    },
    body: JSON.stringify({
      author: `urn:li:person:${sub}`,
      commentary: text.slice(0, 3000),
      visibility: "PUBLIC",
      distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: false,
    }),
  });
  if (res.status === 401) {
    // Expired or revoked early: make the Health gate show it instead of waiting for the 60-day date.
    await setSetting(env, "linkedin_expires", new Date().toISOString());
    throw new Error("LinkedIn token expired or was revoked. Reconnect LinkedIn in Health.");
  }
  if (!res.ok) throw new Error(`LinkedIn post ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
  return res.headers.get("x-restli-id") || "posted";
}

/** Publish approved (status=scheduled) LinkedIn items whose time has come. Max 2/run. */
export async function processScheduledPosts(env: Env): Promise<number> {
  // Not configured → nothing can post: skip the two claim queries this cron would otherwise run 288×/day.
  if (!env.LINKEDIN_CLIENT_ID || !env.LINKEDIN_CLIENT_SECRET) return 0;
  // Claim atomically (scheduled → posting) so a cockpit "Post now" tap and this run can't both publish it.
  // A run that died mid-post leaves 'posting'; after 30 minutes it's surfaced as failed for a human to check.
  await run(env, "UPDATE content_items SET status = 'failed', error = 'Interrupted while posting: check LinkedIn before retrying' WHERE status = 'posting' AND scheduled_for < datetime('now','-30 minutes')");
  const due = await all<any>(env, `UPDATE content_items SET status = 'posting' WHERE id IN (SELECT id FROM content_items WHERE channel = 'linkedin'
    AND status = 'scheduled' AND scheduled_for <= datetime('now') ORDER BY scheduled_for LIMIT 2) RETURNING *`);
  let n = 0;
  for (const c of due) {
    try {
      const ref = await postToLinkedIn(env, c.body);
      await run(env, "UPDATE content_items SET status = 'posted', posted_ref = ? WHERE id = ?", ref, c.id);
      n++;
    } catch (e) {
      await run(env, "UPDATE content_items SET status = 'failed', error = ? WHERE id = ?", String(e).slice(0, 300), c.id);
      await logError(env, "linkedin_post", e);
    }
  }
  return n;
}
