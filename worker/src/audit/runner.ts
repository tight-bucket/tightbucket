import type { Env, Module } from "../env";
import { MODULES } from "../env";
import { batch, first, run } from "../lib/db";
import { checksMap, packFindings, reportOrder, unpackFindings } from "./store";
import { canInteractive } from "../lib/quota";
import { HttpError } from "../lib/http";
import { randomId } from "../lib/crypto";
import { domainOf, emailOnDomain, normalizeUrl, safeJson } from "../lib/util";
import { generate } from "../llm";
import { discoverSubpages, sameSite } from "./discover";
import { emailAuth, orgDomain } from "./dns";
import { fetchPage, type FetchOptions } from "./fetchPage";
import { phraseFor } from "../leakPhrase";
import { emailsInPage, NO_SOLICIT, pickContacts, type FoundEmail } from "./contacts";
import { runPsi } from "./psi";
import { evaluate, topLeaks } from "./registry";
import type { AuditContext, AuditResult, Finding, PageFacts, SubpageKind } from "./types";
import { isBotOptedOut } from "../lib/privacy";

export interface RunOptions {
  url: string;
  module: Module;
  source: "instant" | "auto" | "compare" | "member" | "api" | "monitor" | "manual" | "shopify" | "widget";
  memberId?: number | null;
  withLlm?: boolean;
  llmPriority?: "interactive" | "background"; // background LLM use is paced to half the AI budget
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
/** fetchOpts: the Worker uses the defaults (CPU-capped); the Actions harvest passes larger caps to read whole pages. */
export async function collect(env: Env, url: URL, module: Module, skipPsi = false, findContacts = false, fetchOpts: FetchOptions = {}): Promise<AuditContext> {
  const domain = domainOf(url);
  if (await isBotOptedOut(env, domain)) throw new HttpError(403, "This site's owner has opted out of automated audits.");
  let page: PageFacts;
  try {
    page = await fetchPage(env, url.toString(), fetchOpts);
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
  // Prospects: also read the contact/about page for published addresses (one extra fetch, not scored).
  const contactUrl = findContacts && !wanted.contact ? contactPageUrl(page, domain) : null;
  const [psi, dns, extraPage, ...subs] = await Promise.all([
    skipPsi ? Promise.resolve(null) : runPsi(env, page.finalUrl),
    emailAuth(orgDomain(domain)), // mail comes from the brand's domain, not a shop. subdomain
    contactUrl ? fetchPage(env, contactUrl, { ...fetchOpts, timeoutMs: 8000 }).catch(() => null) : Promise.resolve(null),
    ...Object.values(wanted).map((u) => fetchPage(env, u!, { ...fetchOpts, timeoutMs: 8000 }).catch(() => null)),
  ]);
  const sub: Partial<Record<SubpageKind, PageFacts>> = {};
  // A subpage that redirected back to the homepage is NOT that subpage. Keeping it meant every check that looks
  // at the product/pricing page silently examined the homepage twice and then reported the page's absence as a
  // defect on the prospect's site - e.g. "no clear Add-to-Cart" for a store whose product page we never opened.
  // A prospect reads that once and you are a spammer, so drop it and let the checks stay silent instead.
  const pageKey = (u: string) => { try { const x = new URL(u); return `${x.hostname.replace(/^www\./, "")}${x.pathname.replace(/\/+$/, "")}`; } catch { return u; } };
  const homeKey = pageKey(page.finalUrl);
  Object.keys(wanted).forEach((k, i) => {
    const p = subs[i] as PageFacts | null;
    if (p?.ok && pageKey(p.finalUrl) !== homeKey) sub[k as SubpageKind] = p;
  });
  const extra = extraPage && (extraPage as PageFacts).ok ? [extraPage as PageFacts] : [];

  return { module, url: page.finalUrl, domain, page, sub, extra, psi, dns };
}

function contactPageUrl(page: PageFacts, domain: string): string | null {
  const hit = page.links.find((l) => {
    if (!l.href || !sameSite(l.href, domain) || l.href.split("#")[0] === page.finalUrl) return false;
    try { return /\/(contact|contact-us|about|about-us|team|impressum|get-in-touch)\b/i.test(new URL(l.href).pathname) || /\b(contact( us)?|about( us)?|get in touch|our team)\b/i.test(l.text); }
    catch { return false; }
  });
  return hit ? hit.href.split("#")[0] : null;
}

/** Published addresses found across the audited pages, best first (see audit/contacts.ts). */
export function contactsFrom(ctx: AuditContext): FoundEmail[] {
  const pages = [ctx.page, ctx.sub.contact, ...(ctx.extra ?? [])].filter((p): p is PageFacts => !!p)
    .map((p) => ({ url: p.finalUrl, emails: emailsInPage(p), noSolicit: NO_SOLICIT.test(p.text) }));
  return pickContacts(pages, ctx.domain);
}

const uncheckedOf = (r: { facts?: Record<string, unknown> }) => ((r.facts?.unchecked as string[] | undefined) ?? []).length;

export function templateSummary(r: Pick<AuditResult, "score" | "findings" | "domain"> & { facts?: Record<string, unknown> }): string {
  const leaks = topLeaks(r.findings as Finding[], 3);
  const n = uncheckedOf(r);
  if (!leaks.length && n) return `${r.domain} scored ${r.score}/100: no leaks in the ${r.findings.length} checks we could run. ${n} more couldn't run, mostly because the page is longer than we read in one pass, so we don't guess about them.`;
  if (!leaks.length) return `${r.domain} scored ${r.score}/100 with no major leaks on the checks we run. Re-check monthly to catch regressions.`;
  return `${r.domain} scored ${r.score}/100. Biggest leaks: ${leaks.map((l) => { const p = phraseFor(l, ""); return `${p.leak}${p.metricText}`; }).join("; ")}. Fix the first one this week; it's usually the cheapest win.`;
}

export async function llmSummary(env: Env, r: AuditResult, priority: "interactive" | "background" = "interactive"): Promise<string> {
  const facts = r.findings.slice(0, 10).map((f) => `- [${f.pass ? "PASS" : "FAIL"} ${f.severity}] ${f.title}: ${f.metric}`).join("\n");
  const out = await generate(env, {
    system: "You write 2-3 sentence plain-English summaries of website audits for busy owners. Use ONLY the facts given. No hype, no invented numbers, no greetings. Mention the single most valuable fix first, and only ever recommend fixing a FAIL. If there is no FAIL, say no leaks were found in the checks that ran and, if some could not run, say how many.",
    prompt: `Site: ${r.domain} (${r.module})\nScore: ${r.score}/100\nFindings:\n${facts}${uncheckedOf(r) ? `\nChecks that could not run (page longer than we read, or a lookup failed): ${uncheckedOf(r)}` : ""}`,
    maxTokens: 160,
    priority,
  });
  return out && out.length > 40 && out.length < 800 ? out : templateSummary(r);
}

export const makeSlug = (domain: string) => `${domain.replace(/[^a-z0-9]+/gi, "-").slice(0, 40)}-${randomId(6)}`;

export async function runAudit(env: Env, o: RunOptions): Promise<StoredAudit> {
  if (!MODULES.includes(o.module)) throw new HttpError(400, "Unknown audit type");
  const url = normalizeUrl(o.url); // HttpError(400) with a readable message
  const domain = domainOf(url);

  // Quota governor: once today's 20% budget is spent, anonymous audits fall back to any recent report of the same site
  // (30 days) instead of spending more. Members, monitors and the API are paying/plan-capped and always run.
  let reuseOnly = false;
  if ((o.source === "instant" || o.source === "compare") && !(await canInteractive(env, { d1w: 20, d1r: 200 }))) {
    o = { ...o, reuseHours: 24 * 30, withLlm: false };
    reuseOnly = true;
  }

  if (o.reuseHours) {
    // Anonymous callers reuse anonymous audits; a member only reuses their OWN audits (so it lands in their
    // dashboard and carries their white-label branding), never someone else's or an anonymous one.
    const owner = o.memberId ? "member_id = ?" : "member_id IS NULL";
    const recent = await first<{ slug: string }>(env,
      `SELECT slug FROM audits WHERE domain = ? AND module = ? AND created_at > datetime('now', ?) AND ${owner} ORDER BY id DESC LIMIT 1`,
      ...[domain, o.module, `-${o.reuseHours} hours`, ...(o.memberId ? [o.memberId] : [])]);
    if (recent) { const a = await loadAudit(env, recent.slug); if (a) return a; }
  }
  if (reuseOnly) throw new HttpError(503, "Free audits are at today's capacity. Please try again after 00:00 UTC (or sign in on Whop: members aren't limited).");

  const ctx = await collect(env, url, o.module, o.skipPsi, o.source === "auto" || o.source === "manual");
  const result = evaluate(ctx);
  const summary = o.withLlm ? await llmSummary(env, result, o.llmPriority) : templateSummary(result);
  return persistAudit(env, result, { ...o, summary, contacts: contactsFrom(ctx) });
}

export async function persistAudit(env: Env, r: AuditResult, o: RunOptions & { summary: string; contacts?: FoundEmail[] }): Promise<StoredAudit> {
  const company = await first<{ id: number }>(env,
    `INSERT INTO companies (domain, name, audience, source) VALUES (?, ?, ?, ?)
     ON CONFLICT(domain) DO UPDATE SET updated_at = datetime('now'), audience = COALESCE(companies.audience, excluded.audience)
     RETURNING id`,
    r.domain, (r.facts.title as string | undefined)?.slice(0, 80) ?? null, r.module, o.source);
  const slug = makeSlug(r.domain);
  // Findings are stored on the audit row (see audit/store.ts): one billed row instead of ~115.
  const audit = await first<{ id: number; created_at: string }>(env,
    `INSERT INTO audits (slug, company_id, domain, url, module, score, checks_version, facts_json, summary, source, member_id, findings_z, checks)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id, created_at`,
    slug, company?.id ?? null, r.domain, r.url, r.module, r.score, r.checksVersion, JSON.stringify(r.facts), o.summary, o.source, o.memberId ?? null,
    await packFindings(r.findings), checksMap(r.findings));
  if (!audit) throw new Error("audit insert failed");

  // Signals derived from the audit feed outbound scoring (score.ts).
  const stmts: [string, ...unknown[]][] = [];
  // A widget audit is the agency's lead: it must never feed TightBucket's own prospecting (signals/contacts).
  if (company && o.source !== "widget") {
    const psi = r.facts.psi as { performance: number | null } | null;
    const dns = r.facts.dns as { dmarc?: boolean; dmarcPolicy: string | null; failed?: string[] } | null;
    const sig = (type: string, strength: number, detail: string): [string, ...unknown[]] =>
      ["INSERT OR IGNORE INTO signals (company_id, type, strength, detail, evidence_url) VALUES (?, ?, ?, ?, ?)", company.id, type, strength, detail, `${env.SITE_URL}/r/${slug}`];
    if (psi?.performance != null && psi.performance < 40) stmts.push(sig("slow_mobile", 0.6, `psi:${psi.performance}`));
    // "no_dmarc" means no record at all, seen by a lookup that worked (not p=none, not a DNS timeout).
    if (dns && dns.dmarc === false && !dns.failed?.includes("dmarc")) stmts.push(sig("no_dmarc", 0.5, "no_dmarc"));
    const dnsMx = (r.facts.dns as { mx?: string[] } | null)?.mx;
    for (const c of (o.contacts ?? []).slice(0, 2)) {
      const email = c.email.trim().toLowerCase();
      // An on-domain address on a domain without MX records would bounce: skip it (bounces hurt every lane).
      if (emailOnDomain(email, r.domain) && Array.isArray(dnsMx) && dnsMx.length === 0) continue;
      // lower(email) is backed by the expression index idx_contacts_email_lc (migration 0005), so no table scan.
      stmts.push(["INSERT INTO contacts (company_id, email, email_source, source_url, quality) SELECT ?, ?, 'site', ?, ? WHERE NOT EXISTS (SELECT 1 FROM contacts WHERE lower(email) = ?)",
        company.id, email, c.url.slice(0, 300), c.quality, email]);
    }
  }
  await batch(env, stmts);

  return { ...r, id: audit.id, slug, summary: o.summary, createdAt: audit.created_at, memberId: o.memberId ?? null, source: o.source };
}

export async function loadAudit(env: Env, slug: string): Promise<StoredAudit | null> {
  const a = await first<any>(env, "SELECT * FROM audits WHERE slug = ?", slug);
  if (!a) return null;
  return {
    id: a.id, slug: a.slug, module: a.module, url: a.url, domain: a.domain, score: a.score,
    checksVersion: a.checks_version, facts: safeJson<Record<string, unknown>>(a.facts_json, {}), summary: a.summary || "",
    createdAt: a.created_at, memberId: a.member_id, source: a.source,
    findings: reportOrder(await unpackFindings(a.findings_z)),
  };
}

export async function markOpened(env: Env, slug: string) {
  // Capped so a crawler hammering one report can't turn page views into thousands of billed writes.
  await run(env, "UPDATE audits SET open_count = open_count + 1, opened_at = COALESCE(opened_at, datetime('now')) WHERE slug = ? AND open_count < 500", slug);
}
