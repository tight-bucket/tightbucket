// The day-7 attachment (owner 2026-11-04): the company's own audit as a PDF, worst finding first.
// Everything in it comes from the stored audit (score, findings, evidence, fixes); nothing is added.
import type { Env } from "../env";
import { first } from "../lib/db";
import { loadAudit } from "../audit/runner";
import { MODULE_LABEL } from "../render/report";
import { BRAND } from "../brand";
import { makePdf } from "./pdf";

export interface Attachment { filename: string; content: Uint8Array; type?: string }

export async function auditPdf(env: Env, slug: string, postal = ""): Promise<Attachment | null> {
  const a = await loadAudit(env, slug);
  if (!a) return null;
  const fails = a.findings.filter((f) => !f.pass);
  const passes = a.findings.filter((f) => f.pass);
  const label = MODULE_LABEL[a.module] || "website check";
  const report = `${env.SITE_URL}/r/${a.slug}`;
  type Section = { heading?: string; paras?: string[]; bullets?: string[] };
  const sections: Section[] = [
    ...(a.summary ? [{ heading: "In one paragraph", paras: [a.summary] }] : []),
    { heading: fails.length ? `What is leaking (${fails.length}), worst first` : "Nothing failing", paras: fails.length ? [] : ["Every check passed on the day it ran."] },
    ...fails.slice(0, 12).map((f, i) => ({ heading: `${i + 1}. ${f.title}`, bullets: [`Measured: ${f.metric}`, `Where: ${f.evidence}`, `The fix: ${f.fix}`] })),
    ...(passes.length ? [{ heading: `Already working (${passes.length})`, bullets: passes.slice(0, 12).map((f) => `${f.title} (${f.metric})`) }] : []),
    { heading: "The live report", paras: [`The same report with the evidence, re-checkable any time, no login: ${report}`, "Forward this PDF to whoever looks after the site; it stands on its own."] },
  ];
  const pdf: Uint8Array = (makePdf as (o: unknown) => Uint8Array)({
    title: `${a.domain}: ${a.score}/100`,
    subtitle: `${label}, checked ${String(a.createdAt || "").slice(0, 10)}. Public pages only, measured the way a visitor's browser sees them.`,
    accent: (BRAND as any).colors?.brand || "#0F766E",
    sections,
    footer: `${BRAND.name}${postal ? " - " + postal : ""}`,
  });
  return { filename: `${a.domain.replace(/[^a-z0-9.-]+/gi, "-")}-${BRAND.name.toLowerCase()}-report.pdf`, content: pdf, type: "application/pdf" };
}

/** Outbox hook: the day-7 cold follow-up (touch step 2) carries the report. For agencies (variant AG*) it carries the
 *  sample pack instead, and so does the reply that answers their yes. */
export async function attachmentsFor(env: Env, m: { class: string; touch_id?: number | null }, postal = ""): Promise<Attachment[]> {
  if ((m.class !== "cold" && m.class !== "reply") || !m.touch_id) return [];
  const t = await first<{ step: number; audit_slug: string | null; variant: string | null; company_id: number }>(env, "SELECT step, audit_slug, variant, company_id FROM touches WHERE id = ?", m.touch_id);
  if (!t) return [];
  if (String(t.variant || "").startsWith("AG")) {
    if (m.class === "cold" && Number(t.step) !== 2) return [];
    const { samplePdf } = await import("../growth/agencies");
    const a = await samplePdf(env, t.company_id, postal);
    return a ? [a] : [];
  }
  if (m.class !== "cold" || Number(t.step) !== 2 || !t.audit_slug) return [];
  const a = await auditPdf(env, t.audit_slug, postal);
  return a ? [a] : [];
}
