// Build step 5: "Get this fixed". A store owner asks for help from their free report. After they confirm by email (so
// nobody can sign up someone else's address), the request goes to ONE Leads Pro subscriber that covers their country,
// with their consent. TightBucket does no fix labour and takes no fee from the store owner.
// The card only shows where a paying Leads Pro subscriber covers the store's country, so no owner is promised help
// that can't come. Comped (demo/owner) accounts never receive requests.
import type { Env } from "../env";
import { all, changes, first, getSetting, run, setSetting } from "../lib/db";
import { BRAND } from "../brand";
import { HttpError, html, redirect } from "../lib/http";
import { escapeHtml, safeJson } from "../lib/util";
import { randomId, sha256Hex } from "../lib/crypto";
import { contactEmail } from "../lib/identity";
import { notifyOwner } from "../lib/notify";
import { layout } from "../render/layout";
import { loadAudit } from "../audit/runner";
import { isOptedOut } from "../mail/outbox";
import { sendTransactional } from "../mail/sequences";
import { body, ipLimit } from "../api/public";
import { COUNTRIES, countryName, leadsQuota } from "./plan";
import type { Member } from "../whop/entitlements";

/** At most this many requests per subscriber in 30 days, so one agency can't hoard them and each one gets attention. */
export const WARM_MONTHLY_CAP = 20;
export const CONFIRM_DAYS = 7;
/** A confirmed request no subscriber could take is closed after this, and the owner is told honestly. */
export const WAIT_DAYS = 14;
/** Other subscribers aren't sent a store in their packs while its owner is talking to the agency it was routed to. */
export const ROUTED_HOLD_DAYS = 30;

const e = escapeHtml;
const KNOWN = new Set(COUNTRIES.map(([c]) => c));

interface Candidate { wsId: number; countries: string[]; recent: number; last: string | null; agency: string; website: string | null; email: string | null; ownerName: string | null }

/** Paying Leads Pro subscribers (claims-tier plan, active, not comped) who accepted the honest-use terms. */
async function candidates(env: Env): Promise<Candidate[]> {
  const rows = await all<any>(env, `SELECT w.id AS ws, p.countries, p.sender, m.plan, m.status, m.comped, m.name, m.email, m.branding_json,
      (SELECT COUNT(*) FROM warm_requests r WHERE r.workspace_id = w.id AND r.routed_at > datetime('now','-30 days')) AS recent,
      (SELECT MAX(routed_at) FROM warm_requests r WHERE r.workspace_id = w.id) AS last
    FROM lead_prefs p JOIN workspaces w ON w.id = p.workspace_id JOIN members m ON m.id = w.owner_member_id
    WHERE p.terms_at IS NOT NULL AND COALESCE(m.comped, 0) = 0 AND m.email IS NOT NULL LIMIT 200`);
  return rows.filter((r) => (leadsQuota(r as Pick<Member, "plan" | "status">)?.claims ?? 0) > 0).map((r) => {
    const b = safeJson<{ name?: string; website?: string } | null>(r.branding_json, null);
    const website = b?.website && /^https?:\/\//i.test(b.website) ? b.website : null;
    return { wsId: r.ws, countries: String(r.countries || "").split(",").filter(Boolean), recent: Number(r.recent) || 0, last: r.last,
      agency: (b?.name || r.sender || r.name || "an independent agency").slice(0, 80), website, email: r.email, ownerName: r.name };
  });
}

/** Countries a request can go to today (cached daily in settings, refreshed when the cache is empty or on routing). */
export async function coveredCountries(env: Env, refresh = false): Promise<string[]> {
  const cached = refresh ? null : await getSetting(env, "warm_countries");
  if (cached !== null && !refresh) return cached.split(",").filter(Boolean);
  const set = new Set<string>();
  for (const c of await candidates(env)) if (c.recent < WARM_MONTHLY_CAP) c.countries.forEach((x) => set.add(x));
  const list = [...set].sort();
  await setSetting(env, "warm_countries", list.join(","));
  return list;
}

/** The report-page card (ecom reports, our brand only). Empty when nobody covers the store's country. */
export function fixCard(a: { slug: string; domain: string }, covered: string[], storeCountry: string | null, state: string | null): string {
  if (state === "sent") return `<div class="card noprint" id="fix" style="border-color:#B9E2DC;background:var(--tint)"><b>Check your inbox.</b> We've sent a link to confirm your request. Nothing is shared with anyone until you confirm.</div>`;
  const options = storeCountry ? (covered.includes(storeCountry) ? [storeCountry] : []) : covered;
  if (!options.length) return "";
  // A store's country we know (its own checkout settings) is used as is; otherwise the owner picks theirs, from the
  // countries where an agency can take requests today, so nobody is routed abroad by a guess.
  const select = storeCountry
    ? `<input type="hidden" name="country" value="${e(storeCountry)}"><span class="small muted">Agency in ${e(countryName(storeCountry))}</span>`
    : `<select name="country" required aria-label="Your country"><option value="">Your country</option>${options.map((c) => `<option value="${e(c)}">${e(countryName(c))}</option>`).join("")}</select><span class="small muted" style="width:100%">Only countries where an agency can take requests right now are listed.</span>`;
  return `<div class="card noprint" id="fix"><h2 style="margin:0 0 4px;font-size:20px">Get this fixed</h2>
<p class="small" style="margin:0 0 10px">Rather not do it yourself? We'll pass this report to <b>one</b> independent agency that fixes exactly these problems. They contact you once, by email, with what they'd do and what it costs. You deal with them directly: ${e(BRAND.name)} doesn't do the work and takes nothing from you.</p>
<form method="post" action="/api/fix" class="row-gap" data-once>
  <input type="hidden" name="slug" value="${e(a.slug)}"><input type="text" name="website" value="" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px" aria-hidden="true">
  <input type="email" name="email" placeholder="you@company.com" required style="flex:1;min-width:200px" aria-label="Email" autocomplete="email">
  <input type="text" name="name" placeholder="Your name (optional)" maxlength="80" style="flex:1;min-width:160px" aria-label="Name" autocomplete="name">
  ${select}
  <textarea name="note" maxlength="400" placeholder="Anything they should know? (optional)" style="width:100%;min-height:60px" aria-label="Note"></textarea>
  <label class="small" style="display:flex;gap:8px;align-items:flex-start;width:100%"><input type="checkbox" name="consent" value="1" required> Share my email, my name, my note and this report with one agency so they can contact me about ${e(a.domain)}.</label>
  <button class="btn" type="submit">Ask for help</button>
</form>
<p class="small muted" style="margin:8px 0 0">We email you a link to confirm first. Requests nobody can take within ${WAIT_DAYS} days are closed and deleted, and we tell you.</p></div>`;
}

/** POST /api/fix: store an unconfirmed request and email the confirm link. */
export async function apiFix(req: Request, env: Env): Promise<Response> {
  const origin = req.headers.get("origin");
  if (origin && origin !== new URL(req.url).origin && origin !== new URL(env.SITE_URL).origin) throw new HttpError(403, "Cross-origin request refused");
  const b = await body(req);
  if (b.website) throw new HttpError(400, "Bad request"); // honeypot
  const email = (b.email || "").trim().toLowerCase();
  if (email.length > 254 || !/^[^@\s<>"]+@[^@\s<>"]+\.[a-z]{2,}$/i.test(email)) throw new HttpError(400, "Please enter a valid email");
  if (!b.consent) throw new HttpError(400, "Please tick the box so we can pass your request on");
  const a = b.slug ? await loadAudit(env, b.slug) : null;
  if (!a || a.module !== "ecom" || ["leads", "sample"].includes(a.source)) throw new HttpError(404, "Report not found");
  const country = (b.country || "").toUpperCase();
  if (!KNOWN.has(country)) throw new HttpError(400, "Please pick your country");
  if (!(await coveredCountries(env)).includes(country)) throw new HttpError(409, `No agency can take requests in ${countryName(country)} right now. Your report and its fixes stay free.`);
  if (await isOptedOut(env, email)) throw new HttpError(409, `That address asked us not to email it. To change that, email ${contactEmail(env)} from that address.`);
  await ipLimit(env, req, "fix", 5);
  const open = await first<{ id: number }>(env, "SELECT id FROM warm_requests WHERE email = ? AND domain = ? AND status IN ('unconfirmed','waiting','routed') AND created_at > datetime('now','-30 days')", email, a.domain);
  if (!open) {
    const token = randomId(32);
    await run(env, "INSERT INTO warm_requests (token_hash, domain, audit_slug, email, name, country, note) VALUES (?, ?, ?, ?, ?, ?, ?)",
      await sha256Hex(token), a.domain, a.slug, email, (b.name || "").replace(/[\r\n<>]/g, " ").trim().slice(0, 80) || null, country,
      (b.note || "").replace(/\r/g, "").trim().slice(0, 400) || null);
    await sendTransactional(env, "fix_confirm", email, { domain: a.domain, confirmUrl: `${env.SITE_URL}/fix/confirm?t=${token}`, country: countryName(country), days: CONFIRM_DAYS });
  }
  if ((req.headers.get("content-type") || "").includes("application/json")) return new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json" } });
  return redirect(`/r/${a.slug}?fix=sent#fix`, 303);
}

const page = (env: Env, title: string, inner: string, status = 200) =>
  html(layout(env, { title, noindex: true, body: `<div class="card" style="max-width:600px;margin:24px auto">${inner}</div>` }), status);

/** GET shows a button (mail scanners open links; only a person's click confirms). POST confirms and routes. */
export async function fixConfirm(req: Request, env: Env): Promise<Response> {
  const u = new URL(req.url);
  let t = u.searchParams.get("t") || "";
  if (req.method === "POST") t = (await body(req)).t || t;
  const r = t ? await first<any>(env, `SELECT * FROM warm_requests WHERE token_hash = ?`, await sha256Hex(t)) : null;
  if (!r || (r.status === "unconfirmed" && r.created_at < sqlAgo(CONFIRM_DAYS))) return page(env, "Link expired", `<h1 style="font-size:26px">This link has expired</h1><p>Open your report and ask again; it takes a few seconds.</p>`, 410);
  if (req.method !== "POST" && r.status === "unconfirmed") {
    return page(env, "Confirm your request", `<h1 style="font-size:26px">Confirm your request</h1><p>We'll pass your report for <b>${e(r.domain)}</b>, your email${r.name ? ", your name" : ""}${r.note ? " and your note" : ""} to one agency in ${e(countryName(r.country))}. They'll contact you once, by email.</p>
<form method="post" action="/fix/confirm"><input type="hidden" name="t" value="${e(t)}"><button class="btn" type="submit">Yes, pass it on</button></form>
<p class="small muted">Changed your mind? Just close this page. Unconfirmed requests are deleted after ${CONFIRM_DAYS} days.</p>`);
  }
  if (r.status === "unconfirmed") {
    await run(env, "UPDATE warm_requests SET status = 'waiting', confirmed_at = datetime('now') WHERE id = ? AND status = 'unconfirmed'", r.id);
    await routeRequest(env, r.id);
  }
  const now = await first<any>(env, "SELECT status FROM warm_requests WHERE id = ?", r.id);
  return now?.status === "routed"
    ? page(env, "Request passed on", `<h1 style="font-size:26px">Done. We've passed it on.</h1><p>We've emailed you who it went to. They'll write to you from their own address, usually within two working days. You're under no obligation.</p>`)
    : page(env, "Request confirmed", `<h1 style="font-size:26px">Confirmed.</h1><p>We're finding an agency in ${e(countryName(r.country))} that can take it. If none can within ${WAIT_DAYS} days, we'll tell you and delete the request.</p>`);
}

const sqlAgo = (days: number) => new Date(Date.now() - days * 86400_000).toISOString().slice(0, 19).replace("T", " ");

/** Route one waiting request: a subscriber already holding a claim on the store first, else the covering subscriber
 *  who has had the fewest requests in 30 days (ties: longest since their last one). Returns true when routed. */
export async function routeRequest(env: Env, id: number): Promise<boolean> {
  const r = await first<any>(env, "SELECT * FROM warm_requests WHERE id = ? AND status = 'waiting'", id);
  if (!r) return false;
  const all_ = (await candidates(env)).filter((c) => c.recent < WARM_MONTHLY_CAP && c.countries.includes(r.country));
  if (!all_.length) return false;
  const claim = await first<{ workspace_id: number }>(env, "SELECT workspace_id FROM lead_claims WHERE domain = ? AND until > datetime('now')", r.domain);
  const pick = all_.find((c) => c.wsId === claim?.workspace_id)
    ?? all_.sort((x, y) => x.recent - y.recent || String(x.last ?? "").localeCompare(String(y.last ?? "")))[0];
  const res = await run(env, "UPDATE warm_requests SET status = 'routed', workspace_id = ?, routed_at = datetime('now') WHERE id = ? AND status = 'waiting'", pick.wsId, id);
  if (!changes(res)) return false;
  const reportUrl = r.audit_slug ? `${env.SITE_URL}/r/${r.audit_slug}` : `https://${r.domain}/`;
  if (pick.email) await sendTransactional(env, "warm_request", pick.email, {
    name: pick.ownerName || "there", domain: r.domain, country: countryName(r.country), ownerName: r.name || "The owner", ownerEmail: r.email,
    note: r.note ? `\nTheir note: "${r.note}"\n` : "", reportUrl, leadsUrl: `${env.SITE_URL}/app/`, holdDays: ROUTED_HOLD_DAYS,
  });
  await sendTransactional(env, "fix_routed", r.email, { name: r.name || "there", domain: r.domain, agency: pick.agency, agencyWebsite: pick.website ? ` (${pick.website})` : "" });
  await notifyOwner(env, { title: `🔧 Warm request routed: ${r.domain}`, message: `To workspace ${pick.wsId} (${pick.agency}), ${r.country}.`, priority: 3, tags: ["wrench"] });
  if (pick.recent + 1 >= WARM_MONTHLY_CAP) await coveredCountries(env, true);
  return true;
}

/** Daily: retry waiting requests, close the ones nobody could take (and say so), delete unconfirmed ones, refresh the
 *  covered-country cache. Small: requests are few. */
export async function warmSweep(env: Env): Promise<{ routed: number; expired: number; deleted: number }> {
  await coveredCountries(env, true);
  let routed = 0, expired = 0;
  for (const r of await all<{ id: number; email: string; domain: string; name: string | null; country: string; confirmed_at: string }>(env,
    "SELECT id, email, domain, name, country, confirmed_at FROM warm_requests WHERE status = 'waiting' ORDER BY id LIMIT 20")) {
    if (await routeRequest(env, r.id)) { routed++; continue; }
    if (r.confirmed_at < sqlAgo(WAIT_DAYS)) {
      await run(env, "UPDATE warm_requests SET status = 'expired', email = '', name = NULL, note = NULL WHERE id = ?", r.id);
      await sendTransactional(env, "fix_expired", r.email, { name: r.name || "there", domain: r.domain, country: countryName(r.country), days: WAIT_DAYS });
      expired++;
    }
  }
  const del = await run(env, "DELETE FROM warm_requests WHERE (status = 'unconfirmed' AND created_at < datetime('now', ?)) OR (status = 'expired' AND created_at < datetime('now','-90 days')) OR (status = 'routed' AND routed_at < datetime('now','-365 days'))", `-${CONFIRM_DAYS} days`);
  return { routed, expired, deleted: changes(del) };
}

export interface WarmItem { domain: string; name: string | null; email: string; country: string; note: string | null; report: string | null; routed_at: string }
/** What a subscriber sees on their Leads page: requests routed to them in the last 90 days. */
export const warmFor = (env: Env, wsId: number) => all<WarmItem>(env,
  "SELECT domain, name, email, country, note, audit_slug AS report, routed_at FROM warm_requests WHERE workspace_id = ? AND status = 'routed' AND routed_at > datetime('now','-90 days') ORDER BY id DESC LIMIT 50", wsId);
