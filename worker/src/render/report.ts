import type { Env, Module } from "../env";
import type { StoredAudit } from "../audit/runner";
import { escapeHtml } from "../lib/util";
import { layout, ringSvg, type Branding } from "./layout";
import { BRAND, band, bandClass } from "../brand";
import { topLeaks } from "../audit/registry";

export const MODULE_LABEL: Record<Module, string> = {
  ecom: BRAND.modules.ecom.audit,
  saas: BRAND.modules.saas.audit,
  sales: BRAND.modules.sales.audit,
  agency: BRAND.modules.agency.audit,
};

const go = (key: string, module: string) => `/go/${key}?src=report-${module}`;

export function renderReport(env: Env, a: StoredAudit, o: { branding?: Branding | null; print?: boolean; compare?: StoredAudit | null; subscribed?: boolean; fix?: string } = {}) {
  const fails = a.findings.filter((f) => !f.pass);
  const passes = a.findings.filter((f) => f.pass);
  const reportUrl = `${env.SITE_URL}/r/${a.slug}`;
  const white = !!o.branding;
  const unchecked = (a.facts?.unchecked as string[] | undefined) ?? [];
  const band0 = band(a.score);
  // A clean score over a partial read is not "Watertight": say what we could and couldn't check.
  const b = unchecked.length >= 3 && fails.length === 0 ? { ...band0, label: "No leaks seen" } : band0;
  const label = MODULE_LABEL[a.module];
  const title = `${a.domain}: ${a.score}/100 ${white ? "" : `${BRAND.scoreName} `}· ${label}`;
  const psi = (a.facts as any)?.psi;
  const top = topLeaks(a.findings, 1)[0];

  const findingHtml = (f: StoredAudit["findings"][number]) => `<div class="f">
  <div class="t"><span class="tag ${f.pass ? "pass" : f.severity}">${f.pass ? "pass" : f.severity === "med" ? "medium" : f.severity}</span><strong>${escapeHtml(f.title)}</strong><span class="muted">${escapeHtml(f.metric)}</span></div>
  ${f.pass ? "" : `<div style="margin-top:6px"><b>Fix:</b> ${escapeHtml(f.fix)}</div>`}
  <div class="small muted" style="margin-top:4px">Evidence: ${linkify(escapeHtml(f.evidence))}</div></div>`;

  const share = white ? "" : `<div class="card noprint"><h2 style="margin:0 0 4px;font-size:20px">Share or compare</h2>
  <p class="small muted" style="margin:0 0 12px">See how you stack up against a competitor, side by side.</p>
  <form method="post" action="/api/compare" class="row-gap" data-once>
    <input type="hidden" name="slug" value="${a.slug}"><input name="competitor" placeholder="competitor.com" required aria-label="Competitor domain" style="flex:1;min-width:200px">
    <button class="btn" type="submit">Compare</button></form>
  <div class="row-gap" style="margin-top:14px">
    <a class="btn alt sm" target="_blank" rel="noopener" href="https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(reportUrl)}">Share on LinkedIn</a>
    <a class="btn alt sm" target="_blank" rel="noopener" href="https://x.com/intent/post?url=${encodeURIComponent(reportUrl)}&text=${encodeURIComponent(`Our ${BRAND.scoreName}: ${a.score}/100 (${b.label}). What's yours?`)}">Post on X</a>
    <a class="btn alt sm" href="/r/${a.slug}?print=1">Print / PDF</a>
  </div>
  ${a.score >= 75 && unchecked.length < 3 ? `<p class="small" style="margin:16px 0 0"><b>${b.label}!</b> Show it off. Embed your badge:</p><pre>&lt;a href="${reportUrl}"&gt;&lt;img src="${env.SITE_URL}/r/${a.slug}/badge.svg" alt="${escapeHtml(BRAND.name)} ${escapeHtml(BRAND.scoreName)} ${a.score}" height="20"&gt;&lt;/a&gt;</pre>` : ""}
  </div>`;

  const upsell = white ? "" : `<div class="card upsell noprint">
  <h2 style="margin:0 0 6px;font-size:20px">Keep this score from slipping</h2>
  <p class="small" style="margin:0 0 14px">Sites change every week: a new app, a theme update, an expired DNS record. ${escapeHtml(BRAND.products.free.name)} re-checks one site monthly and emails you when something breaks. Pro checks 5 sites weekly; Agency white-labels reports for 25 clients.</p>
  <div class="row-gap">
    <a class="btn" href="${go("free", a.module)}">Monitor free</a>
    <a class="btn alt" href="${go("pro", a.module)}">Pro, $39/mo</a>
    <a class="btn alt" href="${go("agency", a.module)}">Agency (white-label)</a>
    ${!fails.length ? "" : o.fix ? `<a class="btn alt" href="#fix">Get this fixed</a>` : `<a class="btn alt" href="${go("sprint", a.module)}">Have us fix the top ${Math.min(3, fails.length)}</a>`}
  </div></div>`;

  const capture = white ? "" : o.subscribed
    ? `<div class="card noprint" style="border-color:#B9E2DC;background:var(--tint)"><b>Sent.</b> Check your inbox for the report link. We'll remind you to re-check in 30 days.</div>`
    : `<div class="card noprint"><h2 style="margin:0 0 4px;font-size:20px">Email me this report</h2><p class="small muted" style="margin:0 0 10px">Plus a reminder to re-check in 30 days, so you can see if the fixes worked.</p>
  <form method="post" action="/api/subscribe" class="row-gap" data-once>
    <input type="hidden" name="slug" value="${a.slug}"><input type="email" name="email" placeholder="you@company.com" required style="flex:1;min-width:220px" aria-label="Email" autocomplete="email">
    <button class="btn" type="submit">Send it</button>
    <label class="small muted" style="width:100%;display:flex;gap:8px;align-items:flex-start"><input type="checkbox" name="consent" value="1" required style="width:auto;margin-top:3px"> Email me this report and occasional tips. Unsubscribe anytime.</label>
  </form></div>`;

  const cmp = o.compare ? `<div class="card"><h2 style="margin:0 0 8px;font-size:20px">Head-to-head</h2><div style="overflow:auto"><table>
  <tr><th align="left">Check</th><th>${escapeHtml(a.domain)}</th><th>${escapeHtml(o.compare.domain)}</th></tr>
  <tr><td><b>${BRAND.scoreName}</b></td><td align="center"><b>${a.score}</b></td><td align="center"><b>${o.compare.score}</b></td></tr>
  ${a.findings.map((f) => { const g = o.compare!.findings.find((x) => x.checkId === f.checkId); return `<tr><td class="small">${escapeHtml(f.title)}</td><td align="center">${f.pass ? "✓" : "✗"}</td><td align="center">${g ? (g.pass ? "✓" : "✗") : "–"}</td></tr>`; }).join("")}
  </table></div><p class="small"><a href="/r/${o.compare.slug}">Full report for ${escapeHtml(o.compare.domain)}</a></p></div>` : "";

  const body = `
<div class="card score-head">${ringSvg(a.score)}<div>
  <div class="small muted">${escapeHtml(label)} · ${escapeHtml(a.createdAt.slice(0, 10))}</div>
  <h1>${escapeHtml(a.domain)}</h1>
  <div class="band-row"><span class="band ${bandClass(a.score)}">${escapeHtml(b.label)}</span><span class="small muted">${white ? "Score" : BRAND.scoreName} ${a.score}/100 · ${fails.length} leak${fails.length === 1 ? "" : "s"} · ${passes.length} passed${unchecked.length ? ` · ${unchecked.length} not checked` : ""}</span></div>
  <p style="margin:0">${escapeHtml(a.summary)}</p>
  ${psi?.reportUrl ? `<p class="small muted" style="margin:6px 0 0">Speed data: <a href="${escapeHtml(psi.reportUrl)}" target="_blank" rel="noopener">Google PageSpeed report</a></p>` : ""}
</div></div>
${top ? `<div class="leak-callout"><b class="k">Plug this first</b><div style="font-size:18px;font-weight:700;margin:4px 0">${escapeHtml(top.title)}: <span style="font-weight:500">${escapeHtml(top.metric)}</span></div><div>${escapeHtml(top.fix)}</div></div>` : ""}
${cmp}
${capture}
<div class="card"><h2 style="margin:0 0 4px;font-size:22px">${fails.length} leak${fails.length === 1 ? "" : "s"} to plug</h2><p class="small muted" style="margin:0 0 6px">Ordered by impact. Each one shows what we found and how to fix it.</p>${fails.map(findingHtml).join("") || (unchecked.length ? `<p>None found in the checks we could run. ${unchecked.length} couldn't run (listed below).</p>` : "<p>None found. Watertight.</p>")}</div>
${upsell}
${o.fix && fails.length ? o.fix : ""}
<div class="card"><details${o.print ? " open" : ""}><summary style="font-size:18px">${passes.length} things you're doing right</summary>${passes.map(findingHtml).join("")}</details></div>
${unchecked.length ? `<div class="card"><details${o.print ? " open" : ""}><summary style="font-size:18px">${unchecked.length} check${unchecked.length === 1 ? "" : "s"} we couldn't run</summary><p class="small muted">We read up to 400 KB of each page and never report something as missing from a part we didn't read. Failed DNS lookups and wording checks on non-English pages are skipped too. No result here is not a pass.</p><ul class="small">${unchecked.map((t) => `<li>${escapeHtml(t)}</li>`).join("")}</ul></details></div>` : ""}
${share}
<p class="small muted">Automated checks of public pages and DNS on ${escapeHtml(a.createdAt.slice(0, 10))}. Heuristics can be wrong, so every finding shows its evidence.${white ? "" : ` <a href="/methodology">How scoring works</a>.`}</p>`;

  return layout(env, {
    title, description: a.summary.slice(0, 160), body, canonical: reportUrl,
    ogImage: white ? undefined : `${env.SITE_URL}/og/score/${a.module}-${Math.max(0, Math.min(100, a.score))}.png`,
    noindex: true, branding: o.branding,
    extraHead: o.print ? `<meta name="tb-print" content="1">` : "",
  });
}

function linkify(s: string) {
  return s.replace(/(https?:\/\/[^\s<]+)/g, (u) => `<a href="${u}" target="_blank" rel="noopener nofollow">${u.length > 60 ? u.slice(0, 57) + "…" : u}</a>`);
}
