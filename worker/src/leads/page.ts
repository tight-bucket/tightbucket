import type { Env } from "../env";
import { escapeHtml } from "../lib/util";
import { PHRASES, phraseFor } from "../leakPhrase";
import { NICHE_NAMES } from "../stores/harvest";
import type { Finding } from "../audit/types";
import { COUNTRIES, CLAIM_DAYS, countryName, offeredServices, showsInbox, type LeadsQuota } from "./plan";
import { STATUSES, opener, type Lead, type Prefs } from "./packs";
import { ROUTED_HOLD_DAYS, type WarmItem } from "./warm";

export const LEADS_STYLE = `<style>
.tbl-meters{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;margin:12px 0 0}
.tbl-meter{border:1px solid var(--line);border-radius:12px;padding:10px 12px;background:#fff}.tbl-meter b{display:block;font:22px/1.2 var(--display)}
.tbl-lead{border:1px solid var(--line);border-radius:14px;padding:16px;margin:0 0 14px;background:#fff}
.tbl-head{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:baseline}.tbl-head h3{margin:0;font-size:18px}
.tbl-tags{display:flex;gap:6px;flex-wrap:wrap;margin:6px 0 10px}.tbl-tags span{font-size:12px;padding:3px 8px;border-radius:99px;background:var(--tint);color:var(--ink)}
.tbl-tags .claimed{background:#DCFCE7;color:#166534}.tbl-tags .taken{background:#FEF3C7;color:#92400E}
.tbl-ev{border-left:3px solid var(--brand);padding:6px 10px;margin:8px 0;background:#F8FAFC;font-size:14px;word-break:break-word}
.tbl-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:10px 0 0}.tbl-row form{margin:0;display:flex;gap:6px;align-items:center}
.tbl-lead textarea{width:100%;min-height:170px;font:14px/1.5 var(--body,inherit);margin:6px 0}
.tbl-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:6px 16px;margin:8px 0}
.tbl-grid label{display:flex;gap:8px;align-items:flex-start;font-size:14px}
.tbl-weeks a{margin-right:8px;font-size:14px}.tbl-weeks b{margin-right:8px;font-size:14px}
</style>`;

const e = escapeHtml;
const day = (s: string | null | undefined) => (s || "").slice(0, 10);

export interface LeadsView {
  base: string; hidden: string; isOwner: boolean; quota: LeadsQuota; planName: string; prefs: Prefs | null;
  used: { week: number; month: number; claims: number }; weeks: string[]; week: string; leads: Lead[]; sender: string; whiteLabelName: string | null;
  /** "Get this fixed" requests routed to this workspace (Leads Pro only). */
  warm?: WarmItem[];
}

export function settingsForm(v: LeadsView): string {
  const p = v.prefs;
  const sel = (csv: string | undefined, x: string) => (csv || "").split(",").includes(x);
  const one = v.quota.countries === 1;
  const countryField = one
    ? `<select name="country" required aria-label="Country">${COUNTRIES.map(([c, n]) => `<option value="${c}"${sel(p?.countries, c) ? " selected" : ""}>${e(n)}</option>`).join("")}</select>`
    : `<div class="tbl-grid">${COUNTRIES.map(([c, n]) => `<label><input type="checkbox" name="country" value="${c}"${sel(p?.countries, c) ? " checked" : ""}> ${e(n)}</label>`).join("")}</div>`;
  const nicheField = v.quota.niches === 1
    ? `<select name="niche" aria-label="Niche"><option value="">Any niche</option>${NICHE_NAMES.map((n) => `<option${sel(p?.niches, n) ? " selected" : ""}>${e(n)}</option>`).join("")}</select>`
    : `<div class="tbl-grid">${NICHE_NAMES.map((n) => `<label><input type="checkbox" name="niche" value="${e(n)}"${sel(p?.niches, n) ? " checked" : ""}> ${e(n)}</label>`).join("")}</div><p class="small muted">None ticked = any niche.</p>`;
  const services = offeredServices().map((s) => `<label><input type="checkbox" name="service" value="${s.id}"${!p || sel(p.services, s.id) ? " checked" : ""}> ${e(s.label)}</label>`).join("");
  const terms = p?.terms_at ? `<p class="small muted">You accepted the honest-use terms on ${day(p.terms_at)}.</p>` : `${TERMS}<label style="display:flex;gap:8px;align-items:flex-start;margin:8px 0"><input type="checkbox" name="terms" value="1" required> <span>I'll use leads this way.</span></label>`;
  return `<form method="post" action="${v.base}api/leads/prefs">${v.hidden}
<p><b>Country</b> <span class="small muted">${one ? "Your plan covers one country (Leads Pro: up to five)." : `Up to ${v.quota.countries}.`}</span></p>${countryField}
<p><b>Niche</b> <span class="small muted">${v.quota.niches === 1 ? "One niche, or any." : `Up to ${v.quota.niches}.`} Labels come from each store's own words, and stores we can't place confidently are "other".</span></p>${nicheField}
<p><b>Keyword</b> <span class="small muted">(optional) matched in the store's own title and description, e.g. "vegan" or "skate".</span></p>
<input name="keyword" maxlength="40" value="${e(p?.keyword || "")}" aria-label="Keyword">
<p><b>The work you do</b> <span class="small muted">Leads only carry problems our checks prove at 95% precision or better.</span></p><div class="tbl-grid">${services}</div>
<p><b>Sign openers as</b></p><input name="sender" maxlength="80" value="${e(p?.sender || "")}" placeholder="${e(v.sender)}" aria-label="Sign openers as">
${terms}
<p><button class="btn" type="submit">${p?.terms_at ? "Save settings" : "Save and get my first leads"}</button></p></form>`;
}

const TERMS = `<div class="tbl-ev"><b>Honest-use terms.</b> Leads are for one-to-one outreach:
<ul style="margin:6px 0 0 18px;padding:0"><li>Write to each store yourself, about the problem we found. No bulk sends and no adding them to lists.</li>
<li>Use only the contact the store published. Never guess a person's address.</li>
<li>Say who you are and that you found this with a public check of their site. Stop when they ask.</li>
<li>Follow the rules where you and the store are (for example CAN-SPAM, CASL, GDPR and PECR).</li></ul></div>`;

function contactHtml(l: Lead): string {
  const site = l.contact_url || `https://${l.domain}/`;
  if (l.contact_email) {
    return `<b>Contact:</b> <a href="mailto:${e(l.contact_email)}">${e(l.contact_email)}</a> <span class="small muted">(published on <a href="${e(site)}" target="_blank" rel="noopener nofollow">their site</a>)</span>`;
  }
  const why = showsInbox(l.country) ? "No public inbox found." : "EU and UK stores: we don't list addresses.";
  return `<b>Contact:</b> <a href="${e(site)}" target="_blank" rel="noopener nofollow">Contact them on their site</a> <span class="small muted">${why}</span>`;
}

function leadCard(v: LeadsView, l: Lead): string {
  const ph = phraseFor(l.lead as Finding, "");
  const o = opener(l, v.sender);
  const act = (a: string) => `${v.base}api/leads/${a}`;
  const id = `lead-${l.id}`;
  const also = l.also.map((c) => PHRASES[c]?.short ?? c).filter(Boolean);
  const claimTag = l.claimed_until ? `<span class="claimed">Yours until ${day(l.claimed_until)}</span>` : l.claimed_by_other ? `<span class="taken">Claimed by another subscriber</span>` : "";
  const claimBtn = !v.quota.claims ? "" : l.claimed_until
    ? `<form method="post" action="${act("release")}">${v.hidden}<input type="hidden" name="domain" value="${e(l.domain)}"><button class="btn alt sm" type="submit">Release claim</button></form>`
    : l.claimed_by_other ? "" : `<form method="post" action="${act("claim")}">${v.hidden}<input type="hidden" name="domain" value="${e(l.domain)}"><button class="btn alt sm" type="submit">Claim for ${CLAIM_DAYS} days</button></form>`;
  const report = l.report_slug
    ? `<a class="btn alt sm" href="/r/${e(l.report_slug)}" target="_blank" rel="noopener">Open report</a><a class="btn alt sm" href="/r/${e(l.report_slug)}?print=1" target="_blank" rel="noopener">PDF</a>`
    : `<form method="post" action="${act("report")}">${v.hidden}<input type="hidden" name="domain" value="${e(l.domain)}"><button class="btn alt sm" type="submit">Make ${v.whiteLabelName ? "white-label " : ""}report</button></form>`;
  return `<div class="tbl-lead" id="${id}">
<div class="tbl-head"><h3><a href="https://${e(l.domain)}/" target="_blank" rel="noopener nofollow">${e(l.domain)}</a></h3><span class="small muted">checked ${day(l.audited_at)}${l.score != null ? ` · score ${l.score}/100` : ""}</span></div>
${l.name ? `<div class="small">${e(l.name)}</div>` : ""}
<div class="tbl-tags"><span>${e(countryName(l.country))}</span>${l.niche ? `<span>${e(l.niche)}</span>` : ""}${l.products != null ? `<span>${l.products} products</span>` : ""}${l.currency ? `<span>${e(l.currency)}</span>` : ""}${claimTag}</div>
<div><b>Problem:</b> ${e(ph.leak)}${e(ph.metricText)}</div>
${l.lead.evidence ? `<div class="tbl-ev"><span class="small muted">Evidence</span><br>${e(l.lead.evidence)}</div>` : ""}
${also.length ? `<div class="small"><b>Also proven:</b> ${e(also.join(", "))}</div>` : ""}
<div style="margin:8px 0 0">${contactHtml(l)}</div>
<details style="margin:10px 0 0"><summary><b>Opener</b> <span class="small muted">text only, in your voice: send the report after they reply</span></summary>
<p class="small" style="margin:8px 0 0"><b>Subject:</b> ${e(o.subject)}</p><textarea id="${id}-o" readonly aria-label="Opener for ${e(l.domain)}">${e(o.body)}</textarea>
<button class="btn alt sm" type="button" data-copy="${id}-o">Copy</button></details>
<div class="tbl-row">
<form method="post" action="${act("status")}">${v.hidden}<input type="hidden" name="domain" value="${e(l.domain)}"><select name="status" aria-label="Status">${STATUSES.map((s) => `<option value="${s}"${s === l.status ? " selected" : ""}>${s === "skip" ? "not a fit" : s}</option>`).join("")}</select><button class="btn alt sm" type="submit">Save</button></form>
${report}${claimBtn}</div></div>`;
}

export function leadsPage(env: Env, v: LeadsView): string {
  const q = v.quota;
  const meters = `<div class="tbl-meters"><div class="tbl-meter"><span class="small muted">This week</span><b>${v.used.week} / ${q.perWeek}</b></div>
<div class="tbl-meter"><span class="small muted">This month</span><b>${v.used.month} / ${q.perMonth}</b></div>
${q.claims ? `<div class="tbl-meter"><span class="small muted">Active claims</span><b>${v.used.claims} / ${q.claims}</b></div>` : ""}</div>`;
  const ready = !!v.prefs?.terms_at;
  const settings = !ready
    ? (v.isOwner ? `<div class="card" id="settings"><h2 style="margin:0 0 4px;font-size:20px">Set up your leads</h2><p class="small muted" style="margin:0">Tell us where you sell and what you fix. Your first pack arrives as soon as you save, then every Monday.</p>${settingsForm(v)}</div>`
      : `<div class="card"><p>The workspace owner hasn't set up Leads yet.</p></div>`)
    : v.isOwner ? `<div class="card" id="settings"><details><summary style="font-size:18px"><b>Settings</b> <span class="small muted">${e(v.prefs!.countries.split(",").map(countryName).join(", "))} · ${e(v.prefs!.niches ? v.prefs!.niches.split(",").join(", ") : "any niche")}${v.prefs!.keyword ? ` · "${e(v.prefs!.keyword)}"` : ""}</span></summary>${settingsForm(v)}</details></div>` : "";
  const weekNav = v.weeks.length > 1 ? `<p class="tbl-weeks">${v.weeks.map((w) => w === v.week ? `<b>${e(w)}</b>` : `<a href="${v.base}leads?week=${e(w)}">${e(w)}</a>`).join("")}</p>` : "";
  const wl = v.whiteLabelName ? "" : `<p class="small muted">Reports show the TightBucket brand until you add your own${v.isOwner ? ` in <a href="${v.base}#branding">White-label</a>` : " (the owner sets it)"}.</p>`;
  const list = !ready ? "" : v.leads.length
    ? v.leads.map((l) => leadCard(v, l)).join("")
    : `<p class="muted">No leads ${v.weeks.length ? "in this pack" : "yet"}. ${v.used.month >= q.perMonth ? "You've had this month's leads; the next pack comes with the new month." : "New stores are checked every day, so the Monday pack often finds more. A wider niche or a second kind of work also helps."}</p>`;
  const warm = q.claims
    ? `<div class="card" id="warm"><h2 style="margin:0 0 4px;font-size:20px">Warm requests</h2><p class="small muted" style="margin:0 0 10px">Store owners in your countries who pressed "Get this fixed" on their free report and agreed to hear from one agency: you. Write to them within two working days. Other subscribers aren't sent the store for ${ROUTED_HOLD_DAYS} days.</p>${(v.warm || []).length
      ? (v.warm || []).map((w) => `<div class="tbl-lead"><div class="tbl-head"><h3>${e(w.domain)}</h3><span class="small muted">${e(day(w.routed_at))} · ${e(countryName(w.country))}</span></div>
<p style="margin:6px 0">${w.name ? `${e(w.name)}, ` : ""}<a href="mailto:${e(w.email)}">${e(w.email)}</a></p>${w.note ? `<div class="tbl-ev">${e(w.note)}</div>` : ""}${w.report ? `<p class="small" style="margin:6px 0 0"><a href="/r/${e(w.report)}" target="_blank" rel="noopener">Their report</a></p>` : ""}</div>`).join("")
      : `<p class="muted" style="margin:0">None yet. They arrive by email the moment an owner confirms.</p>`}</div>`
    : `<p class="small muted">Warm requests (store owners who ask for help on their report) go to Leads Pro subscribers.</p>`;
  const widget = q.claims
    ? `<div class="card" id="widget"><div class="tbl-head"><div><h2 style="margin:0 0 4px;font-size:20px">Audit widget</h2><p class="small muted" style="margin:0">Put this audit on your own website. Visitors check their store there, see the result under your brand, and you get the lead.</p></div><a class="btn alt sm" href="${v.base}leads/widget">${v.isOwner ? "Set up" : "Open"}</a></div></div>`
    : `<p class="small muted">The embeddable audit widget for your own website is part of Leads Pro.</p>`;
  return `${LEADS_STYLE}<div class="card"><h1 style="margin:0 0 4px">Leads</h1>
<p class="muted" style="margin:0">Online stores with a problem you fix, each with the evidence, the date we checked, where to reach them and an opener. ${e(v.planName)}: ${q.perMonth} leads a month in weekly packs${q.claims ? `, and ${CLAIM_DAYS}-day exclusive claims on up to ${q.claims} stores` : ""}.</p>${meters}</div>
${settings}
${ready ? `<div class="card"><div class="tbl-head"><h2 style="margin:0;font-size:20px">Pack ${e(v.week)}</h2>${v.leads.length ? `<span><a class="btn alt sm" href="${v.base}leads.csv?week=${e(v.week)}">CSV of this pack</a> <a class="btn alt sm" href="${v.base}leads.csv">CSV of all leads</a></span>` : ""}</div>${weekNav}${wl}
<p class="small muted">Each problem was found by a public, read-only check of the store's pages and DNS on the date shown. Stores can fix things at any time, so look before you write. Stores in the EU and UK show a link to their own contact page instead of an address.</p>
${list}</div>` : ""}
${ready ? warm : ""}
${widget}`;
}
