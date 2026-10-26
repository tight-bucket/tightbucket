import type { Env, Module } from "./env";
import { all, first, getSetting, run } from "./lib/db";
import { fill, today, truncate } from "./lib/util";
import { enqueue } from "./mail/outbox";
import { variantFor } from "./experiments";
import { MODULE_LABEL } from "./render/report";
import { enqueueJob } from "./jobs";
import { signature } from "./mail/sequences";
import { BRAND } from "./brand";

/** Proof-first outbound: every touch carries a real report link. LinkedIn steps are executed by the human
 *  (no automation — LinkedIn User Agreement §8.2); email steps go through the Gmail outbox with caps. */
export const TARGET_ROLES: Record<Module, string> = {
  ecom: "founder OR \"head of ecommerce\" OR \"ecommerce manager\"",
  saas: "founder OR \"head of growth\" OR \"VP marketing\"",
  sales: "\"VP sales\" OR \"head of sales\" OR revops",
  agency: "founder OR \"managing director\" OR owner",
};

export const COLD: Record<"A" | "B", { subject: string; text: string }> = {
  A: {
    subject: "{domain}: {leakShort}",
    text: "Hi {firstName},\n\nI ran {domain} through our free {label}. It scored {score}/100, and the biggest leak is {leak} ({metric}).\n\nFull report with the evidence, no login: {reportUrl}\n\nWorth fixing? Happy to share how others solved it.\n\n{sig}",
  },
  B: {
    subject: "quick find on {domain}",
    text: "Hi {firstName},\n\nQuick one: {leak} on {domain} ({metric}). It's usually under an hour to fix: {fix}\n\nThe other findings are here: {reportUrl}\n\nWant me to send the top 3 fixes in order?\n\n{sig}",
  },
};
export const FOLLOWUPS = [
  "Hi {firstName}, bumping this in case it got buried. The {leak} fix is the quickest win in the report: {reportUrl}\n\n{sig}",
  "Last note from me. I'll stay quiet from here. If you ever want a fresh check of {domain}, it's free at {site}. Reply 'no' and I won't email again.\n\n{sig}",
];
export const LINKEDIN_MSG: Record<"A" | "B", string> = {
  A: "Thanks for connecting, {firstName}. I ran {domain} through our free audit: {score}/100, and the biggest leak is {leak}. Report (no login): {reportUrl}. Useful?",
  B: "Hi {firstName}, I noticed {leak} on {domain} ({metric}). Wrote it up with the fix here: {reportUrl}. Happy to answer questions.",
};

export const linkedinSearchUrl = (module: Module, company: string) =>
  `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`${TARGET_ROLES[module]} ${company}`)}`;

async function vars(env: Env, companyId: number) {
  const a = await first<any>(env, "SELECT a.slug, a.score, a.module, a.domain, c.name FROM audits a JOIN companies c ON c.id = a.company_id WHERE a.company_id = ? AND a.created_at > datetime('now','-14 days') ORDER BY a.id DESC LIMIT 1", companyId);
  if (!a) return null;
  const leak = await first<any>(env, "SELECT title, metric, fix FROM findings WHERE audit_id = (SELECT id FROM audits WHERE slug = ?) AND pass = 0 ORDER BY CASE severity WHEN 'high' THEN 0 WHEN 'med' THEN 1 ELSE 2 END, id LIMIT 1", a.slug);
  if (!leak) return null; // nothing to say → don't contact
  return {
    slug: a.slug, module: a.module as Module, domain: a.domain, company: a.name || a.domain, score: a.score,
    label: MODULE_LABEL[a.module as Module].toLowerCase(), leak: leak.title.toLowerCase(), leakShort: truncate(leak.title.toLowerCase(), 40),
    metric: leak.metric, fix: truncate(leak.fix, 160), reportUrl: `${env.SITE_URL}/r/${a.slug}?utm_source=outreach`, owner: env.OWNER_NAME, sig: signature(env), site: BRAND.domain,
  };
}

export async function buildDailyQueue(env: Env) {
  const liCap = Number((await getSetting(env, "linkedin_daily_cap")) || 15);
  const coldOn = (await getSetting(env, "kill_cold")) !== "1" && (await getSetting(env, "kill_email")) !== "1";
  const coldCap = coldOn ? Number(env.EMAIL_CAP_COLD || 40) : 0;

  // 1) Top prospects without a fresh audit → audit jobs (picked up by the 5-minute cron).
  const needAudit = await all<any>(env, `SELECT c.id, c.domain, c.audience FROM companies c
    WHERE c.status = 'new' AND c.audience IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM audits a WHERE a.company_id = c.id AND a.created_at > datetime('now','-14 days'))
      AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.type = 'audit' AND j.status IN ('pending','running') AND json_extract(j.payload_json,'$.companyId') = c.id)
    ORDER BY c.priority DESC LIMIT 40`);
  for (const c of needAudit) await enqueueJob(env, "audit", { companyId: c.id, domain: c.domain, module: c.audience });

  // 2) Audited prospects → touches.
  const ready = await all<any>(env, `SELECT c.id, c.name, c.domain FROM companies c
    WHERE c.status = 'new' AND EXISTS (SELECT 1 FROM audits a WHERE a.company_id = c.id AND a.score < 85 AND a.created_at > datetime('now','-14 days'))
    ORDER BY c.priority DESC LIMIT ?`, liCap + coldCap);
  let li = 0, cold = 0;
  for (const c of ready) {
    const v = await vars(env, c.id);
    if (!v) continue;
    const contact = await first<any>(env, `SELECT id, name, email FROM contacts WHERE company_id = ? AND kind = 'buyer' AND email IS NOT NULL AND verified >= 0
      AND NOT EXISTS (SELECT 1 FROM optouts o WHERE o.email = lower(contacts.email)) ORDER BY CASE email_source WHEN 'manual' THEN 0 WHEN 'hunter' THEN 1 ELSE 2 END LIMIT 1`, c.id);
    const firstName = (contact?.name || "").split(" ")[0] || "there";
    if (contact && cold < coldCap) {
      const variant = variantFor("cold_email_v1", c.id) as "A" | "B";
      const t = COLD[variant];
      const sendAfter = new Date(Date.now() + (30 + Math.floor(Math.random() * 7 * 60)) * 60_000); // spread over ~7h
      const touch = await first<{ id: number }>(env, "INSERT INTO touches (company_id, contact_id, channel, step, variant, audit_slug, body, status, queued_for) VALUES (?, ?, 'email', 1, ?, ?, ?, 'queued', ?) RETURNING id",
        c.id, contact.id, variant, v.slug, t.subject, today());
      const qid = await enqueue(env, { to: contact.email, subject: fill(t.subject, { ...v, firstName }), text: fill(t.text, { ...v, firstName }), cls: "cold", sendAfter, contactId: contact.id, touchId: touch?.id });
      if (!qid && touch) await run(env, "UPDATE touches SET status = 'skipped' WHERE id = ?", touch.id);
      await run(env, "UPDATE companies SET status = 'contacted', updated_at = datetime('now') WHERE id = ?", c.id);
      if (qid) cold++; // a suppressed address doesn't use up today's cold cap
    } else if (li < liCap) {
      const variant = variantFor("linkedin_msg_v1", c.id) as "A" | "B";
      await run(env, "INSERT INTO touches (company_id, channel, step, variant, audit_slug, body, status, queued_for) VALUES (?, 'linkedin', 1, ?, ?, ?, 'queued', ?)",
        c.id, variant, v.slug, fill(LINKEDIN_MSG[variant], { ...v, firstName: "{firstName}" }), today());
      await run(env, "UPDATE companies SET status = 'queued', updated_at = datetime('now') WHERE id = ?", c.id);
      li++;
    }
  }
  const followups = coldOn ? await queueFollowups(env) : 0;
  return { auditJobs: needAudit.length, linkedin: li, cold, followups };
}

/** Email follow-ups: step 2 after 4 days, step 3 after 9 days, only if no reply. */
export async function queueFollowups(env: Env): Promise<number> {
  const due = await all<any>(env, `SELECT t.* FROM touches t WHERE t.channel = 'email' AND t.status = 'sent' AND t.step < 3
    AND t.sent_at < datetime('now', CASE t.step WHEN 1 THEN '-4 days' ELSE '-5 days' END)
    AND NOT EXISTS (SELECT 1 FROM touches t2 WHERE t2.contact_id = t.contact_id AND t2.step > t.step)
    AND NOT EXISTS (SELECT 1 FROM touches t3 WHERE t3.contact_id = t.contact_id AND t3.status IN ('replied','positive','skipped'))
    LIMIT 40`);
  let n = 0;
  for (const t of due) {
    const contact = await first<any>(env, "SELECT id, name, email FROM contacts WHERE id = ? AND verified >= 0 AND email IS NOT NULL AND NOT EXISTS (SELECT 1 FROM optouts o WHERE o.email = lower(contacts.email))", t.contact_id);
    const v = contact ? await vars(env, t.company_id) : null;
    if (!contact || !v) continue;
    const prev = await first<any>(env, "SELECT thread_id, subject FROM outbox WHERE contact_id = ? AND class = 'cold' AND status = 'sent' ORDER BY id DESC LIMIT 1", contact.id);
    const text = fill(FOLLOWUPS[t.step - 1], { ...v, firstName: (contact.name || "").split(" ")[0] || "there" });
    const touch = await first<{ id: number }>(env, "INSERT INTO touches (company_id, contact_id, channel, step, variant, audit_slug, status, queued_for) VALUES (?, ?, 'email', ?, ?, ?, 'queued', ?) RETURNING id",
      t.company_id, contact.id, t.step + 1, t.variant, v.slug, today());
    const qid = await enqueue(env, { to: contact.email, subject: prev?.subject?.startsWith("Re:") ? prev.subject : `Re: ${prev?.subject ?? v.domain}`, text, cls: "cold", threadId: prev?.thread_id, contactId: contact.id, touchId: touch?.id });
    if (!qid && touch) await run(env, "UPDATE touches SET status = 'skipped' WHERE id = ?", touch.id);
    n++;
  }
  return n;
}

/** Cockpit list: today's LinkedIn tasks with everything the human needs in one card. */
export async function todaysTouches(env: Env) {
  const rows = await all<any>(env, `SELECT t.*, c.domain, c.name AS company, a.score, a.module FROM touches t
    JOIN companies c ON c.id = t.company_id LEFT JOIN audits a ON a.slug = t.audit_slug
    WHERE t.channel = 'linkedin' AND t.status IN ('queued','sent','accepted') AND t.queued_for >= date('now','-21 days')
    ORDER BY CASE t.status WHEN 'accepted' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END, t.id LIMIT 60`);
  return rows.map((r) => ({ ...r, searchUrl: linkedinSearchUrl(r.module || "saas", r.company || r.domain), reportUrl: `${env.SITE_URL}/r/${r.audit_slug}` }));
}
