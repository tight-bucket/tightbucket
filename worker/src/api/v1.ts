import type { Env, Module } from "../env";
import { MODULES } from "../env";
import { first } from "../lib/db";
import { b64url, hmacSha256, timingSafeEqual } from "../lib/crypto";
import { CORS_HEADERS, HttpError, json, readObject, str } from "../lib/http";
import { bumpUsage } from "../lib/usage";
import { loadAudit, runAudit } from "../audit/runner";
import { entitlements, type Member } from "../whop/entitlements";

/** Public API for Pro/Agency members + integrations (WordPress plugin, Chrome extension, Shopify app).
 *  Key = tb_<memberId>_<hmac> → stateless, no key table needed; rotate all by changing APP_SECRET. */
export async function apiKeyFor(env: Env, memberId: number) {
  return `tb_${memberId}_${b64url(await hmacSha256(env.APP_SECRET, `api:${memberId}`)).slice(0, 24)}`;
}

async function auth(req: Request, env: Env): Promise<Member> {
  const key = req.headers.get("x-api-key") || "";
  const m = key.match(/^tb_(\d+)_([A-Za-z0-9_-]{24})$/);
  if (!m || !timingSafeEqual(key, await apiKeyFor(env, Number(m[1])))) throw new HttpError(401, "Invalid API key");
  const member = await first<Member>(env, "SELECT * FROM members WHERE id = ?", Number(m[1]));
  if (!member) throw new HttpError(401, "Unknown member");
  return member;
}

export async function apiV1(req: Request, env: Env, path: string): Promise<Response> {
  const res = await route(req, env, path);
  const h = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) h.set(k, v);
  return new Response(res.body, { status: res.status, headers: h });
}

async function route(req: Request, env: Env, path: string): Promise<Response> {
  const member = await auth(req, env);
  const ent = await entitlements(env, member);
  if (!ent.exports) throw new HttpError(402, "API access is on Pro and Agency");
  if (req.method === "GET" && path === "/api/v1/me") return json({ plan: ent.plan, auditsLeft: ent.auditsLeft, monitors: `${ent.monitorsUsed}/${ent.monitorsAllowed}` });
  if (req.method === "POST" && path === "/api/v1/audits") {
    const b = await readObject(req);
    if (ent.auditsLeft <= 0) throw new HttpError(402, "Audit quota reached");
    const module = (MODULES.includes(b.module as Module) ? b.module : "saas") as Module;
    // Charge the quota only for an audit that actually ran (a typo or a down site costs nothing).
    const a = await runAudit(env, { url: str(b.url), module, source: "api", memberId: member.id, withLlm: true });
    await bumpUsage(env, `member:${member.id}:audit`, ent.period);
    return json({ slug: a.slug, score: a.score, url: `${env.SITE_URL}/r/${a.slug}`, summary: a.summary, findings: a.findings });
  }
  const m = path.match(/^\/api\/v1\/audits\/([a-z0-9-]+)$/);
  if (req.method === "GET" && m) {
    const a = await loadAudit(env, m[1]);
    if (!a || a.memberId !== member.id) throw new HttpError(404, "Not found");
    return json(a);
  }
  throw new HttpError(404, "Not found");
}
