import type { Env } from "../env";
import { fetchPage } from "../audit/fetchPage";
import { runPsi } from "../audit/psi";
import { detectPlatform } from "../audit/registry";

/** Shopify (any store) speed test: PSI + third-party app/script inventory. */
const APP_SIGNATURES: Record<string, string> = {
  "judge.me": "Judge.me reviews", "yotpo": "Yotpo", "klaviyo": "Klaviyo", "privy": "Privy", "omnisend": "Omnisend",
  "gorgias": "Gorgias chat", "tidio": "Tidio chat", "hotjar": "Hotjar", "clarity.ms": "Microsoft Clarity", "loox": "Loox",
  "okendo": "Okendo", "rechargeapps": "Recharge", "boldapps": "Bold", "searchanise": "Searchanise", "smile.io": "Smile.io",
  "attentive": "Attentive", "postscript": "Postscript", "facebook.net": "Meta Pixel", "googletagmanager": "Google Tag Manager",
  "tiktok": "TikTok Pixel", "pinimg.com": "Pinterest Tag", "intercom": "Intercom", "zendesk": "Zendesk", "trustpilot": "Trustpilot",
};

export async function speedTest(env: Env, url: string) {
  const [page, psi] = await Promise.all([fetchPage(env, url), runPsi(env, url)]);
  const apps = Object.entries(APP_SIGNATURES).filter(([sig]) => page.rawLower.includes(sig)).map(([, name]) => name);
  const site = new URL(page.finalUrl).hostname.replace(/^www\./, "");
  // Same site = the host itself or a subdomain of it (cdn.shop.com); "notshop.com" is third-party for "shop.com".
  const thirdPartyScripts = page.scripts.filter((s) => { try { const h = new URL(s, page.finalUrl).hostname.replace(/^www\./, ""); return !(h === site || h.endsWith(`.${site}`)); } catch { return false; } });
  return {
    url: page.finalUrl, platform: detectPlatform(page.rawLower, page.headers), psi,
    apps, thirdPartyScriptCount: thirdPartyScripts.length,
    lazyImagesPct: page.images.length ? Math.round((100 * page.images.filter((i) => i.loading === "lazy").length) / page.images.length) : null,
    tips: [
      ...(psi?.performance != null && psi.performance < 50 ? ["Mobile score under 50: start with the hero image (WebP, correct size, preload)."] : []),
      ...(apps.length > 8 ? [`${apps.length} apps detected — remove unused ones; each adds JS on every page.`] : []),
      ...(thirdPartyScripts.length > 15 ? ["15+ third-party scripts: load chat/reviews/heatmaps after interaction or on relevant pages only."] : []),
    ],
  };
}
