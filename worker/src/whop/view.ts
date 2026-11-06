import { unpackFindings } from "../audit/store";
import type { Env, Module } from "../env";
import { MODULES, isDev } from "../env";
import { all, first, logError, run } from "../lib/db";
import { HttpError, html, readBodyText, redirect } from "../lib/http";
import { bumpUsage } from "../lib/usage";
import { domainOf, escapeHtml, normalizeUrl, safeJson } from "../lib/util";
import { layout } from "../render/layout";
import { MODULE_LABEL } from "../render/report";
import { runAudit } from "../audit/runner";
import { ensureRefCode, recordReferral } from "../growth/referrals";
import { apiKeyFor } from "../api/v1";
import { signToken, verifyToken } from "../lib/crypto";
import { checkAccess, getUser } from "./client";
import { ensureMember, entitlements, type Member } from "./entitlements";
import { whopUserId } from "./token";
import { BRAND, band, bandClass } from "../brand";
import { contactEmail } from "../lib/identity";
import { ensureWorkspace, handoverLink, qualifies, workspacesFor } from "../portal/workspaces";

/** Whop app (iframe) — configure in Whop dev dashboard:
 *   Base URL:        {SITE_URL}/whop
 *   Experience path: /experiences/[experienceId]
 *   Dashboard path:  /dashboard/[companyId]
 *  All in-app links/forms are RELATIVE ("../api/x") so they work both through the Whop proxy and directly. */
export async function whopApp(req: Request, env: Env, path: string): Promise<Response> {
  const userId = await whopUserId(req, env);
  const url = new URL(req.url);
  const seg = path.replace(/^\/whop\/?/, "").split("/").filter(Boolean);

  // Seller dashboard → point at our own cockpit (Access-protected)
  if (seg[0] === "dashboard") return html(layout(env, { title: "Seller dashboard", noindex: true, navCta: false, body: `<div class="card"><h1 style="margin:0 0 6px;font-size:24px">Seller tools live in your cockpit</h1>
<p class="muted">Members, revenue, outreach, inbox, content and quota health are all in the TightBucket cockpit (owner sign-in with your password).</p>
<p><a class="btn" target="_blank" rel="noopener" href="${env.SITE_URL}/admin/">Open the cockpit</a> <a class="btn alt" target="_blank" rel="noopener" href="${env.SITE_URL}/products">View products</a></p></div>` }));

  // State-changing posts must come from our own page (through the Whop proxy or directly), never from a
  // third-party site riding on the user's Whop session (CSRF).
  if (req.method === "POST") assertWhopOrigin(req, env);
  const form = req.method === "POST" ? await readForm(req) : new URLSearchParams();
  const expId = (seg[0] === "experiences" ? seg[1] : url.searchParams.get("exp") || form.get("exp") || "")?.slice(0, 100) || "";
  if (expId && env.WHOP_API_KEY && !isDev(env)) {
    // Whop's proxy already gates who can open the app; if the access API is down, don't lock paying users out.
    const level = await checkAccess(env, userId, expId).catch(async (e) => { await logError(env, "whop_access", e); return "unknown"; });
    if (level === "no_access") return html(layout(env, { title: "No access", noindex: true, body: `<div class="card">You don't have access yet. <a href="${escapeHtml(env.WHOP_FREE_URL)}" target="_blank" rel="noopener">Join free on Whop</a>.</div>` }), 403);
  }
  let member = await first<Member>(env, "SELECT * FROM members WHERE whop_user_id = ?", userId);
  if (!member) {
    const profile = env.WHOP_API_KEY ? await getUser(env, userId).catch(() => null) : null;
    member = await ensureMember(env, userId, { email: profile?.email, name: profile?.name || profile?.username });
  }
  // Redirect target RELATIVE to the current URL (it must work behind the Whop proxy too): climb out of
  // /whop/api/<action...> by as many levels as the action path has, then into experiences/<id>.
  const up = seg[0] === "api" ? "../".repeat(Math.max(1, seg.length - 1)) : "../";
  const back = `${up}experiences/${encodeURIComponent(expId || "_")}${isDev(env) ? `?dev_user=${encodeURIComponent(userId)}` : ""}`;

  if (req.method === "POST" && seg[0] === "api") {
    const f = form;
    const tok = await verifyToken<{ u: string; k: string }>(env.APP_SECRET, f.get("csrf"));
    if (!tok || tok.k !== "whop-form" || tok.u !== userId) {
      return redirect(`${back}${back.includes("?") ? "&" : "?"}err=${encodeURIComponent("That form expired. Please try again.")}`, 303);
    }
    try {
      await handleAction(env, member, seg.slice(1), f);
      return redirect(`${back}${back.includes("?") ? "&" : "?"}ok=1`, 303);
    } catch (e) {
      const msg = e instanceof HttpError ? e.message : "Something went wrong";
      return redirect(`${back}${back.includes("?") ? "&" : "?"}err=${encodeURIComponent(msg)}`, 303);
    }
  }
  if (seg[0] === "api" && seg[1] === "export.csv") return exportCsv(env, member);
  // Per-user signed token in every form: a third-party page can't read it, so it can't forge our POSTs.
  const csrf = await signToken(env.APP_SECRET, { u: member.whop_user_id, k: "whop-form" }, 60 * 60 * 12);
  // Tenant workspace handover inside Whop: paid buyers (and anyone invited to a workspace) get a one-click way in.
  let top = "";
  try {
    if (qualifies(member)) await ensureWorkspace(env, member.id);
    const spaces = await workspacesFor(env, member.id);
    if (spaces.length) {
      const link = await handoverLink(env, member.id, 15 * 60); // fresh per view; one-time, 15 minutes
      top = `<div class="card" style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;border-color:#B9E2DC;background:var(--tint)">
<div><b>Your team workspace${spaces.length > 1 ? "s" : ""}: ${spaces.map((w) => escapeHtml(w.name)).join(", ")}</b><br><span class="small muted">Invite teammates, see your Leads and work outside Whop. Opens in a new tab, already signed in.</span></div>
<a class="btn" target="_blank" rel="noopener" href="${escapeHtml(link)}">Open workspace</a></div>`;
    }
  } catch (e) { await logError(env, "whop_app:workspace", e); }
  return dashboard(env, member, url.searchParams, {
    action: (a) => `../api/${a}`, src: "whop-app", top,
    hidden: `<input type="hidden" name="exp" value="${escapeHtml(expId)}"><input type="hidden" name="csrf" value="${escapeHtml(csrf)}">`,
  });
}

/** Where the shared dashboard lives: the Whop iframe (relative URLs through the proxy) or the /app portal. */
export interface DashboardCtx {
  action: (name: string) => string; // form/CSV URL for an action ("audit", "monitors/delete", "export.csv")
  hidden: string;                   // hidden inputs every form carries (CSRF token, experience id)
  src: string;                      // attribution tag for upgrade links
  account?: string;                 // extra card(s) rendered before Help (portal: sign-in settings)
  top?: string;                     // strip above the hero (portal: "signed in as … · sign out")
  nav?: string[][];                 // extra section links [id, label]
  role?: "owner" | "member";        // workspace role of the viewer (default owner): members don't see billing, API key, branding, referrals
  viewerName?: string | null;       // who is looking (a teammate isn't greeted with the owner's name)
  title?: string;                   // workspace name shown in the hero
  extra?: string;                   // workspace cards (Fix Sprint, Team) rendered after the reports
}

export async function readForm(req: Request): Promise<URLSearchParams> {
  if (req.method !== "POST") return new URLSearchParams();
  const ct = req.headers.get("content-type") || "";
  if (ct.includes("application/x-www-form-urlencoded")) return new URLSearchParams(await readBodyText(req, 32 * 1024));
  if (ct.includes("multipart/form-data")) {
    const text = await readBodyText(req, 32 * 1024);
    const p = new URLSearchParams();
    try { (await new Response(text, { headers: { "content-type": ct } }).formData()).forEach((v, k) => { if (typeof v === "string") p.set(k, v); }); } catch { /* empty form */ }
    return p;
  }
  return new URLSearchParams();
}

/** Allow POSTs only from our own origin or Whop's (the proxy). Browsers always send Origin on cross-site POSTs. */
function assertWhopOrigin(req: Request, env: Env) {
  const origin = req.headers.get("origin");
  if (!origin || origin === "null") return; // sandboxed frames send "null"; the CSRF token still protects these
  let host = "";
  try { host = new URL(origin).hostname.toLowerCase(); } catch { throw new HttpError(403, "Cross-site request refused"); }
  const self = new URL(req.url).hostname.toLowerCase();
  let site = "";
  try { site = new URL(env.SITE_URL).hostname.toLowerCase(); } catch { /* unset */ }
  const ok = host === self || host === site || host === "whop.com" || host.endsWith(".whop.com") || host.endsWith(".apps.whop.com");
  if (!ok) throw new HttpError(403, "Cross-site request refused");
}

/** Actions only a workspace owner may take (they change the account itself rather than its sites and reports). */
export const OWNER_ONLY_ACTIONS = new Set(["branding", "referral", "audience"]);

export async function handleAction(env: Env, m: Member, action: string[], f: URLSearchParams, role: "owner" | "member" = "owner") {
  if (role !== "owner" && OWNER_ONLY_ACTIONS.has(action.join("/"))) throw new HttpError(403, "Only the workspace owner can change that.");
  const ent = await entitlements(env, m);
  const module = (MODULES.includes(f.get("module") as Module) ? f.get("module") : "saas") as Module;
  switch (action.join("/")) {
    case "audit": {
      if (ent.auditsLeft <= 0) throw new HttpError(402, `You've used all ${ent.auditsPerPeriod} audits this ${ent.period}. Upgrade for more.`);
      await runAudit(env, { url: f.get("url") || "", module, source: "member", memberId: m.id, withLlm: true });
      await bumpUsage(env, `member:${m.id}:audit`, ent.period); // only successful audits count
      return;
    }
    case "monitors": {
      if (ent.monitorsUsed >= ent.monitorsAllowed) throw new HttpError(402, `Your plan includes ${ent.monitorsAllowed} monitored site(s). Upgrade or remove one.`);
      const u = normalizeUrl(f.get("url") || ""); // HttpError(400) with a readable message
      // The same site + audit type twice would burn an allowance slot and double every scan.
      if (await first(env, "SELECT 1 FROM monitors WHERE member_id = ? AND domain = ? AND module = ? AND active = 1", m.id, domainOf(u), module)) {
        throw new HttpError(409, `You're already monitoring ${domainOf(u)} with that audit type.`);
      }
      const mon = await first<{ id: number }>(env, "INSERT INTO monitors (member_id, url, domain, module) VALUES (?, ?, ?, ?) RETURNING id", m.id, u.toString(), domainOf(u), module);
      // first scan soon via the job queue
      await run(env, "INSERT INTO jobs (type, payload_json) VALUES ('monitor', ?)", JSON.stringify({ monitorId: mon?.id }));
      return;
    }
    case "monitors/delete": {
      const id = Number(f.get("id"));
      if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, "Unknown monitor");
      await run(env, "UPDATE monitors SET active = 0 WHERE id = ? AND member_id = ?", id, m.id);
      return;
    }
    case "branding": {
      if (!ent.whiteLabel) throw new HttpError(402, "White-label is on the Agency and Leads plans.");
      const color = f.get("color") || "";
      const logo = f.get("logoUrl") || "";
      const branding = {
        name: (f.get("name") || "").slice(0, 60),
        logoUrl: /^https:\/\//.test(logo) ? logo.slice(0, 300) : "",
        color: /^#[0-9a-f]{3,8}$/i.test(color) ? color : "",
        website: /^https:\/\//.test(f.get("website") || "") ? f.get("website")!.slice(0, 200) : "",
      };
      await run(env, "UPDATE members SET branding_json = ?, updated_at = datetime('now') WHERE id = ?", JSON.stringify(branding), m.id);
      return;
    }
    case "referral": {
      const r = await recordReferral(env, (f.get("code") || "").trim(), m.id);
      if (r === "unknown") throw new HttpError(400, "We couldn't find that referral code. Check it and try again.");
      if (r === "self") throw new HttpError(400, "That's your own code. Share it with others to earn bonus monitors.");
      if (r === "already") throw new HttpError(409, "You've already used a referral code.");
      if (r === "mutual") throw new HttpError(400, "Two people can't refer each other.");
      return;
    }
    case "audience":
      await run(env, "UPDATE members SET audience = ? WHERE id = ?", module, m.id);
      return;
    default:
      throw new HttpError(404, "Unknown action");
  }
}

export async function dashboard(env: Env, m: Member, qs: URLSearchParams, ctx: DashboardCtx) {
  const ent = await entitlements(env, m);
  const monitors = await all<any>(env, "SELECT * FROM monitors WHERE member_id = ? AND active = 1 ORDER BY id", m.id);
  const audits = await all<any>(env, "SELECT slug, domain, module, score, created_at FROM audits WHERE member_id = ? ORDER BY id DESC LIMIT 25", m.id);
  const ref = await ensureRefCode(env, m.id);
  const branding = safeJson<Record<string, string>>(m.branding_json, {}) || {};
  const moduleOpts = (sel?: string | null) => MODULES.map((x) => `<option value="${x}"${x === sel ? " selected" : ""}>${MODULE_LABEL[x]}</option>`).join("");
  const { hidden, action } = ctx;
  const owner = (ctx.role ?? "owner") === "owner";
  const msg = qs.get("err") ? `<div class="card" role="alert" style="border-color:#FECACA;background:#FEF2F2">${escapeHtml(qs.get("err"))}</div>` : qs.get("ok") ? `<div class="card" role="status" style="border-color:#B9E2DC;background:var(--tint)">${qs.get("ok") === "1" ? "Done." : escapeHtml(qs.get("ok")!.slice(0, 300))}</div>` : "";
  const planName = { anon: "Free", free: "Free", pro: "Pro", agency: "Agency", leads: "Leads", leads_pro: "Leads Pro" }[ent.plan];
  const h2 = (t: string, sub = "") => `<h2 style="margin:0 0 4px;font-size:20px">${t}</h2>${sub ? `<p class="small muted" style="margin:0 0 12px">${sub}</p>` : ""}`;
  const scorePill = (n: number | null) => n == null ? `<span class="small muted">pending</span>` : `<span class="band ${bandClass(n)}" style="font-size:12px;padding:3px 10px">${n} · ${escapeHtml(band(n).label)}</span>`;
  // Upgrades sell only what's on sale: a Leads member can move to Leads Pro; anyone else (free, legacy Pro) sees Leads.
  const upgrade = ent.plan === "leads" ? { href: `/go/leads_pro?src=${ctx.src}`, label: "Upgrade to Leads Pro" }
    : ent.plan === "free" || ent.plan === "anon" || ent.plan === "pro" ? { href: `/go/agencies?src=${ctx.src}`, label: "Agency? See Leads" } : null;

  const firstName = ((ctx.viewerName !== undefined ? ctx.viewerName : m.name) || "").trim().split(/\s+/)[0] || "";
  const pct = (used: number, total: number) => Math.min(100, Math.round((used / Math.max(1, total)) * 100));
  const meter = (label: string, used: number, total: number) => `<div class="tbm-meter"><div class="tbm-meter-top"><span>${label}</span><b>${used}<span class="muted">/${total}</span></b></div><div class="tbm-bar"><i style="width:${pct(used, total)}%;${pct(used, total) >= 90 ? "background:var(--leak)" : ""}"></i></div></div>`;
  const site = env.SITE_URL;
  const steps = [
    [audits.length > 0, "Run your first audit", "#audit"],
    [monitors.length > 0, "Monitor your own site", "#monitors"],
    [monitors.length > 1, "Add a competitor to compare against", "#monitors"],
  ] as const;
  const stepsLeft = steps.filter(([done]) => !done).length;
  const freebies = BRAND.catalog.filter((c) => c.group === "freebie");
  const sectionNav = [["audit", "Run audit"], ["monitors", "Sites"], ["reports", "Reports"], ...(ent.whiteLabel && owner ? [["branding", "White-label"]] : []), ...(ent.exports && owner ? [["api", "API"]] : []), ["tools", "Tools"], ...(ctx.nav ?? []), ["help", "Help"]];

  const body = `<style>
.tbm-hero{display:grid;grid-template-columns:1.3fr 1fr;gap:20px;align-items:center;background:linear-gradient(135deg,#0B1324,#123B3A);color:#fff;border:0}
.tbm-hero .muted{color:#9FB3C8}.tbm-plan{display:inline-block;font:12px/1 var(--display);letter-spacing:.06em;text-transform:uppercase;background:#14B8A6;color:#0B1324;padding:6px 10px;border-radius:99px}
.tbm-hero h1{font:28px/1.15 var(--display);margin:10px 0 6px;color:#fff}.tbm-hero .btn{margin:10px 8px 0 0}
.tbm-hero .btn.alt{background:transparent;color:#fff;border-color:#335}
.tbm-meter{margin:0 0 12px}.tbm-meter-top{display:flex;justify-content:space-between;font-size:14px;margin-bottom:6px}.tbm-meter-top .muted{font-weight:400}
.tbm-bar{height:8px;border-radius:99px;background:rgba(255,255,255,.14);overflow:hidden}.tbm-bar i{display:block;height:100%;background:#5EEAD4;border-radius:99px}
.tbm-nav{display:flex;gap:6px;flex-wrap:wrap;margin:4px 0 0}.tbm-nav a{font-size:13px;font-weight:700;text-decoration:none;padding:6px 12px;border-radius:99px;background:#fff;border:1px solid var(--line);color:var(--ink)}.tbm-nav a:hover{border-color:var(--brand);color:var(--brand)}
.tbm-steps{list-style:none;padding:0;margin:8px 0 0;display:grid;gap:8px}.tbm-steps li{display:flex;gap:10px;align-items:center}
.tbm-steps .dot{width:22px;height:22px;border-radius:50%;border:2px solid var(--line);display:inline-flex;align-items:center;justify-content:center;font-size:13px;flex:none}
.tbm-steps .done .dot{background:var(--brand);border-color:var(--brand);color:#fff}.tbm-steps .done a{color:var(--muted);text-decoration:line-through}
.tbm-tools{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px}.tbm-tool{display:block;border:1px solid var(--line);border-radius:12px;overflow:hidden;text-decoration:none;color:var(--ink);background:#fff}
.tbm-tool:hover{border-color:var(--brand)}.tbm-tool img{display:block;width:100%;aspect-ratio:16/10;object-fit:cover;background:#0B1324}.tbm-tool div{padding:10px 12px}.tbm-tool b{display:block;font-size:14px}.tbm-tool span{font-size:12px;color:var(--muted)}
.tbm-help{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px}.tbm-help a{display:block;padding:12px 14px;border:1px solid var(--line);border-radius:10px;text-decoration:none;color:var(--ink);font-weight:600}.tbm-help a span{display:block;font-weight:400;font-size:13px;color:var(--muted)}.tbm-help a:hover{border-color:var(--brand)}
@media (max-width:720px){.tbm-hero{grid-template-columns:1fr}}
</style>${ctx.top ?? ""}${msg}
<div class="card tbm-hero">
  <div><span class="tbm-plan">${planName} plan</span>${ctx.title ? ` <span class="small" style="color:#9FB3C8;margin-left:6px">${escapeHtml(ctx.title)}</span>` : ""}
  <h1>${firstName ? `Welcome back, ${escapeHtml(firstName)}` : "Your leak dashboard"}</h1>
  <p class="muted" style="margin:0">${ent.plan === "leads" || ent.plan === "leads_pro" ? "Weekly evidence leads, white-label reports and ready openers." : ent.plan === "agency" ? "White-label reports, 25 client sites and the API." : ent.plan === "pro" ? "Weekly monitoring, exports and the API." : "Instant audits plus a monthly re-check of one site."}</p>
  ${upgrade && !m.comped && owner ? `<a class="btn" target="_blank" rel="noopener" href="${site}${upgrade.href}">${upgrade.label}</a>` : ""}<a class="btn alt" target="_blank" rel="noopener" href="${site}/guides/member-dashboard">How this works</a></div>
  <div>${meter(`Audits this ${ent.period}`, ent.auditsUsed, ent.auditsPerPeriod)}${meter("Monitored sites", ent.monitorsUsed, ent.monitorsAllowed)}
  <p class="small muted" style="margin:0">${!owner ? "Billing and plan changes are handled by the workspace owner." : m.comped ? "Complimentary plan: nothing to pay, nothing to cancel." : `Billing, receipts and cancellation: <a style="color:#5EEAD4" target="_blank" rel="noopener" href="https://whop.com/@me/settings/memberships">your Whop memberships</a>`}</p></div>
</div>
<nav class="tbm-nav" aria-label="Dashboard sections">${sectionNav.map(([id, l]) => `<a href="#${id}">${l}</a>`).join("")}</nav>

${stepsLeft ? `<div class="card">${h2("Get set up", `${steps.length - stepsLeft} of ${steps.length} done. Takes about two minutes.`)}<ol class="tbm-steps">${steps.map(([done, t, href]) => `<li class="${done ? "done" : ""}"><span class="dot">${done ? "✓" : ""}</span><a href="${href}">${t}</a></li>`).join("")}</ol></div>` : ""}

<div class="card" id="audit">${h2("Run an audit", "About 20 seconds. Every finding comes with its evidence and a one-line fix.")}
<form method="post" action="${action("audit")}" class="row-gap" data-once>${hidden}
  <input name="url" placeholder="example.com" required aria-label="Website" style="flex:2;min-width:200px"><select name="module" aria-label="Audit type" style="flex:1;min-width:180px">${moduleOpts(m.audience)}</select>
  <button class="btn" type="submit">Check it</button></form></div>

<div class="card" id="monitors">${h2("Monitored sites", `${ent.plan !== "free" && ent.plan !== "anon" ? "Re-checked weekly." : "Re-checked monthly (weekly on paid plans)."} You only get an email when something changes.`)}
${monitors.length ? monitors.map((x) => `<div class="f" style="display:flex;justify-content:space-between;gap:12px;align-items:center;flex-wrap:wrap">
  <div><strong>${escapeHtml(x.domain)}</strong> <span class="muted small">${MODULE_LABEL[x.module as Module]}</span><br>
  ${scorePill(x.last_score)} <span class="small muted">last check ${escapeHtml(x.last_run?.slice(0, 10) ?? "pending")}</span>
  ${x.last_slug ? ` · <a class="small" target="_blank" rel="noopener" href="${site}/r/${x.last_slug}">report</a>` : ""}</div>
  <form method="post" action="${action("monitors/delete")}" data-confirm="Stop monitoring ${escapeHtml(x.domain)}?">${hidden}<input type="hidden" name="id" value="${x.id}"><button class="btn alt sm" type="submit">Remove</button></form></div>`).join("") : `<p class="muted">No sites yet. Add your own first, then a competitor or two.</p>`}
<form method="post" action="${action("monitors")}" class="row-gap" style="margin-top:12px">${hidden}
  <input name="url" placeholder="yoursite.com" required aria-label="Website to monitor" style="flex:2;min-width:200px"><select name="module" aria-label="Audit type" style="flex:1;min-width:180px">${moduleOpts(m.audience)}</select><button class="btn" type="submit">Add site</button></form></div>

<div class="card" id="reports">${h2("Recent reports")}
${audits.length ? `<div style="overflow:auto"><table><tr><th align="left">Site</th><th align="left">Score</th><th align="left">Audit</th><th align="left">Date</th></tr>${audits.map((a) => `<tr><td><a target="_blank" rel="noopener" href="${site}/r/${a.slug}">${escapeHtml(a.domain)}</a></td><td>${scorePill(a.score)}</td><td class="small">${MODULE_LABEL[a.module as Module]}</td><td class="small">${escapeHtml(a.created_at.slice(0, 10))}</td></tr>`).join("")}</table></div>` : `<p class="muted">None yet. Run your first audit above.</p>`}
${ent.exports ? `<p style="margin:14px 0 0"><a class="btn alt sm" href="${action("export.csv")}">Export CSV</a></p>` : ""}</div>

${ctx.extra ?? ""}

${ent.whiteLabel && owner ? `<div class="card" id="branding">${h2("White-label branding", "Reports you run here show your brand instead of ours, with no mention of TightBucket. Send clients the link or print to PDF.")}
<form method="post" action="${action("branding")}" class="grid two" style="gap:10px">${hidden}
<input name="name" placeholder="Agency name" value="${escapeHtml(branding.name || "")}" required aria-label="Agency name">
<input name="logoUrl" placeholder="https://youragency.com/logo.png" value="${escapeHtml(branding.logoUrl || "")}" aria-label="Logo URL (https)">
<input name="color" placeholder="#0F766E" value="${escapeHtml(branding.color || "")}" aria-label="Brand colour (hex)">
<input name="website" placeholder="https://youragency.com" value="${escapeHtml(branding.website || "")}" aria-label="Website">
<div><button class="btn" type="submit">Save branding</button></div></form></div>` : ""}

${ent.exports && owner ? `<div class="card" id="api">${h2("API key", "For the WordPress plugin, the Chrome extension, or your own scripts.")}<pre>${escapeHtml(await apiKeyFor(env, m.id))}</pre><p class="small muted" style="margin:8px 0 0"><code>POST ${site}/api/v1/audits</code> with header <code>x-api-key</code>. Keep it secret.</p></div>` : ""}

<div class="card" id="tools">${h2("Free tools and downloads", ent.exports && owner ? "Paste your API key into the extension or plugin and their audits count against your plan." : "Use them anywhere. They work without an account.")}
<div class="tbm-tools">${freebies.map((c) => `<a class="tbm-tool" target="_blank" rel="noopener" href="${site}/downloads#${c.key}"><img loading="lazy" alt="" src="${site}/covers/${c.key}-card.jpg"><div><b>${escapeHtml(c.name)}</b><span>${escapeHtml(c.kicker)}</span></div></a>`).join("")}</div></div>

${!owner ? "" : `<div class="card">${h2("Share and earn", "Each person who joins through your link and starts a paid plan gives you +1 monitored site, up to 10.")}
<pre>${site}/?ref=${ref}</pre>
<p class="small">Prefer cash? Our Whop affiliate program pays 30% recurring: <a target="_blank" rel="noopener" href="${site}/partners">details</a>.</p>
<form method="post" action="${action("referral")}" class="row-gap">${hidden}<input name="code" placeholder="Got a referral code?" aria-label="Referral code" style="flex:1;min-width:180px"><button class="btn alt" type="submit">Apply</button></form></div>`}

${ctx.account ?? ""}
<div class="card" id="help">${h2("Help")}
<div class="tbm-help">
<a target="_blank" rel="noopener" href="${site}/guides/member-dashboard">Dashboard guide<span>Audits, monitors and reports, with screenshots</span></a>
${ent.whiteLabel ? `<a target="_blank" rel="noopener" href="${site}/guides/white-label">White-label guide<span>Your brand on client reports</span></a>` : ""}
<a target="_blank" rel="noopener" href="${site}/guides">All guides and PDF manuals<span>Extension, plugin, Shopify app, free tools</span></a>
<a href="mailto:${escapeHtml(contactEmail(env))}?subject=Help%20with%20TightBucket">Email support<span>${escapeHtml(contactEmail(env))}</span></a>
</div></div>`;
  return html(layout(env, { title: `Your dashboard · ${BRAND.name}`, body, noindex: true, scripts: ["report.js"], navCta: false }));
}

export async function exportCsv(env: Env, m: Member) {
  const ent = await entitlements(env, m);
  if (!ent.exports) throw new HttpError(402, "CSV export is on paid plans.");
  const audits = await all<any>(env,
    "SELECT domain, module, score, created_at, slug, findings_z FROM audits WHERE member_id = ? ORDER BY id DESC LIMIT 150", m.id);
  const rows: any[] = [];
  for (const a of audits) for (const f of await unpackFindings(a.findings_z)) rows.push({ ...a, title: f.title, pass: f.pass, severity: f.severity, metric: f.metric });
  // Quote every cell; neutralise spreadsheet formulas (CSV injection) by prefixing a quote.
  const esc = (v: unknown) => { let t = String(v ?? ""); if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`; return `"${t.replace(/"/g, '""')}"`; };
  const csv = ["domain,module,score,date,report_url,check,pass,severity,metric",
    ...rows.map((r) => [r.domain, r.module, r.score, r.created_at, `${env.SITE_URL}/r/${r.slug}`, r.title, r.pass ? "yes" : "no", r.severity, r.metric].map(esc).join(","))].join("\n");
  return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": "attachment; filename=tightbucket-reports.csv", "cache-control": "private, no-store" } });
}
