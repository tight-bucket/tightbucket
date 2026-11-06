import type { Env, Module } from "./env";
import { all, first, logError, run } from "./lib/db";
import { safeJson, sqlIn } from "./lib/util";
import { runAudit } from "./audit/runner";
import { sendTransactional } from "./mail/sequences";
import { bumpUsage, getUsage } from "./lib/usage";
import { addSignal } from "./sources/companies";
import { HttpError } from "./lib/http";
import { canBackground, canInteractive } from "./lib/quota";
import { buildPack } from "./leads/packs";

export async function enqueueJob(env: Env, type: string, payload: Record<string, unknown>, delaySec = 0) {
  await run(env, "INSERT INTO jobs (type, payload_json, run_after) VALUES (?, ?, ?)", type, JSON.stringify(payload), sqlIn(new Date(Date.now() + delaySec * 1000)));
}

/** Jobs that serve paying customers run whenever the full 20% budget allows; prospecting jobs are paced by the governor. */
const CUSTOMER_JOBS = ["monitor", "shopify_monitor", "leads_pack"];

/** Claim + run up to `max` jobs. An audit uses ~15 external subrequests → keep max ≤ 2 (Free: 50 per invocation). */
export async function runJobs(env: Env, max = 2): Promise<{ done: number; failed: number; paused?: string }> {
  const bg = await canBackground(env, { d1w: 40, d1r: 400 });
  const types = bg.ok ? null : (await canInteractive(env, { d1w: 40 })) ? CUSTOMER_JOBS : [];
  if (types && !types.length) return { done: 0, failed: 0, paused: bg.reason };
  const typeFilter = types ? `AND type IN (${types.map(() => "?").join(",")})` : "";
  await run(env, "UPDATE jobs SET status = 'pending' WHERE status = 'running' AND updated_at < datetime('now','-15 minutes')");
  const jobs = await all<any>(env, `UPDATE jobs SET status = 'running', attempts = attempts + 1, updated_at = datetime('now')
    WHERE id IN (SELECT id FROM jobs WHERE status = 'pending' AND run_after <= datetime('now') ${typeFilter} ORDER BY id LIMIT ?) RETURNING *`, ...(types ?? []), max);
  let done = 0, failed = 0;
  for (const j of jobs) {
    try {
      const handler = HANDLERS[j.type];
      if (!handler) throw new HttpError(422, `Unknown job type: ${j.type}`);
      let payload: unknown;
      try { payload = JSON.parse(j.payload_json || "{}"); } catch { throw new HttpError(422, "Job payload is not valid JSON"); }
      await handler(env, payload);
      // Delete on success (one billed write set) instead of marking 'done' and deleting days later (two).
      await run(env, "DELETE FROM jobs WHERE id = ?", j.id);
      done++;
    } catch (e) {
      failed++;
      // 4xx (opted-out site, invalid/private target, quota) won't succeed on retry: fail immediately, and don't spam the error log.
      const permanent = e instanceof HttpError && e.status < 500;
      const retry = !permanent && j.attempts < 3;
      await run(env, `UPDATE jobs SET status = ?, last_error = ?, run_after = datetime('now', ?), updated_at = datetime('now') WHERE id = ?`,
        retry ? "pending" : "failed", String(e).slice(0, 500), `+${j.attempts * 30} minutes`, j.id);
      if (!permanent) await logError(env, `job:${j.type}`, e);
    }
  }
  return { done, failed };
}

const HANDLERS: Record<string, (env: Env, p: any) => Promise<void>> = {
  /** A workspace's weekly Leads pack, PER_RUN leads per run (re-queued until the week's share is in), then one email. */
  async leads_pack(env, p: { ws: number; added?: number; mail?: number }) {
    const ws = Number(p.ws);
    if (!Number.isInteger(ws) || ws <= 0) throw new HttpError(422, "leads_pack without a workspace");
    const r = await buildPack(env, ws);
    const added = (Number(p.added) || 0) + r.added;
    if (r.more) return enqueueJob(env, "leads_pack", { ...p, added });
    if (!p.mail || !added) return;
    const o = await first<{ email: string | null; name: string | null; slug: string; wsname: string }>(env,
      "SELECT m.email, m.name, w.slug, w.name AS wsname FROM workspaces w JOIN members m ON m.id = w.owner_member_id WHERE w.id = ?", ws);
    if (o?.email) await sendTransactional(env, "leads_ready", o.email, { name: (o.name || "").split(/\s+/)[0] || "there", count: added, workspaceName: o.wsname, leadsUrl: `${env.SITE_URL}/app/w/${o.slug}/leads` });
  },

  async audit(env, p: { companyId: number; domain: string; module: Module }) {
    await runAudit(env, { url: p.domain, module: p.module, source: "auto", reuseHours: 24 * 14 }); // prospects get the template summary: no AI spend on cold leads
    // Only queue enrichment that can actually run (each queued job costs ~6 billed row writes).
    if (env.HUNTER_API_KEY && (await getUsage(env, "hunter", "month")) < 24) {
      const c = await first<{ priority: number }>(env, "SELECT priority FROM companies WHERE id = ?", p.companyId);
      if ((c?.priority ?? 0) >= 0.6) await enqueueJob(env, "enrich", { companyId: p.companyId, domain: p.domain });
    }
  },

  async monitor(env, p: { monitorId: number }) {
    // Only monitors of members in good standing (a cancelled/refunded member's monitors are paused by the webhook,
    // but a job queued just before that must not run on their behalf).
    const m = await first<any>(env, `SELECT mo.*, me.email, me.name FROM monitors mo JOIN members me ON me.id = mo.member_id
      WHERE mo.id = ? AND mo.active = 1 AND COALESCE(me.status, 'active') NOT IN ('canceled','cancelled','expired','refunded')`, p.monitorId);
    if (!m) return;
    const prevFails = m.last_slug
      ? new Set(Object.entries(safeJson<Record<string, number>>((await first<{ checks: string }>(env, "SELECT checks FROM audits WHERE slug = ?", m.last_slug))?.checks, {})).filter(([, pass]) => !pass).map(([id]) => id))
      : null;
    const a = await runAudit(env, { url: m.url, module: m.module, source: "monitor", memberId: m.member_id, withLlm: true, llmPriority: "background" });
    await run(env, "UPDATE monitors SET last_score = ?, last_slug = ?, last_run = datetime('now') WHERE id = ?", a.score, a.slug, m.id);
    if (prevFails === null || !m.email) return;
    const newFails = a.findings.filter((f) => !f.pass && !prevFails.has(f.checkId));
    const fixed = [...prevFails].filter((id) => a.findings.some((f) => f.checkId === id && f.pass));
    const delta = a.score - (m.last_score ?? a.score);
    if (Math.abs(delta) < 5 && !newFails.some((f) => f.severity === "high") && !fixed.length) return; // only email on meaningful change
    const changes = [
      ...newFails.map((f) => `NEW: ${f.title} (${f.metric}). Fix: ${f.fix}`),
      ...fixed.map((id) => `FIXED: ${a.findings.find((f) => f.checkId === id)?.title ?? id}`),
    ].join("\n") || "Score moved; see report.";
    await sendTransactional(env, "monitor_alert", m.email, {
      name: m.name || "there", domain: m.domain, prev: m.last_score, score: a.score, direction: delta >= 0 ? "up" : "down",
      changes, reportUrl: `${env.SITE_URL}/r/${a.slug}`,
    }, { memberId: m.member_id });
  },

  /** Shopify app Pro: weekly re-check of the store's primary domain, email the shop owner on meaningful change. */
  async shopify_monitor(env, p: { shop: string }) {
    const s = await first<any>(env, "SELECT * FROM shopify_shops WHERE shop = ? AND plan = 'pro' AND uninstalled_at IS NULL", p.shop);
    if (!s?.domain) return;
    const a = await runAudit(env, { url: s.domain, module: "ecom", source: "shopify", withLlm: true });
    await run(env, "UPDATE shopify_shops SET last_score = ?, last_slug = ?, last_run = datetime('now') WHERE shop = ?", a.score, a.slug, s.shop);
    if (s.last_score == null || !s.email) return;
    const delta = a.score - s.last_score;
    if (Math.abs(delta) < 5) return;
    const top = a.findings.filter((f) => !f.pass).slice(0, 3).map((f) => `- ${f.title} (${f.metric}): ${f.fix}`).join("\n");
    await sendTransactional(env, "monitor_alert", s.email, {
      name: "there", domain: s.domain, prev: s.last_score, score: a.score, direction: delta >= 0 ? "up" : "down",
      changes: top || "Score moved; see the report.", reportUrl: `${env.SITE_URL}/r/${a.slug}`,
    });
  },

  /** Email discovery via Hunter free tier (≈25–50 searches/month) — only for top-priority prospects. */
  async enrich(env, p: { companyId: number; domain: string }) {
    if (!env.HUNTER_API_KEY) return;
    if (await first(env, "SELECT 1 FROM contacts WHERE company_id = ? AND email IS NOT NULL AND IFNULL(email_source, '') != 'site'", p.companyId)) return;
    if ((await getUsage(env, "hunter", "month")) >= 24) return;
    const c = await first<{ priority: number }>(env, "SELECT priority FROM companies WHERE id = ?", p.companyId);
    if ((c?.priority ?? 0) < 0.6) return;
    await bumpUsage(env, "hunter", "month");
    const res = await fetch(`https://api.hunter.io/v2/domain-search?domain=${encodeURIComponent(p.domain)}&type=personal&limit=5&api_key=${encodeURIComponent(env.HUNTER_API_KEY)}`, { signal: AbortSignal.timeout(10000) });
    if (res.status === 401 || res.status === 403) throw new HttpError(422, `hunter ${res.status}: check HUNTER_API_KEY`);
    if (!res.ok) throw new Error(`hunter ${res.status}`);
    const d: any = await res.json().catch(() => ({}));
    const best = (d.data?.emails ?? []).filter((e: any) => (e.confidence ?? 0) >= 80).sort((a: any, b: any) => (b.seniority === "executive" ? 1 : 0) - (a.seniority === "executive" ? 1 : 0))[0];
    if (!best?.value) return;
    await run(env, "INSERT INTO contacts (company_id, name, role, linkedin_url, email, email_source, verified) VALUES (?, ?, ?, ?, ?, 'hunter', ?)",
      p.companyId, [best.first_name, best.last_name].filter(Boolean).join(" ") || null, best.position ?? null, best.linkedin ?? null, String(best.value || "").toLowerCase() || null, best.verification?.status === "valid" ? 1 : 0);
    if (d.data?.pattern) await addSignal(env, p.companyId, "email_pattern", 0.1, d.data.pattern);
  },
};

/** Daily: purge failed jobs older than 30 days (successful jobs are deleted as they finish). */
export async function pruneJobs(env: Env) {
  await run(env, "DELETE FROM jobs WHERE status IN ('failed','done') AND updated_at < datetime('now','-30 days')");
}
