import type { Env, Module } from "../env";
import { MODULES } from "../env";
import { all, first, run } from "../lib/db";
import { HttpError } from "../lib/http";
import { randomId } from "../lib/crypto";
import { domainOf, emailOnDomain, normalizeUrl, safeJson } from "../lib/util";
import { generate } from "../llm";
import { discoverSubpages } from "./discover";
import { emailAuth } from "./dns";
import { fetchPage } from "./fetchPage";
import { runPsi } from "./psi";
import { evaluate, topLeaks } from "./registry";
import type { AuditContext, AuditResult, Finding, PageFacts, SubpageKind } from "./types";
import { isBotOptedOut } from "../lib/privacy";

export interface RunOptions {
  url: string;
  module: Module;
  source: "instant" | "auto" | "compare" | "member" | "api" | "monitor" | "manual" | "shopify";
  memberId?: number | null;
  withLlm?: boolean;
  reuseHours?: number;     // return a recent audit of the same domain+module instead of re-running
  skipPsi?: boolean;
}

export interface StoredAudit extends AuditResult {
  id: number;
  slug: string;
  summary: string;
  createdAt: string;
  memberId: number | null;
  source: string;
}

/** Collect facts (network) → evaluate (pure) → persist. */
export async function collect(env: Env, url: URL, module: Module, skipPsi = false): Promise<AuditContext> {
  const domain = domainOf(url);
  if (await isBotOptedOut(env, domain)) throw new HttpError(403, "This site's owner has opted out of automated audits.");
  let page: PageFacts;
  try {
    page = await fetchPage(env, url.toString());
  } catch (e) {
    if (e instanceof HttpError) throw e; // already user-facing (e.g. redirect to a private address)
    const timeout = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    const reason = timeout ? "it took too long to respond" : e instanceof Error && e.message ? e.message.slice(0, 120) : "connection failed";
    throw new HttpError(422, `We couldn't load ${domain}: ${reason}. Is the site up and public?`);
  }
  if (!page.ok && page.text.length < 200) throw new HttpError(422, `${domain} returned HTTP ${page.status}. Is the site public?`);
  if (page.status === 403 && /cloudflare|captcha|access denied/i.test(page.text)) {
    throw new HttpError(422, `${domain} blocks automated checks (bot protection). Try a specific page URL or contact us.`);
  }

  const wanted = discoverSubpages(page, domain, module);
  const [psi, dns, ...subs] = await Promise.all([
    skipPsi ? Promise.resolve(null) : runPsi(env, page.finalUrl),
    emailAuth(domain),
    ...Object.values(wanted).map((u) => fetchPage(env, u!, 8000).catch(() => null)),
  ]);
  const sub: Partial<Record<SubpageKind, PageFacts>> = {};
  Object.keys(wanted).forEach((k, i) => { const p = subs[i] as PageFacts | null; if (p?.ok) sub[k as SubpageKind] = p; });

  return { module, url: page.finalUrl, domain, page, sub, psi, dns };
}

export function templateSummary(r: Pick<AuditResult, "score" | "findings" | "domain">): string {
  const leaks = topLeaks(r.findings as Finding[], 3);
  if (!leaks.length) return `${r.domain} scored ${r.score}/100 with no major leaks on the checks we run. Re-check monthly to catch regressions.`;
  return `${r.domain} scored ${r.score}/100. Biggest leaks: ${leaks.map((l) => `${l.title.toLowerCase()} (${l.metric})`).join("; ")}. Fix the first one this week; it's usually the cheapest win.`;
}

export async function llmSummary(env: Env, r: AuditResult): Promise<string> {
  const facts = r.findings.slice(0, 10).map((f) => `- [${f.pass ? "PASS" : "FAIL"} ${f.severity}] ${f.title}: ${f.metric}`).join("\n");
  const out = await generate(env, {
    system: "You write 2-3 sentence plain-English summaries of website audits for busy owners. Use ONLY the facts given. No hype, no invented numbers, no greetings. Mention the single most valuable fix first.",
    prompt: `Site: ${r.domain} (${r.module})\nScore: ${r.score}/100\nFindings:\n${facts}`,
    maxTokens: 160,
  });
  return out && out.length > 40 && out.length < 800 ? out : templateSummary(r);
}

export const makeSlug = (domain: string) => `${domain.replace(/[^a-z0-9]+/gi, "-").slice(0, 40)}-${randomId(6)}`;

export async function runAudit(env: Env, o: RunOptions): Promise<StoredAudit> {
  if (!MODULES.includes(o.module)) throw new HttpError(400, "Unknown audit type");
  const url = normalizeUrl(o.url); // HttpError(400) with a readable message
  const domain = domainOf(url);

  if (o.reuseHours) {
    // Anonymous callers reuse anonymous audits; a member only reuses their OWN audits (so it lands in their
    // dashboard and carries their white-label branding), never someone else's or an anonymous one.
    const owner = o.memberId ? "member_id = ?" : "member_id IS NULL";
    const recent = await first<{ slug: string }>(env,
      `SELECT slug FROM audits WHERE domain = ? AND module = ? AND created_at > datetime('now', ?) AND ${owner} ORDER BY id DESC LIMIT 1`,
      ...[domain, o.module, `-${o.reuseHours} hours`, ...(o.memberId ? [o.memberId] : [])]);
    if (recent) { const a = await loadAudit(env, recent.slug); if (a) return a; }
  }

  const ctx = await collect(env, url, o.module, o.skipPsi);
  const result = evaluate(ctx);
  const summary = o.withLlm ? await llmSummary(env, result) : templateSummary(result);
  return persistAudit(env, result, { ...o, summary, mailtos: ctx.page.mailtos });
}

export async function persistAudit(env: Env, r: AuditResult, o: RunOptions & { summary: string; mailtos?: string[] }): Promise<StoredAudit> {
  const company = await first<{ id: number }>(env,
    `INSERT INTO companies (domain, name, audience, source) VALUES (?, ?, ?, ?)
     ON CONFLICT(domain) DO UPDATE SET updated_at = datetime('now'), audience = COALESCE(companies.audience, excluded.audience)
     RETURNING id`,
    r.domain, (r.facts.title as string | undefined)?.slice(0, 80) ?? null, r.module, o.source);
  const slug = makeSlug(r.domain);
  const audit = await first<{ id: number; created_at: string }>(env,
    `INSERT INTO audits (slug, company_id, domain, url, module, score, checks_version, facts_json, summary, source, member_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id, created_at`,
    slug, company?.id ?? null, r.domain, r.url, r.module, r.score, r.checksVersion, JSON.stringify(r.facts), o.summary, o.source, o.memberId ?? null);
  if (!audit) throw new Error("audit insert failed");

  const stmts = r.findings.map((f) =>
    env.DB.prepare("INSERT INTO findings (audit_id, check_id, title, pass, severity, metric, evidence, fix) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(audit.id, f.checkId, f.title, f.pass ? 1 : 0, f.severity, f.metric.slice(0, 300), f.evidence.slice(0, 600), f.fix.slice(0, 600)));

  // Signals derived from the audit feed outbound scoring (score.ts).
  if (company) {
    const psi = r.facts.psi as { performance: number | null } | null;
    const dns = r.facts.dns as { dmarcPolicy: string | null } | null;
    const sig = (type: string, strength: number, detail: string) =>
      env.DB.prepare("INSERT OR IGNORE INTO signals (company_id, type, strength, detail, evidence_url) VALUES (?, ?, ?, ?, ?)")
        .bind(company.id, type, strength, detail, `${env.SITE_URL}/r/${slug}`);
    if (psi?.performance != null && psi.performance < 40) stmts.push(sig("slow_mobile", 0.6, `psi:${psi.performance}`));
    if (dns && !dns.dmarcPolicy) stmts.push(sig("no_dmarc", 0.5, "no_dmarc"));
    for (const raw of (o.mailtos ?? []).slice(0, 2)) {
      const email = String(raw).trim().toLowerCase();
      if (!emailOnDomain(email, r.domain)) continue; // a@box.com must not count as a contact for x.com
      stmts.push(env.DB.prepare(
        "INSERT INTO contacts (company_id, email, email_source) SELECT ?, ?, 'site' WHERE NOT EXISTS (SELECT 1 FROM contacts WHERE lower(email) = ?)"
      ).bind(company.id, email, email));
    }
  }
  if (stmts.length) await env.DB.batch(stmts);

  return { ...r, id: audit.id, slug, summary: o.summary, createdAt: audit.created_at, memberId: o.memberId ?? null, source: o.source };
}

export async function loadAudit(env: Env, slug: string): Promise<StoredAudit | null> {
  const a = await first<any>(env, "SELECT * FROM audits WHERE slug = ?", slug);
  if (!a) return null;
  const rows = await all<any>(env, "SELECT * FROM findings WHERE audit_id = ? ORDER BY pass ASC, CASE severity WHEN 'high' THEN 0 WHEN 'med' THEN 1 ELSE 2 END, id", a.id);
  return {
    id: a.id, slug: a.slug, module: a.module, url: a.url, domain: a.domain, score: a.score,
    checksVersion: a.checks_version, facts: safeJson<Record<string, unknown>>(a.facts_json, {}), summary: a.summary || "",
    createdAt: a.created_at, memberId: a.member_id, source: a.source,
    findings: rows.map((f) => ({ checkId: f.check_id, title: f.title, pass: !!f.pass, severity: f.severity, metric: f.metric, evidence: f.evidence, fix: f.fix, weight: 0 })),
  };
}

export async function markOpened(env: Env, slug: string) {
  await run(env, "UPDATE audits SET open_count = open_count + 1, opened_at = COALESCE(opened_at, datetime('now')) WHERE slug = ?", slug);
}
