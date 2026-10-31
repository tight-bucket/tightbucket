import { loadAudit } from "./audit/runner";
import type { Env, Module } from "./env";
import { all, first, getSetting, run } from "./lib/db";
import { fill, today, truncate } from "./lib/util";
import { enqueue } from "./mail/outbox";
import { variantFor } from "./experiments";
import { MODULE_LABEL } from "./render/report";
import { enqueueJob } from "./jobs";
import { ownerNameMissing, signature, signer, siteHost } from "./mail/sequences";
import { coldCapFor, getState, smtpMailboxes, usable } from "./mail/mailboxes";

/** Proof-first outbound. Gmail lane: the touch carries the report link. Mailbox lanes (personal Gmail over SMTP…): a link-free
 *  permission ask, and the report goes out the moment they say yes. LinkedIn steps are executed by the human
 *  (no automation: LinkedIn User Agreement §8.2). Every email lane has its own caps (outbox + mailboxes.ts). */
export const TARGET_ROLES: Record<Module, string> = {
  ecom: "founder OR \"head of ecommerce\" OR \"ecommerce manager\"",
  saas: "founder OR \"head of growth\" OR \"VP marketing\"",
  sales: "\"VP sales\" OR \"head of sales\" OR revops",
  agency: "founder OR \"managing director\" OR owner",
};

/** What the top leak quietly costs, per audience: the feeling line of every first touch (FLOWER-AND-BEES.md). */
export const COST: Record<Module, string> = {
  ecom: "visitors who were ready to buy",
  saas: "people who were ready to sign up",
  sales: "buyers who were ready to talk to you",
  agency: "prospects deciding whether to trust you",
};

export const COLD: Record<"A" | "B", { subject: string; text: string }> = {
  A: {
    subject: "{domain}: {leakShort}",
    text: "Hi {firstName},\n\nI ran {domain} through our free {label} and wanted you to have what it found. It scored {score}/100, and the biggest leak is {leak} ({metric}).\n\nThat kind of leak quietly costs you {cost}, and it rarely shows up in a dashboard.\n\nThe full report, with the evidence and the fix, no login: {reportUrl}\n\nHappy to answer questions. If it isn't useful, no reply needed.\n\n{sig}",
  },
  B: {
    subject: "quick find on {domain}",
    text: "Hi {firstName},\n\nQuick one: {leak} on {domain} ({metric}). It quietly costs {cost}, and it's usually under an hour to fix: {fix}\n\nThe other findings are here: {reportUrl}\n\nWant the top 3 fixes in order?\n\n{sig}",
  },
};
export const FOLLOWUPS = [
  "Hi {firstName}, one more thing from the {domain} report that might help. The quickest win is this: {fix}\n\nEverything else is here: {reportUrl}\n\n{sig}",
  "Last note from me, and thank you for reading. If you ever want a fresh check of {domain}, it's free at {site}. Reply 'no' and I won't email again.\n\n{sig}",
];
/** Link-free permission ask for mailbox lanes (personal Gmail etc.): plain text, ~60 words, no URL, no tracking.
 *  A "yes" is answered automatically with the report link, in-thread (triage.ts → link_request). */
export const COLD_P: Record<"P1" | "P2", { subject: string; text: string }> = {
  P1: {
    subject: "{leakShort} on {domain}",
    text: "Hi {firstName},\n\nI ran a quick check on {domain} and found {leak} ({metric}). It quietly costs {cost}, and it's usually a quick fix once you know where to look.\n\nI've written up the evidence and the fix{moreText}. Want me to send it over?\n\n{sig}",
  },
  P2: {
    subject: "quick question about {domain}",
    text: "Hi {firstName},\n\nWhile looking at {domain} I noticed {leak} ({metric}), the kind of thing that quietly costs {cost}.\n\nI put together a short report with the evidence and how to fix it{moreText}. Should I send it to you, or is someone else better placed to look at it?\n\n{sig}",
  },
};
export const FOLLOWUPS_P = [
  "Hi {firstName}, one thing I can share straight away. The quick win on {domain} is this: {fix}\n\nHappy to send the full write-up too. Want it?\n\n{sig}",
  "Last note from me, {firstName}, and thank you for reading. If {leakShort} on {domain} ever becomes a priority, just reply \"yes\" and I'll send the report. Otherwise I won't email again.\n\n{sig}",
];

/** Countries where B2B cold email needs prior consent (DE: UWG §7; AT: TKG §174): LinkedIn only. */
export const NO_COLD_EMAIL_TLD = /\.(de|at)$/i;

/** Recipient business hours (UTC) guessed from the TLD: land at the top of the inbox when they start their day. */
export function sendWindowUtc(domain: string): [number, number] {
  const tld = domain.toLowerCase().split(".").pop() || "";
  if (/^(uk|ie|pt|is)$/.test(tld)) return [8.5, 12];
  if (/^(fr|nl|be|lu|es|it|ch|se|dk|no|fi|pl|cz|sk|hu|si|hr|eu|lv|lt|ee|ro|bg|gr)$/.test(tld)) return [7.5, 11];
  if (tld === "in") return [3.5, 6.5];
  if (/^(au|nz)$/.test(tld)) return [21.5, 24];
  if (/^(sg|my|ph|hk)$/.test(tld)) return [1, 4];
  if (/^(za|ng|ke|zw|ae)$/.test(tld)) return [6, 9.5];
  return [13.5, 18.5]; // .com/.io/.co/.ai/.us/.ca: 9:30–14:30 US Eastern
}

/** Next send time inside the recipient's window: today if it's still open, else the next weekday. */
export function nextSendTime(domain: string, now = new Date(), rnd = Math.random()): Date {
  const [a, b] = sendWindowUtc(domain);
  for (let d = 0; d < 8; d++) {
    const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + d));
    const start = day.getTime() + a * 3600_000, end = day.getTime() + b * 3600_000;
    const wd = new Date(start).getUTCDay();
    if (wd === 0 || wd === 6) continue;
    const from = Math.max(start, now.getTime() + 20 * 60_000);
    if (from < end) return new Date(from + rnd * (end - from));
  }
  return new Date(now.getTime() + 24 * 3600_000);
}

export const LINKEDIN_MSG: Record<"A" | "B", string> = {
  A: "Thanks for connecting, {firstName}. I ran {domain} through our free audit: {score}/100, and the biggest leak is {leak}. Report (no login): {reportUrl}. Useful?",
  B: "Hi {firstName}, I noticed {leak} on {domain} ({metric}). Wrote it up with the fix here: {reportUrl}. Happy to answer questions.",
};

export const linkedinSearchUrl = (module: Module, company: string) =>
  `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`${TARGET_ROLES[module]} ${company}`)}`;

async function vars(env: Env, companyId: number) {
  const a = await first<any>(env, "SELECT a.slug, a.score, a.module, a.domain, c.name FROM audits a JOIN companies c ON c.id = a.company_id WHERE a.company_id = ? AND a.created_at > datetime('now','-14 days') ORDER BY a.id DESC LIMIT 1", companyId);
  if (!a) return null;
  const fails = (await loadAudit(env, a.slug))?.findings.filter((f) => !f.pass) ?? []; // report order: failing, worst first
  const leak = fails[0];
  if (!leak) return null; // nothing to say → don't contact
  const more = fails.length - 1;
  return {
    slug: a.slug, module: a.module as Module, domain: a.domain, company: a.name || a.domain, score: a.score,
    label: MODULE_LABEL[a.module as Module].toLowerCase(), leak: leak.title.toLowerCase(), leakShort: truncate(leak.title.toLowerCase(), 40),
    metric: leak.metric, fix: truncate(leak.fix, 160), reportUrl: `${env.SITE_URL}/r/${a.slug}?utm_source=outreach`, owner: signer(env), sig: signature(env), site: siteHost(env),
    cost: COST[a.module as Module] ?? COST.saas,
    moreText: more > 0 ? `, plus ${more} smaller finding${more === 1 ? "" : "s"}` : "",
  };
}

interface ColdLane { id: string; room: number; noLinks: boolean }

/** Cold lanes with today's remaining room (cap minus cold already waiting in the outbox for that lane). */
export async function coldLanes(env: Env): Promise<ColdLane[]> {
  const pending = new Map((await all<{ lane: string; n: number }>(env,
    "SELECT COALESCE(mailbox,'gmail') AS lane, COUNT(*) AS n FROM outbox WHERE status = 'pending' AND class = 'cold' GROUP BY lane")).map((r) => [r.lane, Number(r.n) || 0]));
  const lanes: ColdLane[] = [];
  if ((await getSetting(env, "google_status")) === "ok") lanes.push({ id: "gmail", room: Number(env.EMAIL_CAP_COLD || 40) - (pending.get("gmail") ?? 0), noLinks: false });
  for (const m of smtpMailboxes(env)) {
    if (!m.classes.includes("cold")) continue;
    const st = await getState(env, m.id);
    if (!usable(st)) continue;
    lanes.push({ id: m.id, room: coldCapFor(m, st) - (pending.get(m.id) ?? 0), noLinks: m.noLinks });
  }
  return lanes.filter((l) => l.room > 0);
}

/** Why cold email can't go out right now ("" = it can). Shown in the cockpit and the digest. */
export async function coldBlocker(env: Env): Promise<string> {
  if ((await getSetting(env, "kill_email")) === "1" || (await getSetting(env, "kill_cold")) === "1") return "kill switch is on";
  if (!(await getSetting(env, "postal_address"))) return "postal address not set (Health tab): required in marketing email";
  if (ownerNameMissing(env)) return "OWNER_NAME is not set in wrangler.toml: emails need a real sender name";
  return "";
}

export async function buildDailyQueue(env: Env, now = new Date()) {
  const liCap = Number((await getSetting(env, "linkedin_daily_cap")) || 15);
  const weekday = now.getUTCDay() !== 0 && now.getUTCDay() !== 6;
  const blocker = await coldBlocker(env);
  const lanes = !blocker && weekday ? await coldLanes(env) : [];
  const coldCap = lanes.reduce((n, l) => n + l.room, 0);

  // 1) Top prospects without a fresh audit → audit jobs (picked up by the job cron slots).
  const needAudit = await all<any>(env, `SELECT c.id, c.domain, c.audience FROM companies c
    WHERE c.status = 'new' AND c.audience IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM audits a WHERE a.company_id = c.id AND a.created_at > datetime('now','-14 days'))
      AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.type = 'audit' AND j.status IN ('pending','running') AND json_extract(j.payload_json,'$.companyId') = c.id)
    ORDER BY c.priority DESC LIMIT 40`);
  for (const c of needAudit) await enqueueJob(env, "audit", { companyId: c.id, domain: c.domain, module: c.audience });

  // 2) Audited prospects → touches. Email when there's a published address and lane room; otherwise LinkedIn.
  const ready = await all<any>(env, `SELECT c.id, c.name, c.domain FROM companies c
    WHERE c.status = 'new' AND EXISTS (SELECT 1 FROM audits a WHERE a.company_id = c.id AND a.score < 85 AND a.created_at > datetime('now','-14 days'))
    ORDER BY c.priority DESC LIMIT ?`, liCap + coldCap);
  let li = 0, cold = 0;
  const perLane: Record<string, number> = {};
  for (const c of ready) {
    const v = await vars(env, c.id);
    if (!v) continue;
    const contact = coldCap && !NO_COLD_EMAIL_TLD.test(c.domain) ? await first<any>(env, `SELECT id, name, email FROM contacts WHERE company_id = ? AND kind = 'buyer' AND email IS NOT NULL AND verified >= 0
      AND NOT EXISTS (SELECT 1 FROM optouts o WHERE o.email = lower(contacts.email))
      ORDER BY CASE email_source WHEN 'manual' THEN 0 WHEN 'optin' THEN 0 WHEN 'hunter' THEN 1 ELSE 2 END, COALESCE(quality, 1) DESC, id LIMIT 1`, c.id) : null;
    const lane = contact ? lanes.filter((l) => l.room > 0).sort((a, b) => b.room - a.room)[0] : undefined;
    if (contact && lane) {
      const firstName = (contact.name || "").split(" ")[0] || "there";
      let variant: string, t: { subject: string; text: string };
      if (lane.noLinks) { variant = c.id % 2 ? "P1" : "P2"; t = COLD_P[variant as "P1" | "P2"]; }
      else { variant = variantFor("cold_email_v1", c.id) as "A" | "B"; t = COLD[variant as "A" | "B"]; }
      const fv = { ...v, firstName, sig: signature(env, lane.noLinks) };
      const touch = await first<{ id: number }>(env, "INSERT INTO touches (company_id, contact_id, channel, step, variant, audit_slug, body, status, queued_for) VALUES (?, ?, 'email', 1, ?, ?, ?, 'queued', ?) RETURNING id",
        c.id, contact.id, variant, v.slug, t.subject, today());
      const qid = await enqueue(env, { to: contact.email, subject: fill(t.subject, fv), text: fill(t.text, fv), cls: "cold", sendAfter: nextSendTime(c.domain, now), contactId: contact.id, touchId: touch?.id, mailbox: lane.id });
      if (!qid && touch) await run(env, "UPDATE touches SET status = 'skipped' WHERE id = ?", touch.id);
      await run(env, "UPDATE companies SET status = 'contacted', updated_at = datetime('now') WHERE id = ?", c.id);
      if (qid) { cold++; lane.room--; perLane[lane.id] = (perLane[lane.id] ?? 0) + 1; } // a suppressed address doesn't use up room
    } else if (li < liCap) {
      const variant = variantFor("linkedin_msg_v1", c.id) as "A" | "B";
      await run(env, "INSERT INTO touches (company_id, channel, step, variant, audit_slug, body, status, queued_for) VALUES (?, 'linkedin', 1, ?, ?, ?, 'queued', ?)",
        c.id, variant, v.slug, fill(LINKEDIN_MSG[variant], { ...v, firstName: "{firstName}" }), today());
      await run(env, "UPDATE companies SET status = 'queued', updated_at = datetime('now') WHERE id = ?", c.id);
      li++;
    }
  }
  const followups = !blocker && weekday ? await queueFollowups(env, now) : 0;
  return { auditJobs: needAudit.length, linkedin: li, cold, perLane, followups, ...(blocker ? { coldBlocked: blocker } : {}) };
}

/** Email follow-ups: step 2 after 4 days, step 3 after 5 more, only if no reply. Same lane, same thread. */
export async function queueFollowups(env: Env, now = new Date()): Promise<number> {
  const due = await all<any>(env, `SELECT t.* FROM touches t WHERE t.channel = 'email' AND t.status = 'sent' AND t.step < 3
    AND t.sent_at < datetime('now', CASE t.step WHEN 1 THEN '-4 days' ELSE '-5 days' END)
    AND NOT EXISTS (SELECT 1 FROM touches t2 WHERE t2.contact_id = t.contact_id AND t2.step > t.step)
    AND NOT EXISTS (SELECT 1 FROM touches t3 WHERE t3.contact_id = t.contact_id AND t3.status IN ('replied','positive','skipped'))
    LIMIT 60`);
  const boxes = new Map(smtpMailboxes(env).map((m) => [m.id, m]));
  const okLanes = new Set<string>();
  if ((await getSetting(env, "google_status")) === "ok") okLanes.add("gmail");
  for (const id of boxes.keys()) if (usable(await getState(env, id))) okLanes.add(id);
  let n = 0;
  for (const t of due) {
    const contact = await first<any>(env, "SELECT id, name, email FROM contacts WHERE id = ? AND verified >= 0 AND email IS NOT NULL AND NOT EXISTS (SELECT 1 FROM optouts o WHERE o.email = lower(contacts.email))", t.contact_id);
    if (!contact) continue;
    const prev = await first<any>(env, "SELECT thread_id, subject, mailbox, rfc_message_id, references_hdr FROM outbox WHERE contact_id = ? AND class = 'cold' AND status = 'sent' ORDER BY id DESC LIMIT 1", contact.id);
    const lane = prev?.mailbox || "gmail";
    if (!okLanes.has(lane)) continue; // lane paused/disconnected: try again on a later day
    const v = await vars(env, t.company_id);
    if (!v) continue;
    const noLinks = boxes.get(lane)?.noLinks ?? false;
    const text = fill((noLinks ? FOLLOWUPS_P : FOLLOWUPS)[t.step - 1], { ...v, firstName: (contact.name || "").split(" ")[0] || "there", sig: signature(env, noLinks) });
    const touch = await first<{ id: number }>(env, "INSERT INTO touches (company_id, contact_id, channel, step, variant, audit_slug, status, queued_for) VALUES (?, ?, 'email', ?, ?, ?, 'queued', ?) RETURNING id",
      t.company_id, contact.id, t.step + 1, t.variant, v.slug, today());
    const refs = prev?.rfc_message_id ? `${prev.references_hdr ? `${prev.references_hdr} ` : ""}${prev.rfc_message_id}` : null;
    const qid = await enqueue(env, {
      to: contact.email, subject: prev?.subject?.startsWith("Re:") ? prev.subject : `Re: ${prev?.subject ?? v.domain}`, text, cls: "cold",
      threadId: prev?.thread_id, inReplyTo: prev?.rfc_message_id ?? null, references: refs, contactId: contact.id, touchId: touch?.id,
      mailbox: lane, sendAfter: nextSendTime(v.domain, now),
    });
    if (!qid) { if (touch) await run(env, "UPDATE touches SET status = 'skipped' WHERE id = ?", touch.id); continue; } // suppressed: not queued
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
