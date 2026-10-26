import { escapeHtml } from "../lib/util";
import { band, MARK_PATHS } from "../brand";

/** Shields-style badge with the bucket mark. Embedded on customer sites → backlinks + brand impressions. */
export function badgeSvg(brand: string, score: number): string {
  const b = band(score);
  const left = escapeHtml(brand), right = `${b.label} ${score}`;
  const lw = 26 + left.length * 6.6, rw = 14 + right.length * 6.8, w = Math.round(lw + rw);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20" role="img" aria-label="${left} Bucket Score: ${score}/100 (${b.label})">
<title>${left} Bucket Score: ${score}/100</title>
<clipPath id="r"><rect width="${w}" height="20" rx="4" fill="#fff"/></clipPath>
<g clip-path="url(#r)"><rect width="${lw}" height="20" fill="#0B1324"/><rect x="${lw}" width="${rw}" height="20" fill="${b.color}"/></g>
<g transform="translate(5 2) scale(0.25)"><path d="${MARK_PATHS.handle}" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round"/><path d="${MARK_PATHS.body}" fill="#14B8A6"/><rect x="7" y="20" width="50" height="8" rx="4" fill="#fff"/><path d="${MARK_PATHS.check}" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/></g>
<g fill="#fff" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11" font-weight="bold">
<text x="${22 + (lw - 22) / 2}" y="14" text-anchor="middle">${left}</text><text x="${lw + rw / 2}" y="14" text-anchor="middle">${escapeHtml(right)}</text></g></svg>`;
}
