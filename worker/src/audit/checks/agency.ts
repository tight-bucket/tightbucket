import type { Check } from "../types";
import { findLink, findMatch, pages, textOf } from "./helpers";

const NICHES = /\bfor (e-?commerce|shopify|saas|b2b|startups?|dentists?|law(yers| firms)?|real estate|healthcare|fintech|restaurants?|contractors?|clinics?|coaches|creators|nonprofits?|manufactur\w+|home services|d2c|dtc|brands)\b/i;

export const agencyChecks: Check[] = [
  {
    id: "agency.niche", title: "Clear niche / ideal client", modules: ["agency"], weight: 7, severity: "med", needsEnglish: true,
    run: ({ page }) => {
      const blob = [page.title, ...page.h1, ...page.h2.slice(0, 4), page.metaDescription].join(" · ");
      const m = blob.match(NICHES);
      return { pass: !!m, metric: m ? `"${m[0]}"` : "generic positioning", evidence: `Headline: "${(page.h1[0] ?? page.title).slice(0, 100)}"`, fix: "Name who you serve in the H1 ('Paid social for Shopify brands doing $1–10M'). Specialists win referrals and charge more." };
    },
  },
  {
    id: "agency.case_studies", title: "Case studies linked", modules: ["agency"], weight: 8, severity: "high", needsEnglish: true,
    run: (ctx) => {
      const l = findLink([ctx.page], /case stud(y|ies)|our work|portfolio|results|success stories|client stories/i) ?? (ctx.sub.cases ? { text: "case study page" } : null);
      return { pass: !!l, metric: l ? "linked" : "not found", evidence: "Homepage navigation/sections.", fix: "Publish 3 case studies in Problem → What we did → Numbers format and link them from the nav." };
    },
  },
  {
    id: "agency.proof_numbers", title: "Quantified results", modules: ["agency"], weight: 8, severity: "high", needsEnglish: true,
    run: (ctx) => {
      const t = textOf(pages(ctx, ["cases"]));
      const nums = t.match(/\b\d+(\.\d+)?\s?%|[$€£]\s?\d[\d,.]*\s?(k|m|million)?\b|\b\d+(\.\d+)?x\b/gi) ?? [];
      return { pass: nums.length >= 3, metric: `${nums.length} result figures`, evidence: nums.slice(0, 5).join(", ") || "No %/$/x figures found.", fix: "Replace adjectives with numbers: '+38% ROAS in 90 days', '$2.1M pipeline sourced'." };
    },
  },
  {
    id: "agency.testimonials", title: "Testimonials / third-party reviews", modules: ["agency"], weight: 5, severity: "med", needsEnglish: true,
    run: (ctx) => {
      const ps = pages(ctx, ["cases"]);
      const hit = findMatch(textOf(ps), /testimonial|what (our )?clients say|clutch|google reviews|5\.0|★★★★★|“[^”]{20,}”/) ?? (ps.some((p) => p.jsonLdTypes.includes("Review")) ? "Review schema" : null);
      return { pass: !!hit, metric: hit ? "present" : "missing", evidence: hit ?? "No testimonial/review markers.", fix: "Add 3 named testimonials (photo, role, company) and a Clutch/Google rating badge." };
    },
  },
  {
    id: "agency.cta", title: "Low-friction next step", modules: ["agency"], weight: 6, severity: "med", needsEnglish: true,
    run: (ctx) => {
      const l = findLink([ctx.page], /book (a|your) (call|consult|strategy)|free (audit|consult|strategy)|get (a )?(proposal|quote)|schedule a call|let'?s talk|contact us|work with us/i);
      return { pass: !!l, metric: l ? `"${l.text}"` : "none found", evidence: "Homepage links/buttons.", fix: "Offer a specific, valuable next step ('Get a free 10-point audit') instead of a generic contact form." };
    },
  },
  {
    id: "agency.contact_visible", title: "Direct contact details", modules: ["agency"], weight: 2, severity: "low", needsEnglish: true,
    run: ({ page }) => {
      const phone = /\+?\d[\d\s().-]{8,}\d/.test(page.text);
      const ok = page.mailtos.length > 0 || phone;
      return { pass: ok, metric: ok ? "email/phone visible" : "form only", evidence: "Homepage mailto links / phone numbers.", fix: "Show an email address or phone number — many buyers won't fill a form." };
    },
  },
];
