import type { Check } from "../types";
import { findLink, findMatch, mainForm, pages, rawOf, textOf } from "./helpers";

export const saasChecks: Check[] = [
  {
    id: "saas.pricing_public", title: "Public pricing page", modules: ["saas"], weight: 8, severity: "high", needsEnglish: true,
    run: (ctx) => {
      const p = ctx.sub.pricing;
      if (!p) return { pass: false, metric: "no pricing link found", evidence: "No link to /pricing or 'Pricing' in navigation.", fix: "Self-serve buyers leave when they can't see pricing. Publish at least a starting price." };
      const prices = new Set((p.text.match(/[$€£]\s?\d[\d,]*(\.\d+)?/g) ?? []).map((s) => s.replace(/\s/g, "")));
      const contactOnly = prices.size === 0;
      return {
        pass: !contactOnly, severity: contactOnly ? "med" : undefined,
        metric: contactOnly ? "pricing page, but no prices" : `${prices.size} price points`,
        evidence: `On ${p.finalUrl}`,
        fix: "Show at least a 'from $X' price; hiding all prices filters out self-serve buyers before they ever start a trial.",
      };
    },
  },
  {
    id: "saas.plan_count", title: "Plan count (choice overload)", modules: ["saas"], weight: 3, severity: "low",
    run: (ctx) => {
      const p = ctx.sub.pricing;
      if (!p) return null;
      const periods = (p.text.toLowerCase().match(/\/\s?(mo|month|user|seat)\b|per (month|user|seat)/g) ?? []).length;
      if (periods === 0) return null;
      const plans = Math.min(periods, 12);
      return { pass: plans <= 5, metric: `~${plans} priced plans`, evidence: "Count of per-month/per-user price labels.", fix: "Keep 3–4 plans, highlight one as 'Most popular'." };
    },
  },
  {
    id: "saas.annual_option", title: "Annual billing option", modules: ["saas"], weight: 3, severity: "low", needsEnglish: true,
    run: (ctx) => {
      const p = ctx.sub.pricing;
      if (!p) return null;
      const hit = findMatch(p.text.toLowerCase(), /billed (annually|yearly)|annual(ly)?|yearly|save \d+%/);
      return { pass: !!hit, metric: hit ? "offered" : "not visible", evidence: hit ?? `On ${p.finalUrl}`, fix: "Offer annual billing with a visible discount — it front-loads cash and cuts churn." };
    },
  },
  {
    id: "saas.signup_friction", title: "Signup form length", modules: ["saas"], weight: 8, severity: "high",
    run: (ctx) => {
      const f = mainForm(ctx.sub.signup);
      if (!f) return null;
      const n = f.fields.length;
      return {
        pass: n <= 4, severity: n > 7 ? "high" : "med", metric: `${n} fields`,
        evidence: `${ctx.sub.signup!.finalUrl}: ${f.fields.map((x) => x.name || x.type).slice(0, 10).join(", ")}`,
        fix: "Ask only for email (+ password or SSO) at signup. Collect company/role/phone later inside the product.",
      };
    },
  },
  {
    id: "saas.sso", title: "One-click signup (Google/Microsoft SSO)", modules: ["saas"], weight: 5, severity: "med", needsEnglish: true,
    run: (ctx) => {
      const ps = pages(ctx, ["signup"]);
      const hit = findMatch(textOf(ps), /(continue|sign (up|in)|log in) with (google|microsoft|github|apple)/) ?? (rawOf(ps).includes("accounts.google.com/gsi") ? "Google Identity Services script" : null);
      if (!hit && !ctx.sub.signup) return null;
      return { pass: !!hit, metric: hit ? "available" : "not detected", evidence: hit ?? "Checked signup page for SSO buttons.", fix: "Add 'Continue with Google' — typically the highest-converting signup method for B2B SaaS." };
    },
  },
  {
    id: "saas.low_risk_start", title: "Low-risk start (free plan/trial, no card)", modules: ["saas"], weight: 6, severity: "med", needsEnglish: true,
    run: (ctx) => {
      const hit = findMatch(textOf(pages(ctx, ["pricing", "signup"])), /no credit card|no card required|free (trial|plan|forever|tier)|start (for )?free|try (it )?free/);
      return { pass: !!hit, metric: hit ? "stated" : "not stated", evidence: hit ?? "No free plan/trial/no-card language found.", fix: "Say 'Free 14-day trial · No credit card' right under your primary CTA." };
    },
  },
  {
    id: "saas.primary_cta", title: "Primary CTA above the fold", modules: ["saas"], weight: 5, severity: "med", needsEnglish: true,
    run: (ctx) => {
      const l = findLink([ctx.page], /get started|start (free|trial|now)|try (it )?(free|now)|sign up|book a demo|request a demo/i);
      return { pass: !!l, metric: l ? `"${l.text}"` : "none found", evidence: "Homepage links/buttons.", fix: "Use one action-oriented CTA ('Start free') repeated in hero, mid-page and footer." };
    },
  },
  {
    id: "saas.docs", title: "Docs / help centre linked", modules: ["saas"], weight: 2, severity: "low", needsEnglish: true,
    run: (ctx) => {
      const l = findLink([ctx.page], /\b(docs|documentation|help( center| centre)?|knowledge base|guides)\b/i);
      return { pass: !!l, metric: l ? "linked" : "not linked", evidence: "Homepage navigation/footer.", fix: "Link docs/help from the footer — evaluators look for it, and it deflects support tickets that drive churn." };
    },
  },
];
