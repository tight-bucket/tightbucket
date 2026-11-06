import { loadAudit } from "./audit/runner";
import { leadFinding, phraseFor } from "./leakPhrase";
import type { Env, Module } from "./env";
import { all, first, getSetting, run } from "./lib/db";
import { fill, today, truncate } from "./lib/util";
import { enqueue } from "./mail/outbox";
import { variantFor } from "./experiments";
import { MODULE_LABEL } from "./render/report";
import { enqueueJob } from "./jobs";
import { ownerNameMissing, signature, signer, siteHost } from "./mail/sequences";
import { coldCapFor, getState, laneHealth, smtpMailboxes, usable } from "./mail/mailboxes";
import { AGENCY_SIGNAL, agencyVars, sampleReportUrl } from "./growth/agencies";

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
    text: "Hi {firstName},\n\nI ran {domain} through our free {label} and wanted you to have what it found. It scored {score}/100, and the biggest leak is {leak}{metricText}.\n\nThat kind of leak quietly costs you {cost}, and it rarely shows up in a dashboard.\n\nThe full report, with the evidence and the fix, no login: {reportUrl}\n\nHappy to answer questions. If it isn't useful, no reply needed.\n\n{sig}",
  },
  B: {
    subject: "quick find on {domain}",
    text: "Hi {firstName},\n\nQuick one: {leak} on {domain}{metricText}. It quietly costs {cost}, and it's usually under an hour to fix: {fix}\n\nThe other findings are here: {reportUrl}\n\nWant the top 3 fixes in order?\n\n{sig}",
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
    text: "Hi {firstName},\n\nI ran a quick check on {domain} and found {leak}{metricText}. It's the kind of leak no dashboard shows: from the inside the site looks fine, while it quietly turns away {cost}, day after day.\n\nThe good news is it's usually a quick fix once you know where to look. I've written up the evidence and the fix{moreText}. Want me to send it over?\n\n{sig}",
  },
  P2: {
    subject: "quick question about {domain}",
    text: "Hi {firstName},\n\nWhile looking at {domain} I noticed {leak}{metricText}. You've worked hard to get people to that page, and this is where some of {cost} slip away without a word.\n\nI put together a short report with the evidence and how to fix it{moreText}. Should I send it to you, or is someone else better placed to look at it?\n\n{sig}",
  },
};
/** Owner 2026-11-04: the first touch carries no link or attachment; the link goes out when they reply (triage.ts → link_request)
 *  or, with no reply, in the day-7 follow-up, which also carries the full report as a PDF (mail/brief.ts). Day 14 is one
 *  last short nudge, then never again. */
export const FOLLOWUPS_P = [
  "Hi {firstName}, rather than ask twice, I've attached the {domain} report as a PDF: the score ({score}/100), each finding with where it was measured, and the fix, worst first. It stands on its own, so you can forward it to whoever looks after the site.\n\nIf you only do one thing this week: {fix}\n\nThe live version, re-checkable any time, no login: {reportUrl}\n\n{sig}",
  "Last note from me, {firstName}, and thank you for reading. The {domain} report stays here if {leakShort} ever becomes a priority: {reportUrl}\n\nI won't email again.\n\n{sig}",
];

/** Agencies found through a builder credit (build step 4, growth/agencies.ts). Same rules as every first touch: text only,
 *  no link, no attachment, one honest number. Day 7 (or a yes) brings five real stores as a PDF plus one of them as a
 *  report under the agency's own name; day 14 is the last note. */
export const COLD_AG = {
  subject: "your credit on {creditStore}",
  text: "Hi {firstName},\n\nI found {company} through your credit on {creditStore}.\n\n{period} we checked online stores{where} and found {count} with {problem}. It's the kind of problem an owner can't see from the inside, so it sits there quietly costing them sales, and it's exactly the {work} work you already do.\n\nI can send you five of them, free: the store, the problem and the evidence, so you can judge whether they're worth a call. Want them?\n\n{sig}",
};
export const FOLLOWUPS_AG = [
  "Hi {firstName}, rather than ask twice, I've attached five of them: stores{where} with {problem}, each with what we measured, where, and the date we checked. There are no contact details in the sample; those stay in the app.\n\n{sampleLine}If a pack like this every Monday would help, it's TightBucket Leads, with the contacts and a report under your own name for each store: {leadsUrl}\nThe first 50 agencies pay $29 a month for life with code FOUNDING29.\n\n{sig}",
  "Last note from me, {firstName}, and thank you for reading. If you ever want this week's stores{where} that need {work} work, reply 'leads' and I'll send them over.\n\nI won't email again.\n\n{sig}",
];
export const REPLY_AG = "Hi,\n\nHere they are: five stores{where} with {problem}, attached as a PDF, each with what we measured, where, and the date we checked.\n\n{sampleLine}If you'd like a pack like this every Monday, matched to the country and the work you choose, that's TightBucket Leads: {leadsUrl}\nThe first 50 agencies pay $29 a month for life with code FOUNDING29.\n\n{sig}";
export const LINKEDIN_AG = "Hi {firstName}, I found {company} through your credit on {creditStore}. {period} we found {count} online stores{where} with {problem}, which is {work} work you already do. Would five of them be useful? Free, with the evidence.";
/** "One of them as a report under your name" line, only when the sample report could be made. */
export const sampleLine = (url: string | null, company: string) => url ? `Here is one of them as a report under ${company}'s name, the way your prospect would see it: ${url}\n\n` : "";
/** A strict own-domain address (owner rule, same as DeskOS): agency mail goes only to an inbox on the agency's domain. */
export const onDomain = (email: string, domain: string) => {
  const host = (email.split("@")[1] || "").toLowerCase(), d = domain.toLowerCase().replace(/^www\./, "");
  return host === d || host.endsWith(`.${d}`);
};

/** Daily outreach per business (owner 2026-11-04, ramp chosen): 10 a day in week 1, 25 in week 2, 50 from week 3.
 *  Counts first touches and follow-ups (link replies are answers and don't count). OUTREACH_V2_START overrides the start. */
export function outreachRamp(now = new Date(), start = "2026-11-05"): number {
  const days = Math.floor((now.getTime() - Date.parse(start + "T00:00:00Z")) / 86_400_000);
  return days < 0 ? 0 : days < 7 ? 10 : days < 14 ? 25 : 50;
}

/** The brake: new first touches pause when the last 7 days show bounces > 5% or stop/no replies > 3% (20+ sends).
 *  Follow-ups to people already written to continue. Returns the reason, or "" when sending may go on. */
export function brakeReason(h: { sent7d: number; bounced7d: number; negative7d: number }[]): string {
  const sent = h.reduce((n, x) => n + x.sent7d, 0), bounced = h.reduce((n, x) => n + x.bounced7d, 0), neg = h.reduce((n, x) => n + x.negative7d, 0);
  if (sent < 20) return "";
  // owner 2026-11-04: a wrong address or missing domain is not a failure; it never brakes or pauses outreach (bounced kept for reporting)
  void bounced;
  if (neg / sent > 0.03) return `brake: ${neg} stop/no replies in ${sent} sends this week (over 3%)`;
  return "";
}

/** Cold mail already queued or sent today (first touches + follow-ups), for the ramp. */
export async function coldToday(env: Env, now = new Date()): Promise<number> {
  return Number((await first<{ n: number }>(env, "SELECT COUNT(*) AS n FROM outbox WHERE class = 'cold' AND status != 'skipped' AND created_at >= ?", now.toISOString().slice(0, 10)))?.n ?? 0);
}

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
  B: "Hi {firstName}, I noticed {leak} on {domain}{metricText}. Wrote it up with the fix here: {reportUrl}. Happy to answer questions.",
};

export const linkedinSearchUrl = (module: Module, company: string) =>
  `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`${TARGET_ROLES[module]} ${company}`)}`;

export async function vars(env: Env, companyId: number) {
  const a = await first<any>(env, "SELECT a.slug, a.score, a.module, a.domain, c.name FROM audits a JOIN companies c ON c.id = a.company_id WHERE a.company_id = ? AND a.created_at > datetime('now','-14 days') ORDER BY a.id DESC LIMIT 1", companyId);
  if (!a) return null;
  const fails = (await loadAudit(env, a.slug))?.findings.filter((f) => !f.pass) ?? []; // report order: failing, worst first
  const leak = leadFinding(fails);
  if (!leak) return null; // nothing worth a stranger's time → don't contact
  const more = fails.length - 1;
  const ph = phraseFor(leak, COST[a.module as Module] ?? COST.saas);
  return {
    slug: a.slug, module: a.module as Module, domain: a.domain, company: a.name || a.domain, score: a.score,
    label: MODULE_LABEL[a.module as Module].toLowerCase(), leak: ph.leak, leakShort: truncate(ph.leakShort, 40),
    metric: leak.metric, metricText: ph.metricText, fix: truncate(leak.fix, 160), reportUrl: `${env.SITE_URL}/r/${a.slug}?utm_source=outreach`, owner: signer(env), sig: signature(env), site: siteHost(env),
    cost: ph.cost,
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
  // owner 2026-11-04: follow-ups are owed to people already written to, so they go first; first touches get what is left
  let left = Math.max(0, outreachRamp(now) - await coldToday(env, now));
  const followups = !blocker && weekday && left > 0 ? await queueFollowups(env, now, left) : 0;
  left -= followups;
  const brake = !blocker ? brakeReason(await laneHealth(env)) : "";
  const lanes = !blocker && !brake && weekday && left > 0 ? await coldLanes(env) : [];
  for (const l of lanes) { l.room = Math.min(l.room, left); }
  const coldCap = Math.min(left, lanes.reduce((n, l) => n + l.room, 0));

  // 1) Top prospects without a fresh audit → audit jobs (picked up by the job cron slots).
  const needAudit = await all<any>(env, `SELECT c.id, c.domain, c.audience FROM companies c
    WHERE c.status = 'new' AND c.audience IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM audits a WHERE a.company_id = c.id AND a.created_at > datetime('now','-14 days'))
      AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.type = 'audit' AND j.status IN ('pending','running') AND json_extract(j.payload_json,'$.companyId') = c.id)
    ORDER BY c.priority DESC LIMIT 40`);
  for (const c of needAudit) await enqueueJob(env, "audit", { companyId: c.id, domain: c.domain, module: c.audience });

  // 2) Audited prospects → touches. Email when there's a published address and lane room; otherwise LinkedIn.
  // Agencies found through a store credit are written to about other stores, so their own score doesn't matter: the audit
  // of their site is how their published inbox is found.
  const ready = await all<any>(env, `SELECT c.id, c.name, c.domain, EXISTS (SELECT 1 FROM signals s WHERE s.company_id = c.id AND s.type = '${AGENCY_SIGNAL}') AS ag
    FROM companies c WHERE c.status = 'new' AND EXISTS (SELECT 1 FROM audits a WHERE a.company_id = c.id AND a.created_at > datetime('now','-14 days')
      AND (a.score < 85 OR EXISTS (SELECT 1 FROM signals s WHERE s.company_id = c.id AND s.type = '${AGENCY_SIGNAL}')))
    ORDER BY c.priority DESC LIMIT ?`, liCap + coldCap);
  let li = 0, cold = 0, agN = 0;
  const agCap = Number((await getSetting(env, "agency_daily_cap")) ?? 4);
  const perLane: Record<string, number> = {};
  for (const c of ready) {
    const ag = !!c.ag;
    if (ag && agN >= agCap) continue; // each agency costs ~10 D1 queries: a few a day keeps the run inside Free limits
    if (ag) agN++;
    const v: any = ag ? await agencyVars(env, c.id) : await vars(env, c.id);
    if (!v) continue;
    const d = String(c.domain).toLowerCase();
    let contact = coldCap && !NO_COLD_EMAIL_TLD.test(c.domain) ? await first<any>(env, `SELECT id, name, email FROM contacts WHERE company_id = ? AND kind = 'buyer' AND email IS NOT NULL AND verified >= 0
      AND NOT EXISTS (SELECT 1 FROM optouts o WHERE o.email = lower(contacts.email))${ag ? " AND (lower(email) LIKE ? OR lower(email) LIKE ?)" : ""}
      ORDER BY CASE email_source WHEN 'manual' THEN 0 WHEN 'optin' THEN 0 WHEN 'hunter' THEN 1 ELSE 2 END, COALESCE(quality, 1) DESC, id LIMIT 1`, c.id, ...(ag ? [`%@${d}`, `%.${d}`] : [])) : null;
    if (ag && contact && !onDomain(contact.email, c.domain)) contact = null;
    const lane = contact && cold < coldCap ? lanes.filter((l) => l.room > 0).sort((a, b) => b.room - a.room)[0] : undefined;
    if (contact && lane) {
      const firstName = (contact.name || "").split(" ")[0] || "there";
      let variant: string, t: { subject: string; text: string };
      if (ag) { variant = "AG1"; t = COLD_AG; }
      else if (lane.noLinks) { variant = c.id % 2 ? "P1" : "P2"; t = COLD_P[variant as "P1" | "P2"]; }
      else { variant = variantFor("cold_email_v1", c.id) as "A" | "B"; t = COLD[variant as "A" | "B"]; }
      const fv = { ...v, firstName, sig: signature(env, lane.noLinks) };
      const touch = await first<{ id: number }>(env, "INSERT INTO touches (company_id, contact_id, channel, step, variant, audit_slug, body, status, queued_for) VALUES (?, ?, 'email', 1, ?, ?, ?, 'queued', ?) RETURNING id",
        c.id, contact.id, variant, v.slug || null, t.subject, today());
      const qid = await enqueue(env, { to: contact.email, subject: fill(t.subject, fv), text: fill(t.text, fv), cls: "cold", sendAfter: nextSendTime(c.domain, now), contactId: contact.id, touchId: touch?.id, mailbox: lane.id });
      if (!qid && touch) await run(env, "UPDATE touches SET status = 'skipped' WHERE id = ?", touch.id);
      await run(env, "UPDATE companies SET status = 'contacted', updated_at = datetime('now') WHERE id = ?", c.id);
      if (qid) { cold++; lane.room--; perLane[lane.id] = (perLane[lane.id] ?? 0) + 1; } // a suppressed address doesn't use up room
    } else if (li < liCap) {
      const variant = ag ? "AG1" : variantFor("linkedin_msg_v1", c.id) as "A" | "B";
      await run(env, "INSERT INTO touches (company_id, channel, step, variant, audit_slug, body, status, queued_for) VALUES (?, 'linkedin', 1, ?, ?, ?, 'queued', ?)",
        c.id, variant, v.slug || null, fill(ag ? LINKEDIN_AG : LINKEDIN_MSG[variant as "A" | "B"], { ...v, firstName: "{firstName}" }), today());
      await run(env, "UPDATE companies SET status = 'queued', updated_at = datetime('now') WHERE id = ?", c.id);
      li++;
    }
  }
  return { auditJobs: needAudit.length, linkedin: li, cold, perLane, followups, ramp: outreachRamp(now), ...(blocker ? { coldBlocked: blocker } : {}), ...(brake ? { brake } : {}) };
}

/** Email follow-ups: step 2 on day 7 (with the link), step 3 on day 14 (last nudge), only if no reply. Same lane, same thread. */
export async function queueFollowups(env: Env, now = new Date(), limit = 60): Promise<number> {
  const due = await all<any>(env, `SELECT t.* FROM touches t WHERE t.channel = 'email' AND t.status = 'sent' AND t.step < 3
    AND t.sent_at < datetime('now', '-7 days')
    AND NOT EXISTS (SELECT 1 FROM touches t2 WHERE t2.contact_id = t.contact_id AND t2.step > t.step)
    AND NOT EXISTS (SELECT 1 FROM touches t3 WHERE t3.contact_id = t.contact_id AND t3.status IN ('replied','positive','skipped'))
    LIMIT 60`);
  const boxes = new Map(smtpMailboxes(env).map((m) => [m.id, m]));
  const okLanes = new Set<string>();
  if ((await getSetting(env, "google_status")) === "ok") okLanes.add("gmail");
  for (const id of boxes.keys()) if (usable(await getState(env, id))) okLanes.add(id);
  let n = 0;
  for (const t of due) {
    if (n >= limit) break;
    const contact = await first<any>(env, "SELECT id, name, email FROM contacts WHERE id = ? AND verified >= 0 AND email IS NOT NULL AND NOT EXISTS (SELECT 1 FROM optouts o WHERE o.email = lower(contacts.email))", t.contact_id);
    if (!contact) continue;
    const prev = await first<any>(env, "SELECT thread_id, subject, mailbox, rfc_message_id, references_hdr FROM outbox WHERE contact_id = ? AND class = 'cold' AND status = 'sent' ORDER BY id DESC LIMIT 1", contact.id);
    const lane = prev?.mailbox || "gmail";
    if (!okLanes.has(lane)) continue; // lane paused/disconnected: try again on a later day
    const ag = String(t.variant || "").startsWith("AG");
    const v: any = ag ? await agencyVars(env, t.company_id) : await vars(env, t.company_id);
    if (!v) continue;
    if (ag && t.step === 1) v.sampleLine = sampleLine(await sampleReportUrl(env, t.company_id), v.company);
    const noLinks = boxes.get(lane)?.noLinks ?? false;
    const text = fill(ag ? FOLLOWUPS_AG[t.step - 1] : (noLinks ? FOLLOWUPS_P : FOLLOWUPS)[t.step - 1], { ...v, firstName: (contact.name || "").split(" ")[0] || "there", sig: signature(env, noLinks) });
    const touch = await first<{ id: number }>(env, "INSERT INTO touches (company_id, contact_id, channel, step, variant, audit_slug, status, queued_for) VALUES (?, ?, 'email', ?, ?, ?, 'queued', ?) RETURNING id",
      t.company_id, contact.id, t.step + 1, t.variant, v.slug || null, today());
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

/**
 * The copy deck: the prospects worth contacting today, with the message already written.
 *
 * Reading this sends nothing and queues nothing. The owner copies a message, sends it from their own inbox or
 * LinkedIn, then taps "Sent" — which records the touch and flips the company to 'contacted', so the automatic
 * lane never contacts the same business twice (buildDailyQueue only picks up status = 'new').
 *
 * Worst scores first: the lower the score, the more it is leaking, and the easier the sale.
 */
export interface DeckItem {
  companyId: number; domain: string; company: string; module: Module; score: number; auditedAt: string;
  reportUrl: string;
  contact: { id: number; name: string | null; email: string | null; role: string | null } | null;
  leak: { title: string; metric: string; fix: string; severity: string } | null;
  /** Up to 3 failing findings, worst first. The first is the pitch; the rest are fallbacks if it doesn't fit. */
  findings: { title: string; metric: string; fix: string }[];
  otherFindings: number;
  email: { to: string; subject: string; body: string } | null;
  linkedin: { searchUrl: string; body: string };
}

const failingCount = async (env: Env, slug: string) => (await loadAudit(env, slug))?.findings.filter((f) => !f.pass).length ?? 0;

export async function outreachDeck(env: Env, limit = 60, opts: { module?: Module; withEmailOnly?: boolean } = {}): Promise<DeckItem[]> {
  const rows = await all<any>(env, `SELECT c.id, c.domain, c.name, a.slug, a.score, a.module, a.created_at
    FROM companies c
    JOIN audits a ON a.company_id = c.id
   WHERE c.status = 'new'
     AND a.score IS NOT NULL AND a.score < 85
     AND a.created_at > datetime('now','-14 days')
     AND NOT EXISTS (SELECT 1 FROM touches t WHERE t.company_id = c.id AND t.status IN ('queued','sent','accepted'))
     AND NOT EXISTS (SELECT 1 FROM bot_optouts b WHERE b.domain = c.domain)
     AND NOT EXISTS (SELECT 1 FROM signals s WHERE s.company_id = c.id AND s.type = '${AGENCY_SIGNAL}')
     ${opts.module ? "AND a.module = ?" : ""}
   ORDER BY a.score ASC, c.priority DESC, a.id DESC
   LIMIT ?`, ...(opts.module ? [opts.module, limit] : [limit]));

  const out: DeckItem[] = [];
  for (const r of rows) {
    const v = await vars(env, r.id);
    if (!v) continue; // no failing finding → nothing worth saying
    const contact = await first<any>(env, `SELECT id, name, email, role FROM contacts
      WHERE company_id = ? AND kind = 'buyer' AND email IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM optouts o WHERE o.email = lower(contacts.email))
      ORDER BY CASE email_source WHEN 'manual' THEN 0 WHEN 'optin' THEN 0 WHEN 'hunter' THEN 1 ELSE 2 END,
               COALESCE(quality, 1) DESC, id LIMIT 1`, r.id);
    if (opts.withEmailOnly && !contact) continue;

    // The greeting is the only thing left for the human, and only when we don't know the name. Sending by hand
    // from the owner's own mailbox means a real link in the first touch is fine (no warm-up constraint applies).
    const firstName = (contact?.name || "").split(" ")[0] || "there";
    const fv = { ...v, firstName };
    const tpl = COLD[r.id % 2 ? "B" : "A"];
    const email = contact?.email
      ? { to: contact.email, subject: fill(tpl.subject, fv), body: fill(tpl.text, fv) }
      : null;
    const li = fill(LINKEDIN_MSG[r.id % 2 ? "B" : "A"], { ...fv, firstName: contact?.name ? firstName : "{firstName}" });

    out.push({
      companyId: r.id, domain: r.domain, company: v.company, module: v.module, score: r.score, auditedAt: r.created_at,
      reportUrl: v.reportUrl,
      contact: contact ? { id: contact.id, name: contact.name ?? null, email: contact.email ?? null, role: contact.role ?? null } : null,
      leak: { title: v.leak, metric: v.metric, fix: v.fix, severity: "high" },
      findings: ((await loadAudit(env, v.slug))?.findings ?? []).filter((f) => !f.pass).slice(0, 3)
        .map((f) => ({ title: f.title, metric: f.metric, fix: f.fix })),
      otherFindings: Math.max(0, (await failingCount(env, v.slug)) - 1),
      email,
      linkedin: { searchUrl: linkedinSearchUrl(v.module, v.company), body: li },
    });
  }
  return out;
}

/** Record that the owner sent a deck item by hand. Keeps the prospect out of the automatic lane. */
export async function markDeckSent(env: Env, companyId: number, channel: "email" | "linkedin" | "skip", contactId?: number | null): Promise<boolean> {
  const c = await first<{ id: number; domain: string }>(env, "SELECT id, domain FROM companies WHERE id = ?", companyId);
  if (!c) return false;
  const a = await first<{ slug: string }>(env, "SELECT slug FROM audits WHERE company_id = ? ORDER BY id DESC LIMIT 1", companyId);
  await run(env, `INSERT INTO touches (company_id, contact_id, channel, step, variant, audit_slug, body, status, queued_for, sent_at)
    VALUES (?, ?, ?, 1, 'manual', ?, '', ?, date('now'), datetime('now'))`,
    companyId, contactId ?? null, channel === "skip" ? "linkedin" : channel, a?.slug ?? null, channel === "skip" ? "skipped" : "sent");
  // "skip" retires the company so it never reappears in the deck or the automatic lane.
  await run(env, "UPDATE companies SET status = ?, updated_at = datetime('now') WHERE id = ?", channel === "skip" ? "retired" : "contacted", companyId);
  return true;
}

/** How much manual sending is lined up: the deck size and the LinkedIn reserve. Shown in the digest. */
export async function deckSummary(env: Env) {
  const deck = (await first<{ n: number }>(env, `SELECT COUNT(*) AS n FROM companies c
    WHERE c.status = 'new' AND EXISTS (SELECT 1 FROM audits a WHERE a.company_id = c.id AND a.score < 85 AND a.created_at > datetime('now','-14 days'))`))?.n ?? 0;
  const reserve = (await first<{ n: number }>(env, "SELECT COUNT(*) AS n FROM touches WHERE channel = 'linkedin' AND status = 'queued'"))?.n ?? 0;
  return { deck, reserve };
}
