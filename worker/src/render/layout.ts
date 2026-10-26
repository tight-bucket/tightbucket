import type { Env } from "../env";
import { escapeHtml } from "../lib/util";
import { BRAND, markSvg, scoreColor } from "../brand";

export interface Branding { name: string; logoUrl?: string; color?: string; website?: string }
export { scoreColor };

/** Worker-rendered pages (reports, Whop app, errors) share the site stylesheet; this adds report-specific bits. */
export const BASE_CSS = `
.page{max-width:900px;margin:0 auto;padding:28px 20px}
.score-head{display:grid;grid-template-columns:auto 1fr;gap:26px;align-items:center}
@media(max-width:640px){.score-head{grid-template-columns:1fr;text-align:center}.score-head .ring{margin:0 auto}}
.band-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:8px}
@media(max-width:640px){.band-row{justify-content:center}}
.nav .btn{white-space:nowrap}
.score-head h1{font-size:clamp(26px,4vw,34px);margin:6px 0 8px;word-break:break-word}
.ring{width:132px;height:132px;flex:none}
.f{border-top:1px solid var(--line);padding:16px 0}.f:first-of-type{border-top:0}
.f .t{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.tag{display:inline-block;font-size:11px;font-weight:800;padding:3px 9px;border-radius:99px;text-transform:uppercase;letter-spacing:.04em}
.tag.high{background:#FDE7E7;color:var(--bad)}.tag.med{background:var(--leak-t);color:#9A3412}.tag.low{background:#EEF2F6;color:#334155}.tag.pass{background:var(--tint);color:var(--brand-d)}
.leak-callout{background:var(--leak-t);border:1px solid #FED7AA;border-radius:var(--r);padding:20px 22px;margin:16px 0}
.leak-callout b.k{color:#9A3412;text-transform:uppercase;font-size:12px;letter-spacing:.06em}
.page .card{margin:16px 0}
.upsell{background:var(--tint);border-color:#B9E2DC}
.row-gap{display:flex;gap:8px;flex-wrap:wrap}
code,pre{background:#EEF2F6;border-radius:6px;padding:2px 6px;font-size:13px}pre{padding:12px;overflow:auto;white-space:pre-wrap;word-break:break-all}
.page table{border-collapse:collapse;width:100%}.page td,.page th{padding:8px;border-bottom:1px solid var(--line);white-space:normal}
.wl-head{display:flex;align-items:center;gap:10px;padding:14px 20px;background:#fff;border-bottom:1px solid var(--line)}
footer.mini{color:var(--muted);font-size:13px;text-align:center;padding:30px 16px}
@media print{.noprint,.nav{display:none!important}.card{break-inside:avoid;border:0;box-shadow:none}body{background:#fff}.leak-callout{border:1px solid #FED7AA}}
`;

export function layout(_env: Env, o: { title: string; description?: string; body: string; canonical?: string; ogImage?: string; noindex?: boolean; branding?: Branding | null; extraHead?: string; scripts?: string[]; bare?: boolean; navCta?: boolean }) {
  const b = o.branding;
  const brandColor = b?.color && /^#[0-9a-f]{3,8}$/i.test(b.color) ? b.color : null;
  const logoUrl = b?.logoUrl && /^https:\/\//i.test(b.logoUrl) ? b.logoUrl : null;
  const header = o.bare ? "" : b
    ? `<header class="wl-head">${logoUrl ? `<img src="${escapeHtml(logoUrl)}" alt="" style="height:30px">` : ""}<strong>${escapeHtml(b.name)}</strong></header>`
    : `<nav class="nav noprint" aria-label="Main"><div class="wrap"><a class="logo" href="/" aria-label="${BRAND.name} home">${markSvg(30)}<span>Tight<b>Bucket</b></span></a>${o.navCta === false ? "" : `<a class="btn sm" href="/">Run a free audit</a>`}</div></nav>`;
  const footer = o.bare ? "" : `<footer class="mini">${b ? `Report prepared by ${escapeHtml(b.name)}${b.website && /^https?:\/\//i.test(b.website) ? ` · <a href="${escapeHtml(b.website)}">${escapeHtml(b.website.replace(/^https?:\/\//, ""))}</a>` : ""}` : `© ${new Date().getUTCFullYear()} ${escapeHtml(BRAND.legal.entity)} · <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a> · <a href="/methodology">Methodology</a>`}</footer>`;
  const scripts = o.scripts ?? (b ? ["report.js"] : ["app.js", "report.js"]);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(o.title)}</title>
${o.description ? `<meta name="description" content="${escapeHtml(o.description)}">` : ""}
${o.canonical ? `<link rel="canonical" href="${escapeHtml(o.canonical)}">` : ""}
${o.noindex ? `<meta name="robots" content="noindex">` : ""}
<meta name="theme-color" content="${brandColor ?? BRAND.colors.brand}">
<meta property="og:site_name" content="${escapeHtml(b?.name ?? BRAND.name)}"><meta property="og:title" content="${escapeHtml(o.title)}">
${o.description ? `<meta property="og:description" content="${escapeHtml(o.description)}">` : ""}
${o.ogImage ? `<meta property="og:image" content="${escapeHtml(o.ogImage)}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="${escapeHtml(o.ogImage)}">` : ""}
<link rel="stylesheet" href="/assets/styles.css"><link rel="icon" href="${b ? "data:," : "/favicon.svg"}">
<style>${BASE_CSS}${brandColor ? `:root{--brand:${brandColor};--brand-d:${brandColor}}` : ""}</style>${o.extraHead ?? ""}
</head><body>
${header}
<main class="page">${o.body}</main>
${footer}
${scripts.map((s) => `<script defer src="/assets/${s}"></script>`).join("")}
</body></html>`;
}

export function ringSvg(score: number, size = 132) {
  const r = 52, c = 2 * Math.PI * r, s = Math.max(0, Math.min(100, score)), off = c * (1 - s / 100);
  return `<svg class="ring" width="${size}" height="${size}" viewBox="0 0 120 120" role="img" aria-label="Score ${s} out of 100"><circle cx="60" cy="60" r="${r}" fill="none" stroke="#E3E8EF" stroke-width="11"/><circle cx="60" cy="60" r="${r}" fill="none" stroke="${scoreColor(s)}" stroke-width="11" stroke-linecap="round" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}" transform="rotate(-90 60 60)"/><text x="60" y="71" text-anchor="middle" font-size="34" fill="${BRAND.colors.ink}" font-family="'Archivo Black',system-ui,sans-serif">${s}</text></svg>`;
}
