/**
 * Leads Pro embeddable audit widget. The agency pastes two lines on its own site:
 *
 *   <div data-tightbucket-widget="KEY"></div>
 *   <script async src="https://<site>/w.js"></script>
 *
 * w.js puts an iframe of /embed/KEY in the div. The iframe is a small form (website, and an email address if the agency
 * asks for one); the visitor sees the score and the top leaks there, can open the full report under the agency's brand,
 * and gets the agency's own button. The agency gets the lead in the app (and by email). Rules:
 *  - Only the agency's listed sites can frame it: per-widget CSP frame-ancestors, enforced by the browser.
 *  - White label: no TightBucket name or link in the widget, and we never email the visitor.
 *  - The audited site never becomes a TightBucket prospect (persistAudit skips signals/contacts for source "widget").
 *  - Caps: WIDGET_MONTHLY audits per workspace, WIDGET_IP_DAILY per visitor IP, and the global quota governor.
 */
import type { Env, Module } from "../env";
import { MODULES } from "../env";
import { all, first, run } from "../lib/db";
import { escapeHtml, normalizeUrl, safeJson } from "../lib/util";
import { randomId } from "../lib/crypto";
import { HttpError, clientIp, html } from "../lib/http";
import { bumpUsage, getUsage } from "../lib/usage";
import { canInteractive } from "../lib/quota";
import { runAudit } from "../audit/runner";
import { topLeaks } from "../audit/registry";
import { MODULE_LABEL } from "../render/report";
import { band } from "../brand";
import { isBotOptedOut } from "../lib/privacy";
import { leadsQuota } from "./plan";
import { sendTransactional } from "../mail/sequences";
import { PHRASES } from "../leakPhrase";
import type { Member } from "../whop/entitlements";

export const WIDGET_MONTHLY = 300;      // widget audits per workspace per calendar month (UTC)
export const WIDGET_IP_DAILY = 5;       // per visitor IP per widget per day
export const MAX_DOMAINS = 5;
const COLOR_RE = /^#[0-9a-f]{6}$/i;
const EMAIL_RE = /^[^@\s<>"]+@[^@\s<>"]+\.[a-z]{2,}$/i;
const HOST_RE = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export interface WidgetRow {
  workspace_id: number; wkey: string; domains: string; module: string; gate: string;
  heading: string | null; cta_label: string | null; cta_url: string | null; color: string | null; notify: number;
}
type Owner = Pick<Member, "id" | "plan" | "status" | "email" | "name" | "branding_json">;
interface Loaded { w: WidgetRow; owner: Owner; wsSlug: string }

/** Leads Pro (and the retired Agency plan, which had the same allowance) include the widget. */
export const widgetAllowed = (owner: Pick<Member, "plan" | "status"> | null) => (leadsQuota(owner)?.claims ?? 0) > 0;

/** "https://www.Agency.com/contact, agency.co.uk" → ["agency.com", "www.agency.com", "agency.co.uk", "www.agency.co.uk"]. */
export function parseDomains(input: string): string[] {
  const out: string[] = [];
  for (const raw of input.split(/[\s,;]+/)) {
    let h = raw.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/?#:].*$/, "").replace(/\.$/, "");
    if (!h) continue;
    if (!HOST_RE.test(h) || /\.(workers\.dev|pages\.dev|example|test|localhost|invalid)$/.test(h)) throw new HttpError(400, `"${raw.slice(0, 60)}" isn't a website address`);
    h = h.replace(/^www\./, "");
    if (!out.includes(h)) out.push(h);
  }
  if (out.length > MAX_DOMAINS) throw new HttpError(400, `Up to ${MAX_DOMAINS} sites`);
  return out.flatMap((h) => [h, `www.${h}`]);
}
/** What frame-ancestors gets: each allowed host over https. */
export const ancestors = (domains: string) => domains.split(",").filter(Boolean).map((h) => `https://${h}`).join(" ");

export async function getWidget(env: Env, wsId: number): Promise<WidgetRow | null> {
  return first<WidgetRow>(env, "SELECT * FROM widgets WHERE workspace_id = ?", wsId);
}
export async function ensureWidget(env: Env, wsId: number): Promise<WidgetRow> {
  await run(env, "INSERT OR IGNORE INTO widgets (workspace_id, wkey) VALUES (?, ?)", wsId, randomId(16));
  return (await getWidget(env, wsId))!;
}

export async function saveWidget(env: Env, wsId: number, f: URLSearchParams): Promise<void> {
  await ensureWidget(env, wsId);
  const domains = parseDomains(f.get("domains") || "").join(",");
  const module = (MODULES as string[]).includes(f.get("module") || "") ? f.get("module")! : "ecom";
  const gate = f.get("gate") === "none" ? "none" : "email";
  const text = (k: string, n: number) => (f.get(k) || "").replace(/\s+/g, " ").trim().slice(0, n) || null;
  const ctaUrl = text("cta_url", 300);
  if (ctaUrl && !/^https:\/\/[^\s"<>]+$/i.test(ctaUrl)) throw new HttpError(400, "The button link must start with https://");
  const color = text("color", 7);
  if (color && !COLOR_RE.test(color)) throw new HttpError(400, "Colour must look like #0f766e");
  await run(env, `UPDATE widgets SET domains = ?, module = ?, gate = ?, heading = ?, cta_label = ?, cta_url = ?, color = ?, notify = ?,
    updated_at = datetime('now') WHERE workspace_id = ?`,
    domains, module, gate, text("heading", 120), text("cta_label", 40), ctaUrl, color, f.get("notify") ? 1 : 0, wsId);
}
export async function rotateKey(env: Env, wsId: number): Promise<void> {
  await run(env, "UPDATE widgets SET wkey = ?, updated_at = datetime('now') WHERE workspace_id = ?", randomId(16), wsId);
}

export const snippet = (env: Env, key: string) =>
  `<div data-tightbucket-widget="${key}"></div>\n<script async src="${env.SITE_URL}/w.js"></script>`;

export async function monthCount(env: Env, wsId: number): Promise<number> {
  return getUsage(env, `ws:${wsId}:widget`, "month");
}
export async function listWidgetLeads(env: Env, wsId: number, limit = 200) {
  return all<{ id: number; site: string; email: string | null; name: string | null; score: number | null; report_slug: string | null; page: string | null; created_at: string }>(env,
    "SELECT id, site, email, name, score, report_slug, page, created_at FROM widget_leads WHERE workspace_id = ? ORDER BY id DESC LIMIT ?", wsId, limit);
}
export function widgetLeadsCsv(env: Env, rows: Awaited<ReturnType<typeof listWidgetLeads>>): string {
  const q = (s: unknown) => `"${String(s ?? "").replace(/"/g, '""').replace(/^[=+\-@]/, "'$&")}"`;
  return ["date,site,email,name,score,report,page", ...rows.map((r) =>
    [r.created_at, r.site, r.email, r.name, r.score, r.report_slug ? `${env.SITE_URL}/r/${r.report_slug}` : "", r.page].map(q).join(","))].join("\n") + "\n";
}

// ---------- the public iframe ----------

async function load(env: Env, key: string): Promise<Loaded | null> {
  if (!/^[A-Za-z0-9_-]{8,40}$/.test(key)) return null;
  const r = await first<WidgetRow & { ws_slug: string; owner_id: number; plan: Member["plan"]; status: string; email: string | null; name: string | null; branding_json: string | null }>(env,
    `SELECT w.*, ws.slug AS ws_slug, m.id AS owner_id, m.plan, m.status, m.email, m.name, m.branding_json
     FROM widgets w JOIN workspaces ws ON ws.id = w.workspace_id JOIN members m ON m.id = ws.owner_member_id WHERE w.wkey = ?`, key);
  if (!r) return null;
  return { w: r, wsSlug: r.ws_slug, owner: { id: r.owner_id, plan: r.plan, status: r.status, email: r.email, name: r.name, branding_json: r.branding_json } as Owner };
}

const agencyName = (o: Owner) => safeJson<{ name?: string }>(o.branding_json, {})?.name?.trim() || "us";

const EMBED_CSS = `*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#0b1324;background:transparent}
.tbw{border:1px solid #e2e8f0;border-radius:14px;background:#fff;padding:20px}
h2{font-size:19px;margin:0 0 6px}p{margin:0 0 10px}.muted{color:#5b6778}.small{font-size:13px}
label{display:block;font-size:13px;font-weight:600;margin:10px 0 4px}input[type=url],input[type=email],input[type=text]{width:100%;padding:10px 12px;border:1px solid #cbd5e1;border-radius:9px;font:inherit}
.chk{display:flex;gap:8px;align-items:flex-start;font-weight:400;font-size:13px;color:#334155}.chk input{margin-top:3px}
.btn{display:inline-block;border:0;border-radius:9px;padding:11px 18px;font-family:inherit;font-weight:600;font-size:15px;line-height:1.2;color:#fff;background:var(--c);cursor:pointer;text-decoration:none;margin-top:12px}
.btn.alt{background:#fff;color:var(--c);border:1px solid var(--c)}.hp{position:absolute;left:-5000px}
.score{display:flex;gap:16px;align-items:center;margin:4px 0 12px}.num{font-size:44px;font-weight:800;line-height:1}
.leak{border-top:1px solid #eef2f7;padding:9px 0}.leak b{display:block}.err{background:#fef2f2;color:#991b1b;border-radius:9px;padding:9px 12px;margin-bottom:10px}`;

function frame(o: { title: string; color: string; body: string }): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${escapeHtml(o.title)}</title><style>:root{--c:${o.color}}${EMBED_CSS}</style></head><body><div class="tbw" id="tbw">${o.body}</div>
<script defer src="/assets/embed.js"></script></body></html>`;
}

/** The response for /embed/*: framed only by the agency's sites, plus our own origin for the preview in the app
 *  (secure() turns the internal x-frame-ancestors header into the CSP and drops it). */
function embedResponse(body: string, l: Loaded | null, status = 200): Response {
  const anc = l?.w.domains ? ancestors(l.w.domains) : "";
  return html(body, status, { "x-frame-ancestors": `'self'${anc ? ` ${anc}` : ""}` });
}

function formBody(l: Loaded, o: { err?: string; url?: string; email?: string; name?: string } = {}): string {
  const w = l.w, who = agencyName(l.owner);
  const heading = w.heading || "How much is your website leaking?";
  const emailGate = w.gate === "email";
  return `<h2>${escapeHtml(heading)}</h2><p class="muted small">A free check of your homepage, a product page and your email setup. It takes about 20 seconds.</p>
${o.err ? `<div class="err" role="alert">${escapeHtml(o.err)}</div>` : ""}
<form method="post" data-once><input class="hp" name="hp" tabindex="-1" autocomplete="off" aria-hidden="true">
<label for="u">Your website</label><input id="u" type="url" name="url" required placeholder="https://yourstore.com" value="${escapeHtml(o.url || "")}" maxlength="300">
${emailGate ? `<label for="e">Your email</label><input id="e" type="email" name="email" required maxlength="254" value="${escapeHtml(o.email || "")}" autocomplete="email">
<label for="n">Your name <span class="muted">(optional)</span></label><input id="n" type="text" name="name" maxlength="80" value="${escapeHtml(o.name || "")}" autocomplete="name">
<label class="chk"><input type="checkbox" name="consent" value="1" required> <span>${escapeHtml(who === "us" ? "You may contact me about this report." : `${who} may contact me about this report.`)}</span></label>` : ""}
<button class="btn" type="submit">Check my website</button></form>`;
}

function resultBody(env: Env, l: Loaded, a: { slug: string; score: number; domain: string; module: Module; findings: any[] }): string {
  const w = l.w, b = band(a.score);
  const leaks = topLeaks(a.findings, 3).map((f) => {
    const p = PHRASES[f.checkId];
    const what = p ? p.leak(f) : f.title;
    return `<div class="leak"><b>${escapeHtml(what.charAt(0).toUpperCase() + what.slice(1))}</b><span class="small muted">${escapeHtml(f.fix || "")}</span></div>`;
  }).join("");
  const cta = w.cta_url ? `<a class="btn" href="${escapeHtml(w.cta_url)}" target="_blank" rel="noopener">${escapeHtml(w.cta_label || "Get help fixing these")}</a> ` : "";
  return `<h2>${escapeHtml(a.domain)}</h2><div class="score"><span class="num" style="color:${b.color}">${a.score}</span><span><b>${escapeHtml(b.label)}</b><br><span class="small muted">${escapeHtml(MODULE_LABEL[a.module])}, out of 100</span></span></div>
${leaks ? `<p class="small muted" style="margin:0">The biggest leaks we found:</p>${leaks}` : `<p>No leaks found in this check. Nice work.</p>`}
<div>${cta}<a class="btn${cta ? " alt" : ""}" href="${env.SITE_URL}/r/${escapeHtml(a.slug)}" target="_blank" rel="noopener">Open the full report</a></div>
<p class="small" style="margin-top:12px"><a href="">Check another website</a></p>`;
}

function unavailable(l: Loaded | null, msg: string, status: number): Response {
  return embedResponse(frame({ title: "Website check", color: l?.w.color || "#0f766e", body: `<p class="muted">${escapeHtml(msg)}</p>` }), l, status);
}

/** GET /embed/:key */
export async function embedGet(_req: Request, env: Env, key: string): Promise<Response> {
  const l = await load(env, key);
  if (!l) return unavailable(null, "This website check isn't available.", 404);
  if (!widgetAllowed(l.owner)) return unavailable(l, "This website check is switched off at the moment.", 403);
  return embedResponse(frame({ title: l.w.heading || "Website check", color: l.w.color || "#0f766e", body: formBody(l) }), l);
}

/** POST /embed/:key: validate, cap, audit (white-labelled to the owner), record the lead, show the result. */
export async function embedPost(req: Request, env: Env, key: string, form: URLSearchParams): Promise<Response> {
  const l = await load(env, key);
  if (!l) return unavailable(null, "This website check isn't available.", 404);
  if (!widgetAllowed(l.owner)) return unavailable(l, "This website check is switched off at the moment.", 403);
  const w = l.w;
  const v = { url: (form.get("url") || "").trim().slice(0, 300), email: (form.get("email") || "").trim().toLowerCase().slice(0, 254), name: (form.get("name") || "").replace(/\s+/g, " ").trim().slice(0, 80) };
  const again = (err: string, status = 400) => embedResponse(frame({ title: "Website check", color: w.color || "#0f766e", body: formBody(l, { err, ...v }) }), l, status);
  if (form.get("hp")) return again("Something went wrong. Please try again.");
  // The form is only ever posted from our own iframe page.
  const origin = req.headers.get("origin");
  if (origin && origin !== new URL(env.SITE_URL).origin && origin !== new URL(req.url).origin) return again("Please use the form on the website.", 403);
  let target: URL;
  try { target = normalizeUrl(v.url); } catch (e) { return again(e instanceof HttpError ? e.message : "Enter your website address, like https://yourstore.com"); }
  if (w.gate === "email") {
    if (!EMAIL_RE.test(v.email)) return again("Please enter a valid email address.");
    if (!form.get("consent")) return again("Please tick the box so we can send you the details.");
  }
  if (await isBotOptedOut(env, target.hostname.replace(/^www\./, ""))) return again("This site's owner has opted out of automated checks.");
  const ipKey = `ip:${clientIp(req)}:wg${w.workspace_id}`;
  if ((await getUsage(env, ipKey, "day")) >= WIDGET_IP_DAILY) return again(`You've run ${WIDGET_IP_DAILY} checks today. Please come back tomorrow.`, 429);
  const mKey = `ws:${w.workspace_id}:widget`;
  if ((await getUsage(env, mKey, "month")) >= WIDGET_MONTHLY || !(await canInteractive(env, { d1w: 20, d1r: 200 })))
    return again("Checks are busy right now. Please try again a little later.", 503);
  await bumpUsage(env, ipKey, "day");
  let a;
  try {
    a = await runAudit(env, { url: target.toString(), module: (MODULES as string[]).includes(w.module) ? (w.module as Module) : "ecom", source: "widget", memberId: l.owner.id, reuseHours: 24, withLlm: false });
  } catch (e) {
    return again(e instanceof HttpError ? e.message : "We couldn't read that website. Check the address and try again.", e instanceof HttpError ? e.status : 502);
  }
  await bumpUsage(env, mKey, "month");
  const ref = req.headers.get("referer");   // the iframe's own URL; the embedding page comes from w.js as ?p=
  const page = (() => { try { const p = new URL(ref || "").searchParams.get("p"); return p && /^https:\/\//.test(p) ? p.slice(0, 200) : null; } catch { return null; } })();
  await run(env, "INSERT INTO widget_leads (workspace_id, site, email, name, score, report_slug, page) VALUES (?, ?, ?, ?, ?, ?, ?)",
    w.workspace_id, a.domain, v.email || null, v.name || null, a.score, a.slug, page);
  if (w.notify && v.email && l.owner.email) {
    const top = topLeaks(a.findings, 1)[0];
    await sendTransactional(env, "widget_lead", l.owner.email, {
      name: (l.owner.name || "").trim().split(/\s+/)[0] || "there", site: a.domain, email: v.email, visitor: v.name ? `${v.name}\n` : "",
      visitorName: v.name || "They", score: a.score, top: top ? (PHRASES[top.checkId]?.leak(top) ?? top.title) : "nothing urgent",
      reportUrl: `${env.SITE_URL}/r/${a.slug}`, widgetUrl: `${env.SITE_URL}/app/w/${l.wsSlug}/leads/widget`,
    }, { memberId: l.owner.id });
  }
  return embedResponse(frame({ title: `${a.domain}: ${a.score}/100`, color: w.color || "#0f766e", body: resultBody(env, l, a) }), l);
}

// ---------- the agency's page in the app ----------

export function widgetPage(env: Env, v: {
  base: string; hidden: string; isOwner: boolean; allowed: boolean; w: WidgetRow | null; used: number;
  leads: Awaited<ReturnType<typeof listWidgetLeads>>; brandName: string | null;
}): string {
  const e = escapeHtml;
  if (!v.allowed) return `<div class="card"><h1 style="margin:0 0 4px">Audit widget</h1><p class="muted">The embeddable audit widget is part of Leads Pro. It puts this audit on your own website: visitors check their store there, see the result under your brand, and you get the lead.</p><p><a class="btn alt" href="${v.base}leads">Back to Leads</a></p></div>`;
  const w = v.w;
  const live = !!w?.domains;
  const sites = w?.domains ? w.domains.split(",").filter((h) => !h.startsWith("www.")).join(", ") : "";
  const mod = (m: string) => `<option value="${m}"${(w?.module || "ecom") === m ? " selected" : ""}>${e(MODULE_LABEL[m as Module])}</option>`;
  const form = v.isOwner ? `<form method="post" action="${v.base}api/leads/widget" class="tbl-form">${v.hidden}
<label><b>Your websites</b> <span class="small muted">where the widget may appear, up to ${MAX_DOMAINS} (www. is added for you). It won't show anywhere else.</span><input name="domains" value="${e(sites)}" placeholder="youragency.com" maxlength="400"></label>
<label><b>Audit</b> <select name="module">${MODULES.map(mod).join("")}</select></label>
<label><b>Ask for an email address before the result?</b> <select name="gate"><option value="email"${w?.gate !== "none" ? " selected" : ""}>Yes: email (and consent to hear from you) before the result</option><option value="none"${w?.gate === "none" ? " selected" : ""}>No: show the result straight away (you still see which sites were checked)</option></select></label>
<label><b>Heading</b> <input name="heading" value="${e(w?.heading || "")}" placeholder="How much is your website leaking?" maxlength="120"></label>
<label><b>Your button under the result</b> <span class="small muted">e.g. "Book a free call" and your booking page</span><span style="display:flex;gap:8px"><input name="cta_label" value="${e(w?.cta_label || "")}" placeholder="Get help fixing these" maxlength="40"><input name="cta_url" value="${e(w?.cta_url || "")}" placeholder="https://youragency.com/book" maxlength="300"></span></label>
<label><b>Button colour</b> <input name="color" value="${e(w?.color || "")}" placeholder="#0f766e" maxlength="7" style="max-width:140px"></label>
<label class="small"><input type="checkbox" name="notify" value="1"${w?.notify !== 0 ? " checked" : ""}> Email me each lead that leaves an address</label>
<div><button class="btn sm" type="submit">Save</button></div></form>` : `<p class="small muted">The workspace owner sets up the widget.</p>`;
  const code = w ? `<h3 style="margin:16px 0 6px;font-size:16px">Paste this where the widget should appear</h3><pre class="tbl-ev" style="white-space:pre-wrap;user-select:all">${e(snippet(env, w.wkey))}</pre>
<p class="small muted">${live ? `Live on ${e(sites)}.` : "Add your website above to switch it on. Until then it shows nothing."} Reports open under ${v.brandName ? `your brand, <b>${e(v.brandName)}</b>` : `the TightBucket brand until you add yours in <a href="${v.base}#branding">White-label</a>`}. Visitors are never emailed by us, and the stores they check are never contacted by TightBucket.</p>
${v.isOwner ? `<form method="post" action="${v.base}api/leads/widget/rotate" style="display:inline" data-confirm="Old copies of the snippet will stop working. Continue?">${v.hidden}<button class="btn alt sm" type="submit">New key</button></form>` : ""}` : "";
  const rows = v.leads.length ? `<table style="width:100%;border-collapse:collapse"><tr><th align="left">When</th><th align="left">Site</th><th align="left">Contact</th><th align="right">Score</th><th></th></tr>${v.leads.map((r) =>
    `<tr><td class="small muted">${e(r.created_at.slice(0, 16))}</td><td>${e(r.site)}</td><td>${r.email ? `<a href="mailto:${e(r.email)}">${e(r.email)}</a>${r.name ? `<br><span class="small muted">${e(r.name)}</span>` : ""}` : `<span class="small muted">no email asked</span>`}</td><td align="right">${r.score ?? ""}</td><td>${r.report_slug ? `<a class="small" href="/r/${e(r.report_slug)}" target="_blank" rel="noopener">Report</a>` : ""}</td></tr>`).join("")}</table>`
    : `<p class="muted">No visitors have used it yet.</p>`;
  return `<div class="card"><h1 style="margin:0 0 4px">Audit widget</h1><p class="muted" style="margin:0">This audit on your own website. Visitors check their site there, see the score and the biggest leaks under your brand with your button, and you get the lead here.</p>
<div class="tbl-meters"><div class="tbl-meter"><span class="small muted">Checks this month</span><b>${v.used} / ${WIDGET_MONTHLY}</b></div><div class="tbl-meter"><span class="small muted">Status</span><b>${live ? "Live" : "Not live yet"}</b></div></div></div>
<div class="card" id="widget-settings"><h2 style="margin:0 0 8px;font-size:20px">Set up</h2>${form}${code}</div>
${w ? `<div class="card"><h2 style="margin:0 0 4px;font-size:20px">Preview</h2><p class="small muted" style="margin:0 0 10px">How visitors see it. A check you run here is a real check: it counts toward this month and shows up in your leads.</p><iframe src="/embed/${e(w.wkey)}" title="Widget preview" style="width:100%;max-width:560px;height:520px;border:0" loading="lazy"></iframe></div>` : ""}
<div class="card"><div class="tbl-head"><h2 style="margin:0;font-size:20px">Leads from your widget</h2>${v.leads.length ? `<a class="btn alt sm" href="${v.base}leads/widget.csv">CSV</a>` : ""}</div>${rows}</div>`;
}
