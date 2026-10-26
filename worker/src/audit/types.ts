import type { Module } from "../env";

export interface FormField { tag: string; type: string; name: string; required: boolean }
export interface FormFacts { action: string; fields: FormField[] }
export interface LinkFacts { href: string; text: string }

export interface PageFacts {
  url: string;
  finalUrl: string;
  status: number;
  ok: boolean;
  bytes: number;
  truncated: boolean;
  headers: Record<string, string>;
  title: string;
  metaDescription: string;
  viewport: boolean;
  canonical: string;
  lang: string;
  ogImage: boolean;
  h1: string[];
  h2: string[];
  links: LinkFacts[];
  forms: FormFacts[];
  scripts: string[];
  images: { src: string; alt: string | null; loading: string | null }[];
  jsonLd: unknown[];
  jsonLdTypes: string[];
  text: string;            // visible text (collapsed whitespace, capped)
  mailtos: string[];
  rawLower: string;        // lowercased HTML (capped) for vendor/script detection
}

export interface PsiFacts {
  performance: number | null;   // 0-100
  lcpMs: number | null;
  cls: number | null;
  tbtMs: number | null;
  totalBytes: number | null;
  reportUrl: string;
}

export interface DnsFacts {
  spf: string | null;
  dmarc: string | null;
  dmarcPolicy: "none" | "quarantine" | "reject" | null;
  dkimSelectors: string[];
  mx: string[];
}

export type SubpageKind = "pricing" | "signup" | "demo" | "contact" | "cases" | "product";

export interface AuditContext {
  module: Module;
  url: string;
  domain: string;
  page: PageFacts;
  sub: Partial<Record<SubpageKind, PageFacts>>;
  /** Prospect audits only: contact/about page fetched for published addresses (never scored). */
  extra?: PageFacts[];
  psi: PsiFacts | null;
  dns: DnsFacts | null;
}

export type Severity = "high" | "med" | "low";

export interface CheckResult {
  pass: boolean;
  metric: string;     // the measured value, e.g. "38/100" or "11 fields"
  evidence: string;   // where/how it was measured (shown in report)
  fix: string;        // plain-English fix
  severity?: Severity; // override default severity
}

export interface Check {
  id: string;
  title: string;
  modules: Module[] | "all";
  weight: number;
  severity: Severity;
  /** Return null when the check is not applicable / data missing (excluded from score). */
  run(ctx: AuditContext): CheckResult | null;
}

export interface Finding extends CheckResult {
  checkId: string;
  title: string;
  severity: Severity;
  weight: number;
}

export interface AuditResult {
  module: Module;
  url: string;
  domain: string;
  score: number;
  findings: Finding[];
  checksVersion: string;
  facts: Record<string, unknown>;
}
