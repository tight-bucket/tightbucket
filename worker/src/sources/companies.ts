import type { Env, Module } from "../env";
import { first, run } from "../lib/db";

export async function upsertCompany(env: Env, domain: string, o: { name?: string | null; audience?: Module | null; source: string }) {
  const d = domain.toLowerCase().replace(/^www\./, "");
  const r = await first<{ id: number }>(env,
    `INSERT INTO companies (domain, name, audience, source) VALUES (?, ?, ?, ?)
     ON CONFLICT(domain) DO UPDATE SET name = COALESCE(companies.name, excluded.name), audience = COALESCE(companies.audience, excluded.audience), updated_at = datetime('now')
     RETURNING id`, d, o.name ?? null, o.audience ?? null, o.source);
  return r!.id;
}

export async function addSignal(env: Env, companyId: number, type: string, strength: number, detail: string, evidenceUrl?: string) {
  await run(env, "INSERT OR IGNORE INTO signals (company_id, type, strength, detail, evidence_url) VALUES (?, ?, ?, ?, ?)", companyId, type, strength, detail.slice(0, 200), evidenceUrl ?? null);
}

/** Domains that are never prospects (platforms, publishers, socials). */
export const NOT_PROSPECTS = /(^|\.)(github\.com|gitlab\.com|youtube\.com|twitter\.com|x\.com|linkedin\.com|medium\.com|substack\.com|google\.com|apple\.com|reddit\.com|ycombinator\.com|wikipedia\.org|techcrunch\.com|producthunt\.com|notion\.site|vercel\.app|netlify\.app|herokuapp\.com|itch\.io|arxiv\.org)$/i;
