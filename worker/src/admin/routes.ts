import type { Env, Module } from "../env";
import { MODULES } from "../env";
import { all, first, getSetting, run, setSetting } from "../lib/db";
import { HttpError, json, readJson, Router } from "../lib/http";
import { domainOf, normalizeUrl } from "../lib/util";
import { requireAdmin } from "./access";
import { ownerAuthRoute, issueSession, sessionCookie } from "./owner-auth";
import { assertSameOrigin } from "../lib/security";
import { addBotOptout, deleteDataFor } from "../lib/privacy";
import { googleStart } from "../mail/oauth";
import { linkedinStart, postToLinkedIn } from "../social/linkedin";
import { quotaReport } from "../lib/quota";
import { runAudit } from "../audit/runner";
import { getState, newMessageId, pauseMailbox, resumeMailbox, smtpMailboxes } from "../mail/mailboxes";
import { SmtpSession } from "../mail/smtp";
import { buildMime } from "../mail/mime";
import { ownerNameMissing } from "../lib/identity";
import { sendHandover, updateSprint, type Workspace } from "../portal/workspaces";
import { poolCounts, provisionShells, POOL_TIERS, type PoolTier } from "../portal/tenants";
import { pressOverview, setMeshOverride, setPressControl, setPressKey } from "../press/hooks";

/** Cockpit API (/admin/api/*). Static cockpit UI is served from /admin/ (apps/cockpit → dist/admin). */
const r = new Router<Env>();
const SETTABLE = new Set(["kill_email", "postal_address"]);
const CHANNELS = ["linkedin", "x", "newsletter"];
const id = (p: Record<string, string>) => {
  const n = Number(p.id);
  if (!Number.isSafeInteger(n) || n <= 0) throw new HttpError(400, "Bad id");
  return n;
};
const text = (v: unknown, max: number, field: string, required = false): string | null => {
  if (v == null || v === "") { if (required) throw new HttpError(400, `${field} is required`); return null; }
  if (typeof v !== "string") throw new HttpError(400, `${field} must be text`);
  const t = v.trim();
  if (required && !t) throw new HttpError(400, `${field} is required`);
  if (t.length > max) throw new HttpError(400, `${field} is too long (max ${max})`);
  return t || null;
};
/** Any parseable time → D1's "YYYY-MM-DD HH:MM:SS" UTC (so `scheduled_for <= datetime('now')` compares correctly). */
const sqlTime = (v: unknown): string | null => {
  if (v == null || v === "") return null;
  const d = new Date(typeof v === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(v) ? `${v.replace(" ", "T")}Z` : String(v));
  if (Number.isNaN(d.getTime())) throw new HttpError(400, "scheduledFor is not a valid time");
  return d.toISOString().replace("T", " ").slice(0, 19);
};

r.get("/admin/api/today", async (_q, env) => {
  const [community, content] = await Promise.all([
    all(env, "SELECT * FROM community_items WHERE status = 'new' ORDER BY id DESC LIMIT 20"),
    all(env, "SELECT * FROM content_items WHERE status IN ('draft','failed') ORDER BY id DESC LIMIT 20"),
  ]);
  const kpi = await first(env, `SELECT
    (SELECT COUNT(*) FROM audits WHERE created_at > datetime('now','-1 day')) AS audits24h,
    (SELECT COUNT(*) FROM audits WHERE source = 'instant' AND created_at > datetime('now','-7 days')) AS instant7d,
    (SELECT COUNT(*) FROM members WHERE created_at > datetime('now','-7 days') AND COALESCE(pool_state,'') <> 'unclaimed') AS members7d,
    (SELECT COUNT(*) FROM members WHERE plan IN ('pro','agency','leads','leads_pro') AND status = 'active' AND comped = 0 AND COALESCE(pool_state,'') <> 'unclaimed') AS paying,
    (SELECT COALESCE(SUM(amount_cents),0) FROM payments WHERE status = 'succeeded' AND created_at > datetime('now','-30 days')) AS revenue30d_cents,
    (SELECT COUNT(*) FROM shares WHERE created_at > datetime('now','-7 days')) AS shares7d,
    (SELECT COUNT(*) FROM compares WHERE created_at > datetime('now','-7 days')) AS compares7d`);
  return json({ kpi, touches: [], inbox: [], community, content, gates: [] });
});

r.post("/admin/api/community/:id", async (q, env, _c, p) => {
  const b = await readJson<{ status: string }>(q);
  await run(env, "UPDATE community_items SET status = ? WHERE id = ?", b.status === "answered" ? "answered" : "skipped", id(p));
  return json({ ok: true });
});

r.get("/admin/api/content", async (_q, env) => json(await all(env, "SELECT * FROM content_items ORDER BY id DESC LIMIT 100")));
r.post("/admin/api/content", async (q, env) => {
  const b = await readJson<{ channel: string; body: string; scheduledFor?: string }>(q);
  if (!CHANNELS.includes(b.channel)) throw new HttpError(400, `channel must be one of ${CHANNELS.join(", ")}`);
  const body = text(b.body, 3000, "body", true); // LinkedIn's post limit is 3,000 characters
  const when = sqlTime(b.scheduledFor);
  await run(env, "INSERT INTO content_items (channel, body, status, scheduled_for) VALUES (?, ?, ?, ?)", b.channel, body, when ? "scheduled" : "draft", when);
  return json({ ok: true });
});
r.post("/admin/api/content/:id", async (q, env, _c, p) => {
  const b = await readJson<{ status?: string; body?: string; scheduledFor?: string; postNow?: boolean }>(q);
  const cid = id(p);
  const c = await first<any>(env, "SELECT * FROM content_items WHERE id = ?", cid);
  if (!c) throw new HttpError(404, "Content item not found");
  const body = text(b.body, 3000, "body") ?? c.body;
  if (b.postNow) {
    if (c.channel !== "linkedin") throw new HttpError(400, "Only LinkedIn posts can be published from here");
    if (c.status === "posted") throw new HttpError(409, "Already posted");
    // Claim first so a double tap (or the cron) can't publish the same post twice.
    const claimed = await first(env, "UPDATE content_items SET status = 'posting' WHERE id = ? AND status != 'posted' AND status != 'posting' RETURNING id", cid);
    if (!claimed) throw new HttpError(409, "This post is already being published");
    try {
      const ref = await postToLinkedIn(env, body);
      await run(env, "UPDATE content_items SET status = 'posted', posted_ref = ?, body = ?, error = NULL WHERE id = ?", ref, body, cid);
      return json({ ok: true, ref });
    } catch (e) {
      await run(env, "UPDATE content_items SET status = 'failed', error = ? WHERE id = ?", String(e instanceof Error ? e.message : e).slice(0, 300), cid);
      throw e;
    }
  }
  // "posted" = the cockpit's "Mark posted" for channels we can't publish to (X, newsletter) or a manual LinkedIn post.
  if (b.status != null && !["draft", "scheduled", "failed", "posted"].includes(b.status)) throw new HttpError(400, "status must be draft, scheduled, failed or posted");
  const when = sqlTime(b.scheduledFor);
  await run(env, "UPDATE content_items SET status = COALESCE(?, status), body = ?, scheduled_for = COALESCE(?, scheduled_for) WHERE id = ?",
    b.status ?? (when ? "scheduled" : null), body, when, cid);
  return json({ ok: true });
});

// Clients: every tenant workspace, its owner, seats and Fix Sprint state. Sprint status changes email the client.
r.get("/admin/api/clients", async (_q, env) => json(await all(env, `SELECT w.id, w.slug, w.name, w.sprint_status, w.sprint_notes, w.sprint_updated_at,
    w.handed_over_at, w.created_at, m.email AS owner_email, m.name AS owner_name, m.plan, m.status, m.comped,
    (SELECT COUNT(*) FROM workspace_members wm WHERE wm.workspace_id = w.id) AS seats_used,
    (SELECT COUNT(*) FROM workspace_invites wi WHERE wi.workspace_id = w.id AND wi.accepted_at IS NULL AND wi.created_at > datetime('now','-7 days')) AS invites_pending
  FROM workspaces w JOIN members m ON m.id = w.owner_member_id
  WHERE COALESCE(w.pool_state, '') <> 'unclaimed' AND COALESCE(m.pool_state, '') <> 'unclaimed'
  ORDER BY CASE WHEN w.sprint_status IN ('intake','scheduled','in_progress') THEN 0 ELSE 1 END, w.id DESC LIMIT 200`)));

// Tenant pools (flow 06): provision + counts behind requireAdmin (owner session / CF Access JWT).
r.get("/admin/api/tenant-pool/counts", async (_q, env) => json({ ok: true, pool: await poolCounts(env) }));
r.post("/admin/api/tenant-pool/provision", async (q, env) => {
  const b = await readJson<{ tier?: string; count?: number }>(q);
  const tier = String(b.tier || "");
  if (!(POOL_TIERS as readonly string[]).includes(tier)) throw new HttpError(422, `unknown pool tier: ${tier}`);
  const count = Math.min(100, Math.max(1, Math.trunc(Number(b.count ?? 25)) || 25));
  const made = await provisionShells(env, { tier: tier as PoolTier, count });
  return json({ ok: true, tier, created: made.made.length, pool: made.pool });
});
r.post("/admin/api/clients/:id", async (q, env, _c, p) => {
  const b = await readJson<{ sprintStatus?: string | null; sprintNotes?: string | null; resend?: boolean }>(q);
  const wid = id(p);
  if (b.resend) {
    const ws = await first<Workspace>(env, "SELECT * FROM workspaces WHERE id = ?", wid);
    if (!ws) throw new HttpError(404, "Workspace not found");
    if (!(await sendHandover(env, ws, "workspace_ready"))) throw new HttpError(409, "The owner has no email address on file (they sign in with Whop).");
    return json({ ok: true, resent: true });
  }
  const notes = b.sprintNotes === undefined ? undefined : text(b.sprintNotes, 4000, "sprintNotes");
  return json({ ok: true, ...(await updateSprint(env, wid, { status: b.sprintStatus, notes })) });
});

r.get("/admin/api/health", async (_q, env) => {
  const settings = Object.fromEntries((await all<{ key: string; value: string }>(env,
    "SELECT key, value FROM settings WHERE key IN ('google_status','google_email','google_scopes','linkedin_expires','kill_email','postal_address','last_cron_10','last_cron_daily')")).map((r) => [r.key, r.value]));
  // Frequent-cron heartbeat lives in quota_daily.beat (written with the 30-minute quota save, no extra write).
  const beat = await first<{ beat: string | null }>(env, "SELECT beat FROM quota_daily WHERE beat IS NOT NULL ORDER BY day DESC LIMIT 1");
  if (beat?.beat && (!settings.last_cron_10 || beat.beat.replace(" ", "T") > settings.last_cron_10)) settings.last_cron_10 = `${beat.beat.replace(" ", "T")}Z`;
  return json({
    settings,
    email: await (async () => {
      const by = await all<{ class: string; n: number }>(env, "SELECT class, COUNT(*) AS n FROM outbox WHERE status = 'sent' AND sent_at > datetime('now','-1 day') GROUP BY class");
      return { sent24h: by.reduce((t, r) => t + r.n, 0), cold24h: by.find((r) => r.class === "cold")?.n ?? 0, cap: Number(env.EMAIL_DAILY_CAP) || 400 };
    })(),
    // Indexed statuses only (a GROUP BY over the whole outbox would re-read every email ever sent on each load).
    outbox: await all(env, "SELECT status, class, COUNT(*) AS n FROM outbox WHERE status IN ('pending','failed') GROUP BY status, class"),
    quota: await quotaReport(env),
    jobs: await all(env, "SELECT type, status, COUNT(*) AS n FROM jobs GROUP BY type, status"),
    errors: await all(env, "SELECT * FROM errors ORDER BY id DESC LIMIT 25"),
    webhooks: await all(env, "SELECT webhook_id, type, received_at, processed_at, error FROM events ORDER BY id DESC LIMIT 10"),
    mail: await mailboxReport(env),
    // Store harvest (scripts/harvest, daily in Actions). Index range reads only: no full scan of ~40k rows per load.
    harvest: await first(env, `SELECT MAX(audited_at) AS last, SUM(audited_at > datetime('now','-1 day')) AS day,
      COUNT(*) AS week, SUM(status = 'ok') AS weekOk, SUM(contact_email IS NOT NULL) AS weekInbox
      FROM stores WHERE audited_at > datetime('now','-7 days')`),
    devMode: env.DEV_MODE === "true",
  });
});

/** Sending lanes: Gmail + each SMTP mailbox with today's numbers and state. */
async function mailboxReport(env: Env) {
  const rows = await all<{ lane: string; cls: string; n: number; h: number }>(env,
    `SELECT COALESCE(mailbox,'gmail') AS lane, class AS cls, COUNT(*) AS n, SUM(CASE WHEN sent_at > datetime('now','-1 hour') THEN 1 ELSE 0 END) AS h
     FROM outbox WHERE status = 'sent' AND sent_at > datetime('now','-1 day') GROUP BY lane, cls`);
  const sent = (lane: string) => rows.filter((r) => r.lane === lane).reduce((a, r) => a + Number(r.n), 0);
  const hour = (lane: string) => rows.filter((r) => r.lane === lane).reduce((a, r) => a + Number(r.h || 0), 0);
  const gmailOk = (await getSetting(env, "google_status")) === "ok";
  const lanes: any[] = [{
    id: "gmail", kind: "gmail", address: (await getSetting(env, "google_email")) || null, status: gmailOk ? "ok" : "not connected",
    sent24h: sent("gmail"), sent1h: hour("gmail"),
  }];
  for (const m of smtpMailboxes(env)) {
    const st = await getState(env, m.id);
    lanes.push({
      id: m.id, kind: "smtp", address: m.user, fromName: m.fromName, host: m.host, status: st.status, reason: st.reason ?? null,
      cooldownUntil: st.cooldownUntil ?? null, hourly: m.hourly, classes: m.classes,
      sent24h: sent(m.id), sent1h: hour(m.id),
    });
  }
  return { lanes, configured: (env.MAILBOXES || "[]") !== "[]" };
}

r.get("/admin/api/mailboxes", async (_q, env) => json(await mailboxReport(env)));

/** pause | resume | test (SMTP login, nothing sent) | test with sendTo (one real message, now). */
r.post("/admin/api/mailboxes/:mbx", async (q, env, _c, p) => {
  const m = smtpMailboxes(env).find((x) => x.id === p.mbx);
  if (!m) throw new HttpError(404, "No such mailbox (check MAILBOXES and its MAILBOX_<ID>_USER/_PASS secrets)");
  const b = await readJson<{ action: string; sendTo?: string; reason?: string }>(q);
  if (b.action === "pause") { await pauseMailbox(env, m.id, text(b.reason, 200, "reason") || "Paused by the owner"); return json({ ok: true }); }
  if (b.action === "resume") { await resumeMailbox(env, m.id); return json({ ok: true }); }
  if (b.action !== "test") throw new HttpError(400, "action must be pause, resume or test");
  const out: Record<string, unknown> = {};
  const sendTo = text(b.sendTo, 200, "sendTo");
  if (sendTo && !/^[^@\s<>"]+@[^@\s<>"]+\.[a-z]{2,}$/i.test(sendTo)) throw new HttpError(400, "sendTo is not an email address");
  try {
    const s = await SmtpSession.open({ host: m.host, port: m.smtpPort, user: m.user, pass: m.pass, helo: new URL(env.SITE_URL).hostname });
    try {
      out.smtp = "ok";
      if (sendTo) {
        const messageId = newMessageId(m);
        out.sent = await s.send(m.user, sendTo, buildMime({ from: m.user, fromName: m.fromName, to: sendTo, subject: `Mailbox test (${m.id})`, text: `Test message from the ${m.id} lane at ${new Date().toISOString()}.\nNo action needed.`, messageId }));
        out.messageId = messageId;
      }
    } finally { await s.quit(); }
  } catch (e) { out.smtp = `error: ${e instanceof Error ? e.message : e}`; }
  return json(out);
});

r.post("/admin/api/settings", async (q, env) => {
  const b = await readJson<{ key: string; value: string }>(q);
  if (!SETTABLE.has(b.key)) throw new HttpError(400, "not settable");
  let value = String(b.value ?? "").trim();
  if (b.key === "kill_email") value = value === "1" || value === "true" ? "1" : "0";
  if (value.length > 500) throw new HttpError(400, "value is too long");
  await setSetting(env, b.key, value);
  return json({ ok: true });
});

r.post("/admin/api/audit", async (q, env) => {
  const b = await readJson<{ url: string; module: Module }>(q);
  const a = await runAudit(env, { url: text(b.url, 2000, "url", true)!, module: MODULES.includes(b.module) ? b.module : "saas", source: "manual", withLlm: true });
  return json({ slug: a.slug, score: a.score, url: `${env.SITE_URL}/r/${a.slug}` });
});

r.get("/admin/api/pages", async (_q, env) => json(await all(env, "SELECT id, type, slug, title, status FROM pages ORDER BY id DESC LIMIT 50")));
r.post("/admin/api/pages/:id", async (q, env, _c, p) => {
  const b = await readJson<{ status: "published" | "draft" }>(q);
  if (!["published", "draft", "approved"].includes(b.status)) throw new HttpError(400, "status must be published, approved or draft");
  const pid = id(p);
  if (!(await first(env, "SELECT 1 FROM pages WHERE id = ?", pid))) throw new HttpError(404, "Page not found");
  await run(env, "UPDATE pages SET status = ?, published_at = CASE WHEN ? = 'published' THEN COALESCE(published_at, datetime('now')) ELSE published_at END WHERE id = ?", b.status, b.status, pid);
  return json({ ok: true });
});

r.get("/admin/api/partners", async (_q, env) => json(await all(env, "SELECT * FROM partners ORDER BY id DESC LIMIT 100")));
r.post("/admin/api/partners", async (q, env) => {
  const b = await readJson<{ type: string; name: string; url: string; terms?: string; status?: string }>(q);
  const type = ["agency", "newsletter", "tool", "community"].includes(b.type) ? b.type : null;
  const status = ["prospect", "pitched", "active", "declined"].includes(String(b.status)) ? b.status : "prospect";
  const url = text(b.url, 500, "url");
  if (url && !/^https?:\/\//i.test(url)) throw new HttpError(400, "url must start with http(s)://");
  await run(env, "INSERT INTO partners (type, name, url, terms, status) VALUES (?, ?, ?, ?, ?)", type, text(b.name, 200, "name", true), url, text(b.terms, 2000, "terms"), status);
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

// ---- Press mesh (cockpit Mesh tab): rail park/resume/per_day, press controls, rail keys (write-only) ----
r.get("/admin/api/press", async (_q, env) => json(await pressOverview(env)));
r.post("/admin/api/press/mesh", async (q, env) => {
  const b = await readJson<{ rail: string; parked?: boolean; per_day?: number | null }>(q);
  return json({ ok: true, overrides: await setMeshOverride(env, String(b.rail || ""), b) });
});
r.post("/admin/api/press/control", async (q, env) => {
  const b = await readJson<{ key: string; value: unknown }>(q);
  return json({ ok: true, values: await setPressControl(env, String(b.key || ""), b.value) });
});
r.post("/admin/api/press/key", async (q, env) => {
  const b = await readJson<{ name: string; value?: string }>(q);
  return json({ ok: true, ...(await setPressKey(env, String(b.name || "").trim(), b.value)) });
});

export async function adminApi(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  assertSameOrigin(req, env);
  const path = new URL(req.url).pathname;
  const pre = await ownerAuthRoute(req, env, path); // login/logout run before the auth check
  if (pre) return pre;
  const who = await requireAdmin(req, env);
  if (path === "/admin/api/me") {
    // Sliding session: an active cockpit keeps its cookie fresh; idle for 12 h → sign in again.
    const extra: Record<string, string> = { "cache-control": "no-store" };
    if (who.method === "owner-login") extra["set-cookie"] = sessionCookie(await issueSession(env));
    return json({ ...who, name: ownerNameMissing(env) ? "Owner" : env.OWNER_NAME }, 200, extra);
  }
  const m = r.match(req.method, path);
  if (!m) throw new HttpError(404, "Not found");
  return m.handler(req, env, ctx, m.params);
}
export { getSetting };
