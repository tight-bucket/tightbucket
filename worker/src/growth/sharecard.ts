import { escapeHtml, truncate } from "../lib/util";
import { band, markInner } from "../brand";

/** 1200×630 domain-specific share card (SVG; works in Slack/Discord/iMessage and as a download).
 *  og:image uses the prebuilt PNG at /og/score/{module}-{score}.png because LinkedIn/X ignore SVG. */
export function shareCardSvg(o: { brand: string; domain: string; score: number; label: string; leaks: string[] }): string {
  const b = band(o.score);
  const leaks = o.leaks.slice(0, 3).map((l, i) => `<text x="80" y="${420 + i * 50}" font-size="28" fill="#CBD5E1"><tspan fill="#FB923C" font-weight="bold">✗</tspan> ${escapeHtml(truncate(l, 46))}</text>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
<rect width="1200" height="630" fill="#0B1324"/>
<g transform="translate(80 56) scale(0.85)">${markInner("dark")}</g>
<g font-family="system-ui,DejaVu Sans,sans-serif">
<text x="148" y="100" font-size="34" font-weight="800" fill="#fff">${escapeHtml(o.brand)}</text>
<text x="80" y="190" font-size="28" fill="#94A3B8">${escapeHtml(o.label)}</text>
<text x="80" y="262" font-size="62" font-weight="800" fill="#fff">${escapeHtml(truncate(o.domain, 26))}</text>
<text x="80" y="360" font-size="28" fill="#94A3B8">Biggest leaks found:</text>${leaks}
<circle cx="1000" cy="250" r="130" fill="none" stroke="#1E293B" stroke-width="26"/>
<circle cx="1000" cy="250" r="130" fill="none" stroke="${b.color}" stroke-width="26" stroke-linecap="round" stroke-dasharray="${(2 * Math.PI * 130).toFixed(0)}" stroke-dashoffset="${(2 * Math.PI * 130 * (1 - o.score / 100)).toFixed(0)}" transform="rotate(-90 1000 250)"/>
<text x="1000" y="282" text-anchor="middle" font-size="92" font-weight="800" fill="#fff">${o.score}</text>
<text x="1000" y="440" text-anchor="middle" font-size="30" font-weight="700" fill="${b.color === "#0F766E" ? "#5EEAD4" : "#fff"}">${escapeHtml(b.label)}</text>
<text x="1120" y="580" text-anchor="end" font-size="24" fill="#5EEAD4">What's your score? Free in 20 seconds →</text></g>
</svg>`;
}
