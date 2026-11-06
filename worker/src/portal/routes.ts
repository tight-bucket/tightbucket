import type { Env } from "../env";
import { all, first, logError, run } from "../lib/db";
import { HttpError, clientIp, html, redirect } from "../lib/http";
import { b64url, b64urlToStr, sha256Hex, signToken, verifyToken } from "../lib/crypto";
import { bumpUsage, getUsage } from "../lib/usage";
import { escapeHtml, safeJson } from "../lib/util";
import { layout } from "../render/layout";
import { BRAND } from "../brand";
import { hashPassword, readCookie, verifyPassword } from "../admin/owner-auth";
import { ensureMember, type Member } from "../whop/entitlements";
import { dashboard, exportCsv, handleAction, readForm } from "../whop/view";
import { sendTransactional } from "../mail/sequences";
import { acceptInvite, ensureWorkspace, inviteTeammate, openWorkspace, qualifies, removeTeammate, renameWorkspace, revokeInvite, teamOf, workspaceActive, workspacesFor, type WorkspaceRow } from "./workspaces";
import { TEAM_STYLE, pickerBody, sprintCard, teamCard } from "./team";
import { leadsQuota, isoWeek, PER_RUN } from "../leads/plan";
import { buildPack, claim, getPrefs, leadsCsv, listLeads, makeReport, release, requireLeads, savePrefs, senderOf, setStatus, usage } from "../leads/packs";
import { leadsPage } from "../leads/page";
import { warmFor } from "../leads/warm";
import { ensureWidget, getWidget, listWidgetLeads, monthCount, rotateKey, saveWidget, widgetAllowed, widgetLeadsCsv, widgetPage } from "../leads/widget";
import { enqueueJob } from "../jobs";

/** Customer portal at /app: the same dashboard as the in-Whop app, on our own site, with its own sign-in.
 *  Separate from the owner cockpit (/admin) and the public site.
 *
 *  Sign-in methods (any of them opens the same member account):
 *   - Sign in with Whop: OAuth 2.1 + PKCE + OIDC, shown only once WHOP_APP_ID is a real app id (app_…).
 *     Matched by Whop user id; a verified Whop email may claim a comped portal account that has no Whop id yet.
 *   - Email link: one-time, 30 min, sent only to addresses that already belong to a member (no sign-up by email,
 *     no account enumeration: the reply is identical either way). Single use via members.last_link_at.
 *   - Password (optional, set from the dashboard): PBKDF2-SHA256 like the owner login.
 *
 *  Session: HttpOnly Secure SameSite=Lax cookie on /app, HMAC-signed {member, session_ver}; bumping session_ver
 *  (password change, "sign out everywhere", data deletion) kills every session. Every POST carries a per-session
 *  CSRF token and must come from our own origin.
 *
 *  Abuse limits: LOGIN_RL burst guard (5/min per IP); 20 failed passwords per IP per day; 10 per account per day
 *  (then that account's password sign-in pauses until midnight UTC; email link and Whop still work); 5 email links
 *  per address per day and 60 in total per day. Counters live in `usage` under ip: keys, which the retention sweep prunes. */

const COOKIE = "tb_member";
const OAUTH_COOKIE = "tb_oauth";
const SESSION_TTL = 30 * 86400;
const LINK_TTL = 30 * 60;
const IP_FAIL_MAX = 20;
const ACCOUNT_FAIL_MAX = 10;
const LINKS_PER_DAY = 5;
// All addresses together: sign-in links go out on the transactional lane, whose hourly cap is shared with replies
// and receipts (a Gmail lane: ≤18/h). Generous for real members, but a script cycling many member addresses can't
// crowd out everything else.
const LINKS_GLOBAL_PER_DAY = 60;
const MIN_PASSWORD = 10;
// Same cost as a real check, so "no such account" and "wrong password" take the same time.
const DUMMY_HASH = "pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

type PortalMember = Member & { session_ver: number; password_hash: string | null; last_link_at: number; comped: number };

export const whopOAuthReady = (env: Env) => /^app_[A-Za-z0-9]+$/.test(env.WHOP_APP_ID || "");
const siteOrigin = (env: Env, req: Request) => { try { return new URL(env.SITE_URL).origin; } catch { return new URL(req.url).origin; } };
const whopRedirectUri = (env: Env, req: Request) => `${siteOrigin(env, req)}/app/auth/whop/callback`;
const normEmail = (v: string | null) => (v || "").trim().toLowerCase().slice(0, 254);
const validEmail = (e: string) => /^[^@\s<>"]+@[^@\s<>"]+\.[a-z]{2,}$/i.test(e);
const rand = (n: number) => b64url(crypto.getRandomValues(new Uint8Array(n)));

function cookie(name: string, value: string, maxAge: number, path = "/app") {
  return `${name}=${value}; Path=${path}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}
function go(location: string, cookies: string[] = []) {
  const h = new Headers({ location, "cache-control": "no-store" });
  for (const c of cookies) h.append("set-cookie", c);
  return new Response(null, { status: 303, headers: h });
}
const loginWith = (q: Record<string, string>) => `/app/login?${new URLSearchParams(q)}`;
const sessionCookie = async (env: Env, m: Pick<PortalMember, "id" | "session_ver">) =>
  cookie(COOKIE, await signToken(env.APP_SECRET, { k: "member", m: m.id, v: m.session_ver ?? 0 }, SESSION_TTL), SESSION_TTL);

async function currentMember(req: Request, env: Env): Promise<PortalMember | null> {
  const p = await verifyToken<{ k: string; m: number; v: number }>(env.APP_SECRET, readCookie(req, COOKIE));
  if (!p || p.k !== "member" || !Number.isInteger(p.m)) return null;
  const m = await first<PortalMember>(env, "SELECT * FROM members WHERE id = ?", p.m);
  return m && (m.session_ver ?? 0) === p.v ? m : null;
}

/** POSTs only from our own pages: the request host or SITE_URL. Browsers send Origin on every form POST. */
function assertOwnOrigin(req: Request, env: Env) {
  const origin = req.headers.get("origin");
  if (!origin) return; // non-browser client: the CSRF token (authenticated actions) still applies
  if (origin !== new URL(req.url).origin && origin !== siteOrigin(env, req)) throw new HttpError(403, "Cross-site request refused");
}

async function burstLimited(env: Env, req: Request, what: string) {
  return !!env.LOGIN_RL && !(await env.LOGIN_RL.limit({ key: `${what}:${clientIp(req)}` })).success;
}

export async function portalApp(req: Request, env: Env, ctx: ExecutionContext, path: string): Promise<Response> {
  if (path === "/app") return redirect("/app/", 301);
  const seg = path.replace(/^\/app\/?/, "").split("/").filter(Boolean);
  const route = seg.join("/");
  const post = req.method === "POST";
  // HEAD = GET without a body (link checkers, uptime monitors). Not for the Whop OAuth hops, which have side effects.
  const get = req.method === "GET" || req.method === "HEAD";
  if (post) assertOwnOrigin(req, env);

  if (route === "login" && get) {
    if (await currentMember(req, env)) return go("/app/");
    return loginPage(env, new URL(req.url).searchParams);
  }
  if (route === "auth/password" && post) return passwordLogin(req, env);
  if (route === "auth/email" && post) return emailLink(req, env);
  if (route === "auth/link" && get) return linkConfirm(env, new URL(req.url).searchParams.get("t") || "");
  if (route === "auth/link" && post) return linkConsume(req, env);
  if (route === "auth/whop" && req.method === "GET") return whopStart(req, env);
  if (route === "auth/whop/callback" && req.method === "GET") return whopCallback(req, env, ctx);
  if (route === "logout" && post) return go(loginWith({ ok: "Signed out." }), [cookie(COOKIE, "", 0)]);
  if (route === "invite" && get) return inviteConfirm(env, new URL(req.url).searchParams.get("t") || "");
  if (route === "invite" && post) return inviteAccept(req, env);

  const m = await currentMember(req, env);
  if (!m) return go(route ? loginWith({ next: "1" }) : "/app/login");

  if (seg[0] === "api" && post) {
    const f = await readForm(req);
    const tok = await verifyToken<{ k: string; m: number; v: number }>(env.APP_SECRET, f.get("csrf"));
    if (!tok || tok.k !== "app-form" || tok.m !== m.id || tok.v !== (m.session_ver ?? 0)) return go(`/app/?err=${encodeURIComponent("That form expired. Please try again.")}`);
    const action = seg.slice(1);
    try {
      if (action.join("/") === "account/password") return await setPassword(req, env, m, f);
      if (action.join("/") === "account/signout-all") {
        await run(env, "UPDATE members SET session_ver = session_ver + 1 WHERE id = ?", m.id);
        return go(loginWith({ ok: "Signed out on every device." }), [cookie(COOKIE, "", 0)]);
      }
      await handleAction(env, m, action, f);
      return go("/app/?ok=1");
    } catch (e) {
      if (!(e instanceof HttpError)) await logError(env, `portal:${action.join("/")}`, e);
      return go(`/app/?err=${encodeURIComponent(e instanceof HttpError ? e.message : "Something went wrong")}`);
    }
  }
  if (route === "api/export.csv" && get) return exportCsv(env, m);
  if (seg[0] === "w" && seg[1]) return workspaceRoute(req, env, m, seg[1], seg.slice(2));
  if (route === "" && get) return home(env, m, new URL(req.url).searchParams);
  throw new HttpError(404, "Not found");
}

// ---------- pages ----------

const STYLE = `<style>
.tbp-auth{width:100%;max-width:440px;margin:24px auto!important;align-self:center;box-sizing:border-box}.tbp-auth h1{font-size:26px;margin:0 0 6px}
.tbp-auth form{display:grid;gap:10px;margin:14px 0 0}.tbp-auth label{display:grid;gap:4px;font-size:14px;font-weight:600}
.tbp-auth .btn{width:100%;justify-content:center;text-align:center}.tbp-or{display:flex;align-items:center;gap:10px;color:var(--muted);font-size:13px;margin:18px 0 4px}
.tbp-or:before,.tbp-or:after{content:"";flex:1;border-top:1px solid var(--line)}
.tbp-whop{background:#FA4616;border-color:#FA4616}.tbp-msg{padding:10px 12px;border-radius:10px;font-size:14px;margin:0 0 12px}
.tbp-err{background:#FEF2F2;border:1px solid #FECACA}.tbp-ok{background:var(--tint);border:1px solid #B9E2DC}
.tbp-bar{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;font-size:14px;margin:0 0 12px}
.tbp-bar form{margin:0}.tbp-acct{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:16px}
.tbp-acct form{display:grid;gap:8px}.tbp-acct ul{margin:6px 0 0;padding-left:18px}
</style>`;

function page(env: Env, title: string, body: string, status = 200) {
  return html(layout(env, { title: `${title} · ${BRAND.name}`, noindex: true, navCta: false, scripts: ["report.js"], body: STYLE + body }), status, { "cache-control": "no-store" });
}
const note = (qs: URLSearchParams) =>
  qs.get("err") ? `<div class="tbp-msg tbp-err" role="alert">${escapeHtml(qs.get("err")!.slice(0, 300))}</div>`
  : qs.get("ok") ? `<div class="tbp-msg tbp-ok" role="status">${escapeHtml(qs.get("ok")!.slice(0, 300))}</div>`
  : qs.get("sent") ? `<div class="tbp-msg tbp-ok" role="status">If that address belongs to a ${BRAND.name} account, a sign-in link is on its way. It can take up to 5 minutes; check spam too.</div>`
  : qs.get("next") ? `<div class="tbp-msg tbp-ok" role="status">Please sign in to continue.</div>` : "";

function loginPage(env: Env, qs: URLSearchParams) {
  const email = escapeHtml(normEmail(qs.get("email")));
  const whop = whopOAuthReady(env)
    ? `<a class="btn tbp-whop" href="/app/auth/whop">Sign in with Whop</a><div class="tbp-or">or use your email</div>` : "";
  return page(env, "Sign in", `<div class="card tbp-auth">
<h1>Sign in to your dashboard</h1>
<p class="muted small" style="margin:0 0 14px">Audits, monitored sites, white-label reports and your API key. Use the email address on your ${BRAND.name} or Whop account.</p>
${note(qs)}${whop}
<form method="post" action="/app/auth/password" data-once>
  <label>Email<input type="email" name="email" value="${email}" autocomplete="username" required maxlength="254"></label>
  <label>Password<input type="password" name="password" autocomplete="current-password" required maxlength="256"></label>
  <button class="btn" type="submit">Sign in</button>
</form>
<div class="tbp-or">no password yet?</div>
<form method="post" action="/app/auth/email" data-once>
  <label>Email<input type="email" name="email" value="${email}" autocomplete="email" required maxlength="254"></label>
  <button class="btn alt" type="submit">Email me a sign-in link</button>
</form>
<p class="small muted" style="margin:16px 0 0">New here? <a href="/go/free?src=app-login">Join free on Whop</a> or <a href="/">run a free audit</a>.</p>
</div>`);
}

function linkConfirm(env: Env, t: string) {
  // GET never signs in: mail scanners pre-open links, which would burn a single-use token. A button POST does.
  return page(env, "Confirm sign-in", `<div class="card tbp-auth"><h1>Continue to your dashboard</h1>
<p class="muted small">This one-time link signs this browser in for 30 days.</p>
<form method="post" action="/app/auth/link" data-once><input type="hidden" name="t" value="${escapeHtml(t.slice(0, 2000))}"><button class="btn" type="submit">Sign in</button></form></div>`);
}

async function formHidden(env: Env, m: PortalMember) {
  const csrf = await signToken(env.APP_SECRET, { k: "app-form", m: m.id, v: m.session_ver ?? 0 }, 60 * 60 * 12);
  return `<input type="hidden" name="csrf" value="${escapeHtml(csrf)}">`;
}

/** "Signed in as … [· workspace links] · Sign out" strip. */
function topBar(m: PortalMember, middle = "") {
  const who = escapeHtml(m.email || m.name || "your account");
  return `${STYLE}<div class="tbp-bar"><span class="muted">Signed in as <b style="color:var(--ink)">${who}</b>${middle}</span>
<form method="post" action="/app/logout"><button class="btn alt sm" type="submit">Sign out</button></form></div>`;
}

async function portalDashboard(env: Env, m: PortalMember, qs: URLSearchParams, workspaces: WorkspaceRow[] = []) {
  const hidden = await formHidden(env, m);
  const top = topBar(m, workspaces.length ? ` · <a href="/app/?pick=1">Your workspaces</a>` : "");
  return dashboard(env, m, qs, { action: (a) => `/app/api/${a}`, hidden, src: "app", account: accountCard(m, hidden), top, nav: [["account", "Account"]] });
}

/** Sign-in settings: always about the person signed in, whichever workspace they're looking at. */
function accountCard(m: PortalMember, hidden: string) {
  const methods = [
    m.whop_user_id ? "Sign in with Whop (linked)" : null,
    m.email ? `Email link to <b>${escapeHtml(m.email)}</b>` : null,
    m.password_hash ? "Password" : null,
  ].filter(Boolean);
  const account = `<div class="card" id="account"><h2 style="margin:0 0 4px;font-size:20px">Account and sign-in</h2>
<div class="tbp-acct">
<div><p class="small muted" style="margin:0">You can sign in with:</p><ul class="small">${methods.map((x) => `<li>${x}</li>`).join("")}</ul>
<form method="post" action="/app/api/account/signout-all" data-confirm="Sign out on every device, including this one?" style="margin-top:12px">${hidden}<button class="btn alt sm" type="submit">Sign out everywhere</button></form></div>
${m.email ? `<form method="post" action="/app/api/account/password" data-once>${hidden}
<b style="font-size:14px">${m.password_hash ? "Change password" : "Set a password"}</b><span class="small muted">Optional. At least ${MIN_PASSWORD} characters. Changing it signs out your other devices.</span>
<input type="email" name="username" value="${escapeHtml(m.email)}" autocomplete="username" hidden>
${m.password_hash ? `<input type="password" name="current" placeholder="Current password" autocomplete="current-password" required maxlength="256" aria-label="Current password">` : ""}
<input type="password" name="password" placeholder="New password" autocomplete="new-password" required minlength="${MIN_PASSWORD}" maxlength="256" aria-label="New password">
<input type="password" name="confirm" placeholder="Repeat new password" autocomplete="new-password" required minlength="${MIN_PASSWORD}" maxlength="256" aria-label="Repeat new password">
<div><button class="btn sm" type="submit">Save password</button></div></form>` : `<p class="small muted">Your account has no email address, so you sign in with Whop.</p>`}
</div></div>`;
  return account;
}

// ---------- workspaces ----------

const keepMsg = (qs: URLSearchParams) => {
  const out = new URLSearchParams();
  for (const k of ["ok", "err"]) { const v = qs.get(k); if (v) out.set(k, v.slice(0, 300)); }
  return out.toString() ? `?${out}` : "";
};

/** /app/: paid owners land in their workspace (created here if the purchase webhook was missed); people in several
 *  workspaces pick one; members without any keep the personal dashboard. */
async function home(env: Env, m: PortalMember, qs: URLSearchParams) {
  if (qualifies(m)) await ensureWorkspace(env, m.id);
  const list = await workspacesFor(env, m.id);
  const ownsOne = list.some((w) => w.role === "owner");
  if (!list.length || (qs.get("personal") && !ownsOne)) return portalDashboard(env, m, qs, list);
  if (list.length === 1 && !qs.get("pick")) return go(`/app/w/${list[0].slug}/${keepMsg(qs)}`);
  return page(env, "Your workspaces", topBar(m) + note(qs) + pickerBody(list, !ownsOne));
}

async function workspaceRoute(req: Request, env: Env, m: PortalMember, slug: string, rest: string[]): Promise<Response> {
  const o = await openWorkspace<PortalMember>(env, slug, m.id);
  if (!o) return go(`/app/?err=${encodeURIComponent("You're not a member of that workspace.")}`);
  const { ws, owner } = o;
  const isOwner = ws.role === "owner";
  const base = `/app/w/${ws.slug}/`;
  if (!isOwner && !workspaceActive(owner, ws)) {
    return page(env, "Workspace paused", `${topBar(m)}<div class="card tbp-auth"><h1>${escapeHtml(ws.name)} is paused</h1>
<p class="muted">The workspace's plan has ended, so it's closed to teammates for now. Nothing is deleted: it reopens as soon as the owner renews.</p>
<p><a class="btn alt" href="/app/?pick=1">Your other workspaces</a></p></div>`, 403);
  }
  const route = rest.join("/");
  if (rest[0] === "api" && req.method === "POST") {
    const f = await readForm(req);
    const tok = await verifyToken<{ k: string; m: number; v: number }>(env.APP_SECRET, f.get("csrf"));
    if (!tok || tok.k !== "app-form" || tok.m !== m.id || tok.v !== (m.session_ver ?? 0)) return go(`${base}?err=${encodeURIComponent("That form expired. Please try again.")}`);
    const action = rest.slice(1).join("/");
    const ownerOnly = () => { if (!isOwner) throw new HttpError(403, "Only the workspace owner can do that."); };
    const back = action.startsWith("leads/widget") ? `${base}leads/widget` : action.startsWith("leads/") ? `${base}leads` : base;
    try {
      switch (action) {
        case "team/invite": ownerOnly(); await inviteTeammate(env, ws, owner, f.get("email") || ""); return go(`${base}?ok=1#team`);
        case "team/revoke": ownerOnly(); await revokeInvite(env, ws, Number(f.get("id")) || 0); return go(`${base}?ok=1#team`);
        case "team/remove": ownerOnly(); await removeTeammate(env, ws, Number(f.get("id")) || 0); return go(`${base}?ok=1#team`);
        case "workspace/rename": ownerOnly(); await renameWorkspace(env, ws, f.get("name") || ""); return go(`${base}?ok=1#team`);
        case "leads/prefs": {
          ownerOnly();
          await savePrefs(env, ws.id, owner, f);
          return go(`${base}leads?ok=${encodeURIComponent(await firstPack(env, ws.id))}`);
        }
        case "leads/widget": case "leads/widget/rotate": {
          ownerOnly();
          if (!widgetAllowed(owner)) throw new HttpError(402, "The audit widget is part of Leads Pro.");
          if (action === "leads/widget") await saveWidget(env, ws.id, f); else await rotateKey(env, ws.id);
          return go(`${base}leads/widget?ok=${encodeURIComponent(action === "leads/widget" ? "Saved." : "New key made. Paste the new snippet on your site.")}`);
        }
        case "leads/status": case "leads/claim": case "leads/release": case "leads/report": {
          requireLeads(owner);
          const domain = (f.get("domain") || "").trim().toLowerCase();
          if (!/^[a-z0-9.-]{3,253}$/.test(domain)) throw new HttpError(400, "Unknown store");
          let ok = "Saved.";
          if (action === "leads/status") await setStatus(env, ws.id, domain, f.get("status") || "");
          else if (action === "leads/claim") { await claim(env, ws.id, owner, domain); ok = `${domain} is yours for 30 days: no other subscriber will be sent it.`; }
          else if (action === "leads/release") { await release(env, ws.id, domain); ok = "Claim released."; }
          else { await makeReport(env, ws.id, owner, domain); ok = `Report ready for ${domain}.`; }
          const d = await first<{ id: number; week: string }>(env, "SELECT id, week FROM lead_deliveries WHERE workspace_id = ? AND domain = ?", ws.id, domain);
          return go(`${base}leads?${d ? `week=${d.week}&` : ""}ok=${encodeURIComponent(ok)}${d ? `#lead-${d.id}` : ""}`);
        }
        case "team/leave":
          if (isOwner) throw new HttpError(400, "The owner can't leave their own workspace.");
          await removeTeammate(env, ws, m.id);
          return go(`/app/?pick=1&ok=${encodeURIComponent(`You left ${ws.name}.`)}`);
        default:
          await handleAction(env, owner, rest.slice(1), f, ws.role);
          return go(`${base}?ok=1`);
      }
    } catch (e) {
      if (!(e instanceof HttpError)) await logError(env, `portal:ws:${action}`, e);
      return go(`${back}?err=${encodeURIComponent(e instanceof HttpError ? e.message : "Something went wrong")}`);
    }
  }
  const get = req.method === "GET" || req.method === "HEAD";
  const lq = leadsQuota(owner);
  if ((route === "leads/widget" || route === "leads/widget.csv") && get) {
    const qs = new URL(req.url).searchParams;
    const allowed = widgetAllowed(owner);
    if (route === "leads/widget.csv") {
      if (!allowed) throw new HttpError(402, "The audit widget is part of Leads Pro.");
      return new Response(widgetLeadsCsv(env, await listWidgetLeads(env, ws.id, 5000)), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": "attachment; filename=widget-leads.csv", "cache-control": "private, no-store" } });
    }
    const top = topBar(m, ` · <a href="${base}"><b style="color:var(--ink)">${escapeHtml(ws.name)}</b></a> · <a href="${base}leads">Leads</a> · Widget`);
    const w = allowed ? (isOwner ? await ensureWidget(env, ws.id) : await getWidget(env, ws.id)) : null;
    const body = widgetPage(env, { base, hidden: await formHidden(env, m), isOwner, allowed, w, used: allowed ? await monthCount(env, ws.id) : 0,
      leads: allowed ? await listWidgetLeads(env, ws.id) : [], brandName: safeJson<{ name?: string }>(owner.branding_json, {})?.name || null });
    return page(env, `Audit widget · ${ws.name}`, `${top}${note(qs)}${body}`, allowed ? 200 : 402);
  }
  if ((route === "leads" || route === "leads.csv") && get) {
    const qs = new URL(req.url).searchParams;
    const top = topBar(m, ` · <a href="${base}"><b style="color:var(--ink)">${escapeHtml(ws.name)}</b></a> · Leads`);
    if (!lq) return page(env, "Leads", `${top}<div class="card tbp-auth"><h1>Leads isn't on this plan</h1><p class="muted">TightBucket Leads sends agencies a weekly pack of online stores with a proven problem they fix. It isn't part of this workspace's plan.</p><p><a class="btn alt" href="${base}">Back to the workspace</a></p></div>`, 402);
    const week = /^\d{4}-W\d{2}$/.test(qs.get("week") || "") ? qs.get("week")! : "";
    const prefs = await getPrefs(env, ws.id);
    const sender = senderOf(prefs, owner);
    if (route === "leads.csv") {
      const leads = await listLeads(env, ws.id, { week: week || undefined });
      return new Response(leadsCsv(env, leads, sender), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename=tightbucket-leads${week ? `-${week}` : ""}.csv`, "cache-control": "private, no-store" } });
    }
    const weeks = (await all<{ week: string }>(env, "SELECT DISTINCT week FROM lead_deliveries WHERE workspace_id = ? ORDER BY week DESC LIMIT 12", ws.id)).map((r) => r.week);
    const shown = week || weeks[0] || isoWeek(new Date());
    const brand = safeJson<{ name?: string }>(owner.branding_json, {})?.name || null;
    const body = leadsPage(env, { base, hidden: await formHidden(env, m), isOwner, quota: lq, planName: PLAN_NAME[owner.plan] ?? "Your plan", prefs,
      used: await usage(env, ws.id), weeks, week: shown, leads: await listLeads(env, ws.id, { week: shown }), sender, whiteLabelName: brand,
      warm: lq.claims ? await warmFor(env, ws.id) : [] });
    return page(env, `Leads · ${ws.name}`, `${top}${note(qs)}${body}`);
  }
  if (route === "api/export.csv" && get) return exportCsv(env, owner);
  if (route === "" && get) {
    const hidden = await formHidden(env, m);
    const team = await teamOf(env, ws, owner);
    const others = (await workspacesFor(env, m.id)).length > 1;
    const top = topBar(m, ` · <b style="color:var(--ink)">${escapeHtml(ws.name)}</b>${others ? ` · <a href="/app/?pick=1">Switch</a>` : ""}`);
    return dashboard(env, owner, new URL(req.url).searchParams, {
      action: (a) => `${base}api/${a}`, hidden, src: "app", top, account: accountCard(m, hidden), role: ws.role,
      viewerName: m.id === owner.id ? undefined : m.name || "", title: ws.name,
      nav: [...(lq ? [["leads", "Leads"]] : []), ...(ws.sprint_status ? [["sprint", "Fix Sprint"]] : []), ["team", "Team"], ["account", "Account"]],
      extra: TEAM_STYLE + (lq ? await leadsCard(env, ws.id, base, lq) : "") + sprintCard(ws) + teamCard({ ws, team, viewerId: m.id, action: (a) => `${base}api/${a}`, hidden }),
    });
  }
  throw new HttpError(404, "Not found");
}

function inviteConfirm(env: Env, t: string) {
  return page(env, "Join workspace", `<div class="card tbp-auth"><h1>Join the workspace</h1>
<p class="muted small">You were invited to a ${BRAND.name} workspace. Joining signs this browser in with the invited email address.</p>
<form method="post" action="/app/invite" data-once><input type="hidden" name="t" value="${escapeHtml(t.slice(0, 2000))}"><button class="btn" type="submit">Join</button></form></div>`);
}

async function inviteAccept(req: Request, env: Env): Promise<Response> {
  const f = await readForm(req);
  const p = await verifyToken<{ k: string; i: number; w: number }>(env.APP_SECRET, f.get("t"));
  if (!p || p.k !== "invite" || !Number.isInteger(p.i) || !Number.isInteger(p.w)) return go(loginWith({ err: "That invite link isn't valid any more. Ask the workspace owner for a new one." }));
  const r = await acceptInvite(env, p.i, p.w);
  if ("error" in r) return go(loginWith({ err: r.error }));
  const m = await first<PortalMember>(env, "SELECT * FROM members WHERE id = ?", r.memberId);
  if (!m) return go(loginWith({ err: "Something went wrong. Please try the link again." }));
  return go(`/app/w/${r.ws.slug}/?ok=${encodeURIComponent(`Welcome to ${r.ws.name}.`)}`, [await sessionCookie(env, m)]);
}

// ---------- sign-in handlers ----------

async function passwordLogin(req: Request, env: Env): Promise<Response> {
  const f = await readForm(req);
  const email = normEmail(f.get("email"));
  const back = (err: string) => go(loginWith({ err, email }));
  if (await burstLimited(env, req, "member-login")) return back("Too many attempts. Wait a minute and try again.");
  const ipKey = `ip:${clientIp(req)}:member-fail`;
  if ((await getUsage(env, ipKey, "day")) >= IP_FAIL_MAX) return back("Too many failed sign-ins from your network today. Use the email link instead.");
  const password = (f.get("password") || "").slice(0, 256);
  const m = validEmail(email)
    ? await first<PortalMember>(env, "SELECT * FROM members WHERE lower(email) = ? AND password_hash IS NOT NULL ORDER BY id LIMIT 1", email) : null;
  const acctKey = m ? `ip:member-${m.id}:pw-fail` : "";
  if (m && (await getUsage(env, acctKey, "day")) >= ACCOUNT_FAIL_MAX) {
    return back("Password sign-in for this account is paused until midnight UTC after repeated failures. Use the email link instead.");
  }
  const ok = await verifyPassword(password, m?.password_hash || DUMMY_HASH);
  if (!m || !ok) {
    await bumpUsage(env, ipKey, "day");
    if (m) await bumpUsage(env, acctKey, "day");
    return back("Wrong email or password.");
  }
  return go("/app/", [await sessionCookie(env, m)]);
}

async function emailLink(req: Request, env: Env): Promise<Response> {
  const f = await readForm(req);
  const email = normEmail(f.get("email"));
  if (await burstLimited(env, req, "member-link")) return go(loginWith({ err: "Too many requests. Wait a minute and try again.", email }));
  if (!validEmail(email)) return go(loginWith({ err: "Enter a valid email address.", email }));
  // Paid members first if an address appears on more than one account.
  const m = await first<PortalMember>(env, `SELECT * FROM members WHERE lower(email) = ?
    ORDER BY CASE WHEN status IN ('active','trialing','past_due') AND plan != 'free' THEN 0 ELSE 1 END, id DESC LIMIT 1`, email);
  if (m?.email) {
    const sent = await bumpUsage(env, `ip:link-${(await sha256Hex(email)).slice(0, 24)}`, "day");
    if (sent <= LINKS_PER_DAY && (await getUsage(env, "ip:links-global", "day")) < LINKS_GLOBAL_PER_DAY) {
      await bumpUsage(env, "ip:links-global", "day");
      const t = await signToken(env.APP_SECRET, { k: "mlink", m: m.id, iat: Math.floor(Date.now() / 1000) }, LINK_TTL);
      const first_ = (m.name || "").trim().split(/\s+/)[0] || "there";
      await sendTransactional(env, "login_link", m.email, { name: first_, link: `${siteOrigin(env, req)}/app/auth/link?t=${encodeURIComponent(t)}` }, { memberId: m.id });
    }
  }
  // Same answer whether or not the address has an account (no enumeration).
  return go(loginWith({ sent: "1", email }));
}

async function linkConsume(req: Request, env: Env): Promise<Response> {
  const f = await readForm(req);
  const p = await verifyToken<{ k: string; m: number; iat: number }>(env.APP_SECRET, f.get("t"));
  const dead = () => go(loginWith({ err: "That sign-in link has expired or was already used. Request a new one below." }));
  if (!p || p.k !== "mlink" || !Number.isInteger(p.m) || !Number.isInteger(p.iat)) return dead();
  // Single use: only a link newer than the last one used can sign in (also retires older unused links).
  const m = await first<PortalMember>(env, "UPDATE members SET last_link_at = ? WHERE id = ? AND last_link_at < ? RETURNING *", p.iat, p.m, p.iat);
  if (!m) return dead();
  return go("/app/", [await sessionCookie(env, m)]);
}

async function setPassword(req: Request, env: Env, m: PortalMember, f: URLSearchParams): Promise<Response> {
  if (!m.email) throw new HttpError(400, "Your account has no email address, so a password can't be used. Sign in with Whop.");
  if (await burstLimited(env, req, "member-pw")) throw new HttpError(429, "Too many attempts. Wait a minute and try again.");
  const pw = f.get("password") || "";
  if (pw.length < MIN_PASSWORD || pw.length > 256) throw new HttpError(400, `Use at least ${MIN_PASSWORD} characters.`);
  if (pw !== f.get("confirm")) throw new HttpError(400, "The two new passwords don't match.");
  if (m.password_hash && !(await verifyPassword((f.get("current") || "").slice(0, 256), m.password_hash))) throw new HttpError(400, "Your current password is wrong.");
  const updated = await first<PortalMember>(env,
    "UPDATE members SET password_hash = ?, session_ver = session_ver + 1, updated_at = datetime('now') WHERE id = ? RETURNING *", await hashPassword(pw), m.id);
  return go("/app/?ok=1#account", [await sessionCookie(env, updated ?? m)]); // this browser stays signed in
}

// ---------- Sign in with Whop (OAuth 2.1 + PKCE + OIDC) ----------

async function whopStart(req: Request, env: Env): Promise<Response> {
  if (!whopOAuthReady(env)) return go(loginWith({ err: "Sign in with Whop isn't switched on yet. Use your email instead." }));
  // The redirect URI registered on Whop is on SITE_URL; start there so the PKCE cookie is on the same host.
  const site = siteOrigin(env, req);
  if (new URL(req.url).origin !== site) return redirect(`${site}/app/auth/whop`, 302);
  const verifier = rand(32), state = rand(16), nonce = rand(16);
  const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const c = await signToken(env.APP_SECRET, { k: "whop-oauth", s: state, n: nonce, cv: verifier }, 600);
  const qs = new URLSearchParams({
    response_type: "code", client_id: env.WHOP_APP_ID, redirect_uri: whopRedirectUri(env, req), scope: "openid profile email",
    state, nonce, code_challenge: challenge, code_challenge_method: "S256",
  });
  const h = new Headers({ location: `https://api.whop.com/oauth/authorize?${qs}`, "cache-control": "no-store" });
  h.append("set-cookie", cookie(OAUTH_COOKIE, c, 600, "/app/auth/whop"));
  return new Response(null, { status: 302, headers: h });
}

async function whopCallback(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const u = new URL(req.url);
  const clear = cookie(OAUTH_COOKIE, "", 0, "/app/auth/whop");
  const fail = (err: string) => go(loginWith({ err }), [clear]);
  if (!whopOAuthReady(env)) return fail("Sign in with Whop isn't switched on yet.");
  if (u.searchParams.get("error")) return fail("Whop sign-in was cancelled. Try again, or use your email.");
  const c = await verifyToken<{ k: string; s: string; n: string; cv: string }>(env.APP_SECRET, readCookie(req, OAUTH_COOKIE));
  const code = u.searchParams.get("code") || "";
  if (!c || c.k !== "whop-oauth" || c.s !== u.searchParams.get("state") || !code) return fail("That sign-in attempt expired. Please try again.");
  try {
    const res = await fetch("https://api.whop.com/oauth/token", {
      method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({ grant_type: "authorization_code", code, redirect_uri: whopRedirectUri(env, req), client_id: env.WHOP_APP_ID, code_verifier: c.cv, ...(env.WHOP_CLIENT_SECRET ? { client_secret: env.WHOP_CLIENT_SECRET } : {}) }),
    });
    const tok: any = await res.json().catch(() => ({}));
    if (!res.ok || typeof tok.access_token !== "string") throw new Error(`token exchange ${res.status}: ${tok.error_description || tok.error || ""}`);
    // The ID token came straight from Whop over TLS, so its claims are trusted; the nonce ties it to this browser.
    if (typeof tok.id_token === "string") {
      let claims: any = null;
      try { claims = JSON.parse(b64urlToStr(tok.id_token.split(".")[1] || "")); } catch { /* malformed */ }
      if (!claims || claims.nonce !== c.n) throw new Error("id_token nonce mismatch");
    }
    const infoRes = await fetch("https://api.whop.com/oauth/userinfo", { headers: { authorization: `Bearer ${tok.access_token}` }, signal: AbortSignal.timeout(10_000) });
    const info: any = await infoRes.json().catch(() => ({}));
    if (!infoRes.ok || typeof info.sub !== "string" || !/^user_[A-Za-z0-9]+$/.test(info.sub)) throw new Error(`userinfo ${infoRes.status}`);
    // We only needed the identity: revoke the refresh token straight away (nothing is stored).
    if (typeof tok.refresh_token === "string") {
      ctx.waitUntil(fetch("https://api.whop.com/oauth/revoke", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: tok.refresh_token, client_id: env.WHOP_APP_ID }), signal: AbortSignal.timeout(5000) }).then(() => {}, () => {}));
    }
    const email = typeof info.email === "string" ? normEmail(info.email) : "";
    let m = await first<PortalMember>(env, "SELECT * FROM members WHERE whop_user_id = ?", info.sub);
    if (!m && email && info.email_verified === true) {
      // A portal-only (comped) account with the same verified email gets linked to this Whop user.
      m = await first<PortalMember>(env, "UPDATE members SET whop_user_id = ?, updated_at = datetime('now') WHERE id = (SELECT id FROM members WHERE lower(email) = ? AND whop_user_id IS NULL ORDER BY id LIMIT 1) RETURNING *", info.sub, email);
    }
    if (!m) m = (await ensureMember(env, info.sub, { email: email || undefined, name: (info.name || info.preferred_username || undefined) as string | undefined })) as PortalMember;
    return go("/app/", [clear, await sessionCookie(env, m)]);
  } catch (e) {
    await logError(env, "portal:whop_oauth", e);
    return fail("Whop sign-in didn't complete. Please try again, or use your email.");
  }
}

const PLAN_NAME: Record<string, string> = { leads: "Leads", leads_pro: "Leads Pro", agency: "Agency" };

/** After the first save (or a save with nothing delivered this week yet), the pack is started at once: one run here,
 *  the rest by the job queue. Later saves apply from the next Monday pack. */
async function firstPack(env: Env, wsId: number): Promise<string> {
  if ((await usage(env, wsId)).week > 0) return "Settings saved. They apply from Monday's pack.";
  const r = await buildPack(env, wsId, new Date(), PER_RUN);
  if (r.more) await enqueueJob(env, "leads_pack", { ws: wsId, added: r.added });
  if (r.added) return `Your first ${r.added} leads are below${r.more ? ", and more are on the way in the next few minutes" : ""}.`;
  return "Settings saved. No stores match right now. The harvest checks new stores every day; a wider niche, no keyword or another kind of work will find more.";
}

async function leadsCard(env: Env, wsId: number, base: string, q: { perWeek: number; perMonth: number }) {
  const u = await usage(env, wsId);
  return `<div class="card" id="leads"><h2 style="margin:0 0 4px;font-size:20px">Leads</h2>
<p class="small muted" style="margin:0 0 10px">Stores with a proven problem you fix, with evidence and an opener. ${u.week} of ${q.perWeek} this week, ${u.month} of ${q.perMonth} this month.</p>
<a class="btn" href="${base}leads">Open Leads</a></div>`;
}
