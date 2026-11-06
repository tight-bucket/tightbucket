import type { Check } from "../types";
import { pageLabel } from "./helpers";

export const sharedChecks: Check[] = [
  {
    id: "speed.mobile_score", title: "Mobile speed score", modules: "all", weight: 14, severity: "high",
    run: ({ psi }) => {
      if (!psi || psi.performance === null) return null;
      const p = psi.performance;
      return {
        pass: p >= 50, metric: `${p}/100`, severity: p < 30 ? "high" : "med",
        evidence: `Google PageSpeed Insights, mobile. Full report: ${psi.reportUrl}`,
        fix: "Compress/resize hero images (WebP/AVIF), lazy-load below-the-fold images, defer non-critical third-party scripts (chat, heatmaps, review widgets).",
      };
    },
  },
  {
    id: "speed.lcp", title: "Largest Contentful Paint (mobile)", modules: "all", weight: 8, severity: "med",
    run: ({ psi }) => {
      if (!psi || psi.lcpMs === null) return null;
      const s = psi.lcpMs / 1000;
      return {
        pass: s <= 2.5, metric: `${s.toFixed(1)}s`, evidence: "Google's 'good' threshold is ≤2.5s (Core Web Vitals).",
        fix: "Preload the hero image/font, serve it at display size, and remove render-blocking CSS/JS above the fold.",
      };
    },
  },
  {
    id: "speed.page_weight", title: "Page weight", modules: "all", weight: 4, severity: "low",
    run: ({ psi, page }) => {
      const bytes = psi?.totalBytes ?? (page.truncated ? null : page.bytes);
      if (!bytes) return null;
      const mb = bytes / 1_000_000;
      return {
        pass: mb <= 3, metric: `${mb.toFixed(1)} MB`, evidence: psi?.totalBytes ? "Total transfer size (PageSpeed)." : "HTML document size only.",
        fix: "Audit the heaviest images and scripts; most sites can drop 50%+ by recompressing images and removing unused apps/plugins.",
      };
    },
  },
  {
    id: "seo.title_meta", title: "Title & meta description", modules: "all", weight: 5, severity: "low",
    run: ({ page }) => {
      // Flag clear cases only: Google cuts by pixel width, so a few characters over the usual guide is not a defect.
      const t = page.title.length, d = page.metaDescription.length;
      if ((!t || !d) && page.truncated) return null; // a head past the cap may hold them
      if (page.metaDescriptions > 1) return {
        pass: false, metric: `${page.metaDescriptions} meta description tags`, evidence: `First: "${page.metaDescription.slice(0, 80)}"`,
        fix: "Keep one meta description per page. With several, search engines pick one or write their own.",
      };
      const pass = t >= 10 && t <= 70 && d >= 50 && d <= 175;
      const why = [t < 10 ? `title only ${t} chars` : t > 70 ? `title ${t} chars (cut off in results)` : "",
        d === 0 ? "no meta description" : d < 50 ? `description only ${d} chars` : d > 175 ? `description ${d} chars (cut off in results)` : ""].filter(Boolean).join(", ");
      return {
        pass, metric: pass ? `title ${t} chars, description ${d} chars` : why,
        evidence: `Title: "${page.title.slice(0, 80)}"`,
        fix: "Keep the title 10–65 chars with your main benefit + brand, and write a 50–160 char description that sells the click.",
      };
    },
  },
  {
    id: "mobile.viewport", title: "Mobile viewport tag", modules: "all", weight: 4, severity: "med",
    run: ({ page }) => page.viewport || !page.truncated ? ({
      pass: page.viewport, metric: page.viewport ? "present" : "missing",
      evidence: "<meta name=\"viewport\"> in the homepage <head>.",
      fix: "Add <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">.",
    }) : null,
  },
  {
    id: "trust.https", title: "HTTPS everywhere", modules: "all", weight: 4, severity: "high",
    run: ({ page }) => {
      const https = page.finalUrl.startsWith("https://");
      const hsts = !!page.headers["strict-transport-security"];
      return {
        pass: https, metric: https ? (hsts ? "HTTPS + HSTS" : "HTTPS (no HSTS)") : "not HTTPS",
        evidence: `Final URL after redirects: ${page.finalUrl}`,
        fix: "Force HTTPS redirects and add a Strict-Transport-Security header.",
      };
    },
  },
  {
    id: "seo.structured_data", title: "Structured data (JSON-LD)", modules: "all", weight: 3, severity: "low",
    run: ({ page }) => {
      const types = [...page.jsonLdTypes, ...page.microdataTypes].filter((v, i, a) => a.indexOf(v) === i);
      if (!types.length && page.invalidJsonLdTypes.length) return {
        pass: false, severity: "low", metric: "JSON-LD present but not valid JSON", evidence: `Homepage application/ld+json declaring ${page.invalidJsonLdTypes.slice(0, 3).join(", ")} fails to parse.`,
        fix: "Fix the JSON syntax (validate in Google's Rich Results Test). Invalid blocks may be ignored by search engines.",
      };
      if (!types.length && page.truncated) return null; // JSON-LD often sits at the end of big pages
      return {
        pass: types.length > 0, metric: types.length ? types.slice(0, 5).join(", ") : "none",
        evidence: "application/ld+json blocks on the homepage.",
        fix: "Add Organization (and Product/SoftwareApplication/Service where relevant) JSON-LD so search and AI answers can describe you accurately.",
      };
    },
  },
  {
    id: "img.alt", title: "Image alt text", modules: "all", weight: 2, severity: "low",
    run: ({ page }) => {
      if (page.truncated) return null; // a share of the first 400 KB is not the page's share (23 of 351 images, 2026-11-06)
      const imgs = page.images.filter((i) => i.src && !i.src.startsWith("data:"));
      if (imgs.length < 3) return null;
      const withAlt = imgs.filter((i) => i.alt !== null).length;
      const pct = Math.round((withAlt / imgs.length) * 100);
      if (pct >= 75 && pct < 80) return null; // borderline: counting rules (lazy images, duplicates) can swing it
      return { pass: pct >= 80, metric: `${pct}% of ${imgs.length} images`, evidence: `On ${pageLabel(page)}`, fix: "Add descriptive alt text (accessibility + image search)." };
    },
  },
  {
    id: "social.og_image", title: "Social share preview", modules: "all", weight: 2, severity: "low",
    run: ({ page }) => page.ogImage || !page.truncated ? ({
      pass: page.ogImage, metric: page.ogImage ? "og:image set" : "no og:image",
      evidence: "Shared links on LinkedIn/X/Slack show this image.",
      fix: "Add an og:image (1200×630) so every share of your site looks like an ad, not a blank box.",
    }) : null,
  },
];
