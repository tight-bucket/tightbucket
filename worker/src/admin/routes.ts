import type { Env, Module } from "../env";
import { MODULES } from "../env";
import { all, first, getSetting, run, setSetting } from "../lib/db";
import { HttpError, json, readJson, Router } from "../lib/http";
import { domainOf, normalizeUrl } from "../lib/util";
import { requireAdmin } from "./access";
import { assertSameOrigin } from "../lib/security";
import { addBotOptout, deleteDataFor } from "../lib/privacy";
import { googleStart } from "../mail/oauth";
import { linkedinStart, postToLinkedIn } from "../social/linkedin";
import { inboxQueue } from "../mail/triage";
import { sentLast24h } from "../mail/budget";
import { todaysTouches, buildDailyQueue } from "../outreach";
import { evaluateGates, variantStats } from "../experiments";
import { runAudit } from "../audit/runner";
import { upsertCompany } from "../sources/companies";
import { enqueue } from "../mail/outbox";

/** Cockpit API (/admin/api/*). Static cockpit UI is served from /admin/ (apps/cockpit → dist/admin). */
const r = new Router<Env>();
const SETTABLE = new Set(["kill_email", "kill_cold", "postal_address", "linkedin_daily_cap", "paused_sources"]);

r.get("/admin/api/today", async (_q, env) => {
  const [touches, inbox, community, content, gates] = await Promise.all([
    todaysTouches(env), inboxQueue(env),
    all(env, "SELECT * FROM community_items WHERE status = 'new' ORDER BY id DESC LIMIT 20"),
    all(env, "SELECT * FROM content_items WHERE status IN ('draft','failed') ORDER BY id DESC LIMIT 20"),
    evaluateGates(env),
  ]);
  const kpi = await first(env, `SELECT
    (SELECT COUNT(*) FROM audits WHERE created_at > datetime('now','-1 day')) AS audits24h,
    (SELECT COUNT(*) FROM audits WHERE source = 'instant' AND created_at > datetime('now','-7 days')) AS instant7d,
    (SELECT COUNT(*) FROM members WHERE created_at > datetime('now','-7 days')) AS members7d,
    (SELECT COUNT(*) FROM members WHERE plan IN ('pro','agency') AND status = 'active') AS paying,
    (SELECT COALESCE(SUM(amount_cents),0) FROM payments WHERE status = 'succeeded' AND created_at > datetime('now','-30 days')) AS revenue30d_cents,
    (SELECT COUNT(*) FROM shares WHERE created_at > datetime('now','-7 days')) AS shares7d,
    (SELECT COUNT(*) FROM compares WHERE created_at > datetime('now','-7 days')) AS compares7d`);
  return json({ kpi, touches, inbox, community, content, gates });
});

r.post("/admin/api/touches/:id", async (q, env, _c, p) => {
  const b = await readJson<{ status: string; contactName?: string; linkedinUrl?: string }>(q);
  if (!["sent", "accepted", "replied", "positive", "skipped"].includes(b.status)) throw new HttpError(400, "bad status");
  await run(env, "UPDATE touches SET status = ?, sent_at = CASE WHEN ? = 'sent' THEN datetime('now') ELSE sent_at END WHERE id = ?", b.status, b.status, Number(p.id));
  if (b.linkedinUrl || b.contactName) {
    const t = await first<{ company_id: number }>(env, "SELECT company_id FROM touches WHERE id = ?", Number(p.id));
    if (t) {
      const c = await first<{ id: number }>(env, "INSERT INTO contacts (company_id, name, linkedin_url, email_source) VALUES (?, ?, ?, 'manual') RETURNING id", t.company_id, b.contactName ?? null, b.linkedinUrl ?? null);
      await run(env, "UPDATE touches SET contact_id = ? WHERE id = ?", c?.id ?? null, Number(p.id));
    }
  }
  return json({ ok: true });
});

r.post("/admin/api/contacts", async (q, env) => {
  const b = await readJson<{ domain: string; name?: string; role?: string; email?: string; linkedinUrl?: string; kind?: string; audience?: Module }>(q);
  const cid = await upsertCompany(env, domainOf(normalizeUrl(b.domain)), { audience: b.audience ?? null, source: "manual" });
  await run(env, "INSERT INTO contacts (company_id, kind, name, role, email, linkedin_url, email_source, verified) VALUES (?, ?, ?, ?, ?, ?, 'manual', ?)",
    cid, b.kind === "partner" ? "partner" : "buyer", b.name ?? null, b.role ?? null, b.email?.toLowerCase() ?? null, b.linkedinUrl ?? null, b.email ? 1 : 0);
  return json({ ok: true, companyId: cid });
});

r.get("/admin/api/inbox", async (_q, env) => json(await inboxQueue(env)));
r.post("/admin/api/inbox/:id", async (q, env, _c, p) => {
  const b = await readJson<{ status: string; reply?: string }>(q);
  const t = await first<any>(env, "SELECT * FROM email_threads WHERE id = ?", Number(p.id));
  if (!t) throw new HttpError(404, "not found");
  if (b.reply) { // send from the cockpit instead of Gmail drafts
    await enqueue(env, { to: t.from_email, subject: t.subject?.startsWith("Re:") ? t.subject : `Re: ${t.subject}`, text: b.reply, cls: "reply", threadId: t.gmail_thread_id, inReplyTo: t.rfc_message_id, references: t.rfc_message_id, contactId: t.contact_id });
  }
  await run(env, "UPDATE email_threads SET status = ? WHERE id = ?", b.reply ? "sent" : b.status || "skipped", t.id);
  return json({ ok: true });
});

r.post("/admin/api/community/:id", async (q, env, _c, p) => {
  const b = await readJson<{ status: string }>(q);
  await run(env, "UPDATE community_items SET status = ? WHERE id = ?", b.status === "answered" ? "answered" : "skipped", Number(p.id));
  return json({ ok: true });
});

r.get("/admin/api/content", async (_q, env) => json(await all(env, "SELECT * FROM content_items ORDER BY id DESC LIMIT 100")));
r.post("/admin/api/content", async (q, env) => {
  const b = await readJson<{ channel: string; body: string; scheduledFor?: string }>(q);
  await run(env, "INSERT INTO content_items (channel, body, status, scheduled_for) VALUES (?, ?, ?, ?)", b.channel, b.body, b.scheduledFor ? "scheduled" : "draft", b.scheduledFor ?? null);
  return json({ ok: true });
});
r.post("/admin/api/content/:id", async (q, env, _c, p) => {
  const b = await readJson<{ status?: string; body?: string; scheduledFor?: string; postNow?: boolean }>(q);
  if (b.postNow) {
    const c = await first<any>(env, "SELECT * FROM content_items WHERE id = ?", Number(p.id));
    const ref = await postToLinkedIn(env, b.body ?? c.body);
    await run(env, "UPDATE content_items SET status = 'posted', posted_ref = ?, body = ? WHERE id = ?", ref, b.body ?? c.body, Number(p.id));
    return json({ ok: true, ref });
  }
  await run(env, "UPDATE content_items SET status = COALESCE(?, status), body = COALESCE(?, body), scheduled_for = COALESCE(?, scheduled_for) WHERE id = ?",
    b.status ?? (b.scheduledFor ? "scheduled" : null), b.body ?? null, b.scheduledFor ?? null, Number(p.id));
  return json({ ok: true });
});

r.get("/admin/api/gates", async (_q, env) => json({ gates: await evaluateGates(env), variants: await variantStats(env) }));

r.get("/admin/api/health", async (_q, env) => {
  const settings = Object.fromEntries((await all<{ key: string; value: string }>(env,
    "SELECT key, value FROM settings WHERE key IN ('google_status','google_email','google_scopes','linkedin_expires','kill_email','kill_cold','postal_address','linkedin_daily_cap','last_cron_10','last_cron_daily')")).map((r) => [r.key, r.value]));
  return json({
    settings,
    email: { sent24h: await sentLast24h(env), cold24h: await sentLast24h(env, ["cold"]), cap: Number(env.EMAIL_DAILY_CAP) },
    outbox: await all(env, "SELECT status, class, COUNT(*) AS n FROM outbox GROUP BY status, class"),
    jobs: await all(env, "SELECT type, status, COUNT(*) AS n FROM jobs GROUP BY type, status"),
    errors: await all(env, "SELECT * FROM errors ORDER BY id DESC LIMIT 25"),
    webhooks: await all(env, "SELECT webhook_id, type, received_at, processed_at, error FROM events ORDER BY id DESC LIMIT 10"),
    devMode: env.DEV_MODE === "true",
  });
});

r.post("/admin/api/settings", async (q, env) => {
  const b = await readJson<{ key: string; value: string }>(q);
  if (!SETTABLE.has(b.key)) throw new HttpError(400, "not settable");
  await setSetting(env, b.key, String(b.value));
  return json({ ok: true });
});

/** Seed ATS boards: lines of "provider,slug,domain[,Company Name]". */
r.post("/admin/api/seeds/ats", async (q, env) => {
  const b = await readJson<{ lines: string }>(q);
  let n = 0;
  for (const line of (b.lines || "").split(/\r?\n/)) {
    const [provider, slug, domain, ...name] = line.split(",").map((s) => s.trim());
    if (!["greenhouse", "lever", "ashby"].includes(provider) || !slug || !domain) continue;
    await run(env, "INSERT OR IGNORE INTO ats_boards (provider, slug, domain, company_name) VALUES (?, ?, ?, ?)", provider, slug, domain.toLowerCase(), name.join(",") || null);
    n++;
  }
  return json({ ok: true, added: n });
});

/** Seed companies directly: lines of "domain,audience[,name]". */
r.post("/admin/api/seeds/companies", async (q, env) => {
  const b = await readJson<{ lines: string }>(q);
  let n = 0;
  for (const line of (b.lines || "").split(/\r?\n/)) {
    const [domain, audience, ...name] = line.split(",").map((s) => s.trim());
    if (!domain || !MODULES.includes(audience as Module)) continue;
    try { await upsertCompany(env, domainOf(normalizeUrl(domain)), { audience: audience as Module, name: name.join(",") || null, source: "manual" }); n++; } catch { /* skip bad */ }
  }
  return json({ ok: true, added: n });
});

r.post("/admin/api/audit", async (q, env) => {
  const b = await readJson<{ url: string; module: Module }>(q);
  const a = await runAudit(env, { url: b.url, module: MODULES.includes(b.module) ? b.module : "saas", source: "manual", withLlm: true });
  return json({ slug: a.slug, score: a.score, url: `${env.SITE_URL}/r/${a.slug}` });
});

r.post("/admin/api/queue/build", async (_q, env) => json(await buildDailyQueue(env)));

r.get("/admin/api/pages", async (_q, env) => json(await all(env, "SELECT id, type, slug, title, status FROM pages ORDER BY id DESC LIMIT 50")));
r.post("/admin/api/pages/:id", async (q, env, _c, p) => {
  const b = await readJson<{ status: "published" | "draft" }>(q);
  await run(env, "UPDATE pages SET status = ?, published_at = CASE WHEN ? = 'published' THEN datetime('now') ELSE published_at END WHERE id = ?", b.status, b.status, Number(p.id));
  return json({ ok: true });
});

r.get("/admin/api/partners", async (_q, env) => json(await all(env, "SELECT * FROM partners ORDER BY id DESC LIMIT 100")));
r.post("/admin/api/partners", async (q, env) => {
  const b = await readJson<{ type: string; name: string; url: string; terms?: string; status?: string }>(q);
  await run(env, "INSERT INTO partners (type, name, url, terms, status) VALUES (?, ?, ?, ?, ?)", b.type, b.name, b.url, b.terms ?? null, b.status ?? "prospect");
  return json({ ok: true });
});

// Privacy requests that arrive by email (bot opt-outs promised within 2 business days; deletions within 30 days).
r.get("/admin/api/privacy", async (_q, env) => json({
  botOptouts: await all(env, "SELECT domain, source, created_at FROM bot_optouts ORDER BY created_at DESC LIMIT 100"),
  deletions: await all(env, "SELECT id, rows_deleted, created_at FROM deletion_requests ORDER BY id DESC LIMIT 50"),
}));
r.post("/admin/api/privacy/bot-optout", async (q, env) => {
  const b = await readJson<{ domain: string }>(q);
  return json({ ok: true, domain: await addBotOptout(env, b.domain || "", "cockpit") });
});
r.post("/admin/api/privacy/delete", async (q, env) => {
  const b = await readJson<{ email: string }>(q);
  return json({ ok: true, ...(await deleteDataFor(env, b.email || "")) });
});

r.get("/admin/api/oauth/google/start", async (_q, env) => googleStart(env));
r.get("/admin/api/oauth/linkedin/start", async (_q, env) => linkedinStart(env));

export async function adminApi(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  assertSameOrigin(req, env);
  await requireAdmin(req, env);
  const path = new URL(req.url).pathname;
  const m = r.match(req.method, path);
  if (!m) throw new HttpError(404, "Not found");
  return m.handler(req, env, ctx, m.params);
}
export { getSetting };
