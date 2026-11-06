import type { Module } from "../env";
import { logoOf, offersOf } from "./agencyFacts";
import type { AuditContext, AuditResult, Check, Finding } from "./types";
import { sharedChecks } from "./checks/shared";
import { emailChecks } from "./checks/email";
import { ecomChecks } from "./checks/ecom";
import { saasChecks } from "./checks/saas";
import { salesChecks } from "./checks/sales";
import { agencyChecks } from "./checks/agency";
import { isEnglish } from "./checks/helpers";

export const CHECKS_VERSION = "2026.11.1";
export const ALL_CHECKS: Check[] = [...sharedChecks, ...emailChecks, ...ecomChecks, ...saasChecks, ...salesChecks, ...agencyChecks];

export const CHECK_TITLE = new Map(ALL_CHECKS.map((c) => [c.id, c.title]));
export const checksFor = (module: Module) => ALL_CHECKS.filter((c) => c.modules === "all" || c.modules.includes(module));

const SEV_ORDER = { high: 0, med: 1, low: 2 } as const;

/** Run all checks for the module. Pure + synchronous: everything is pre-fetched into ctx. */
export function evaluate(ctx: AuditContext): AuditResult {
  const findings: Finding[] = [];
  const unchecked: string[] = []; // checks that said nothing (page not read in full, failed lookup, non-English wording)
  const english = [ctx.page, ...Object.values(ctx.sub)].every((p) => !p || isEnglish(p));
  for (const c of checksFor(ctx.module)) {
    let r = null;
    try { r = c.run(ctx); } catch { r = null; }
    if (!r) { unchecked.push(c.title); continue; }
    if (!r.pass && c.needsEnglish && !english) { unchecked.push(c.title); continue; } // English wording not found on a non-English page proves nothing
    findings.push({ ...r, checkId: c.id, title: c.title, severity: r.severity ?? c.severity, weight: c.weight });
  }
  return {
    module: ctx.module,
    url: ctx.page.finalUrl,
    domain: ctx.domain,
    score: scoreFindings(findings),
    findings: sortFindings(findings),
    checksVersion: CHECKS_VERSION,
    facts: {
      title: ctx.page.title,
      psi: ctx.psi,
      dns: ctx.dns ? { spf: !!ctx.dns.spf, dmarc: !!ctx.dns.dmarc, dmarcPolicy: ctx.dns.dmarcPolicy, dkim: ctx.dns.dkimSelectors, mx: ctx.dns.mx, ...(ctx.dns.failed ? { failed: ctx.dns.failed } : {}) } : null,
      subpages: Object.fromEntries(Object.entries(ctx.sub).map(([k, p]) => [k, p?.finalUrl])),
      platform: detectPlatform(ctx.page.rawLower, ctx.page.headers),
      unchecked,
      readInFull: [ctx.page, ...Object.values(ctx.sub)].every((p) => !p || p.seenAll),
      // Agencies (build step 4): what they say they do and their logo, for the agency outreach and its sample report.
      ...(ctx.module === "agency" ? { offers: offersOf(`${ctx.page.title} ${ctx.page.metaDescription} ${ctx.page.h1.join(" ")} ${ctx.page.h2.join(" ")} ${ctx.page.text}`), logo: logoOf(ctx.page) } : {}),
    },
  };
}

export function scoreFindings(findings: Pick<Finding, "pass" | "weight">[]): number {
  const total = findings.reduce((n, f) => n + f.weight, 0);
  if (!total) return 0;
  return Math.round((100 * findings.filter((f) => f.pass).reduce((n, f) => n + f.weight, 0)) / total);
}

export function sortFindings(f: Finding[]): Finding[] {
  return [...f].sort((a, b) => Number(a.pass) - Number(b.pass) || SEV_ORDER[a.severity] - SEV_ORDER[b.severity] || b.weight - a.weight);
}

export function detectPlatform(raw: string, headers: Record<string, string>): string | null {
  if (raw.includes("cdn.shopify.com") || headers["x-shopify-stage"]) return "Shopify";
  if (raw.includes("wp-content/")) return raw.includes("woocommerce") ? "WooCommerce" : "WordPress";
  if (raw.includes("static.wixstatic.com")) return "Wix";
  if (raw.includes("squarespace.com")) return "Squarespace";
  if (raw.includes("webflow.com") || raw.includes("data-wf-page")) return "Webflow";
  if (raw.includes("bigcommerce")) return "BigCommerce";
  if (raw.includes("framerusercontent.com")) return "Framer";
  if (raw.includes("__next")) return "Next.js";
  return null;
}

export function topLeaks(findings: Finding[], n = 3): Finding[] {
  return findings.filter((f) => !f.pass).slice(0, n);
}
