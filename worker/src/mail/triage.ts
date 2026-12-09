import type { Env } from "../env";
import { all, first, getSetting, logError, run } from "../lib/db";
import { fill } from "../lib/util";
import { classify, generate } from "../llm";
import { createDraft, getMessageMeta, listMessages, parseFromEmail } from "./gmail";
import { buildMime } from "./mime";
import { enqueue, optOut } from "./outbox";
import { baseVars } from "./sequences";
import { REPLY_FALLBACK } from "./templates";
import { agencyVars, isAgency, sampleReportUrl } from "../growth/agencies";
import { REPLY_AG, sampleLine } from "../outreach";
import { BRAND } from "../brand";
import { signer } from "../lib/identity";
import { deleteDataFor } from "../lib/privacy";
import { notifyOwner } from "../lib/notify";
import { ImapError, ImapSession } from "./imap";
import { classifyInbound, type InboundKind } from "./inbound";
import { addrOf, bodyText, failedRecipient, freshText, isAutoReply, isBounce, parseHeaders, snippetOf } from "./parse";
import { enforceLaneHealth, getState, pauseMailbox, smtpMailboxes, type MailboxConfig } from "./mailboxes";

export const INTENTS = ["interested", "pricing", "link_request", "not_now", "unsubscribe", "wrong_person", "question", "other"] as const;
export type Intent = (typeof INTENTS)[number];

/** The reply's own words, before any quoted original (works on Gmail's one-line snippets too). */
/** An explicit erasure request ("delete my data", "erase my details", "remove all my information", "GDPR deletion").
 *  Deletion is irreversible, so a bare "delete" in an unsubscribe reply ("how do I delete a monitor?") never triggers it. */
export function wantsErasure(subject: string, own: string): boolean {
  // Our link-free footer promises: reply "delete" and we erase your details.
  if (/^(please\s+)?(delete|erase)(\s+(me|it|them|please))?[\s.!]*$/i.test(own.trim())) return true;
  const t = `${subject} ${own}`;
  return /\b(delete|erase|remove|wipe|purge)\s+(all\s+)?(of\s+)?(my|our)\s+(personal\s+)?(data|details|info|information|records|contact details|email address)\b/i.test(t)
    || /\b(right to (be forgotten|erasure)|gdpr (deletion|erasure|request))\b/i.test(t);
}
const ownWords = (s: string) => freshText(s).split(/\s(?:On\s.{4,90}wrote:|-----Original Message-----|From:\s)/i)[0].trim();

/** Rule-first intent detection (cheap, deterministic); LLM only when rules don't decide. */
export function ruleIntent(subject: string, snippet: string): Intent | null {
  // Rules read the reply's OWN words, never the quoted original: our footer ("delete my data", "unsubscribe") and our
  // pitch ("cost", "the report") are quoted back in most replies. The subject counts only for the unsubscribe rule,
  // because a mailto List-Unsubscribe arrives as subject "unsubscribe" with an empty body; a reply's subject just
  // repeats ours ("Re: … cost …"), so it must not decide pricing/link_request.
  const own = ownWords(snippet).toLowerCase();
  const t = own;
  const subj = subject.toLowerCase().replace(/^((re|fwd?|aw|sv)\s*:\s*)+/i, "");
  if (/\b(unsubscribe|remove me|stop emailing|take me off|opt.?out|delete my (data|details|info))\b/.test(`${subj} ${own}`)) return "unsubscribe";
  // Our link-free footer says: reply "no" to stop, "delete" to erase. Short replies only.
  if (own.length <= 60 && /^(no|nope|no thanks?|no thank you|not interested|delete|stop|pass)\b[\s.!]*$/.test(own)) return "unsubscribe";
  if (own.length <= 160 && /\b(stop|not interested|no thanks|don'?t (email|contact|write|message)|do not (email|contact|write|message))\b/.test(own)) return "unsubscribe";
  if (/\b(wrong person|not the right person|no longer (work|with)|left the company)\b/.test(t)) return "wrong_person";
  if (/\b(send (me )?the (link|report)|where.*(link|report)|share the (link|report)|link please)\b/.test(t)) return "link_request";
  if (/\b(how much|pricing|price|cost|quote)\b/.test(t)) return "pricing";
  if (/\b(not now|maybe later|next quarter|circle back|not a priority)\b/.test(t)) return "not_now";
  // Answer to a permission ask ("Want me to send it?"): a short yes = send the report.
  if (own.length <= 160 && /^(hi|hey|hello)?[^a-z]{0,3}\b(yes|yep|yeah|yup|sure|ok|okay|please|go ahead|send (it|it over|over|away|me)|sounds good|absolutely|definitely|why not|of course|i'?d (like|love)|would (like|love)|happy to (see|take a look)|interested)\b/i.test(own.replace(/^(hi|hey|hello)[^\n,.!]*[,.!\n]\s*/i, ""))) return "link_request";
  return null;
}

/** A reply as seen by triage, whatever mailbox it arrived in. */
export interface Inbound {
  key: string;                 // unique per message (Gmail id, or "<mailbox>:<folder>:<uidvalidity>:<uid>")
  mailbox: string | null;      // null = Gmail
  threadId: string | null;     // Gmail thread id (SMTP lanes thread by RFC headers)
  rfcId?: string; refs?: string;
  from: string; subject: string; snippet: string;
  bounce: boolean; failed?: string | null; auto: boolean;
  /** Shared classifier (owner 2026-11-04): soft/gone delivery problems end the sequence quietly and never count as stops. */
  kind?: InboundKind;
}

/** Poll Gmail for new inbound replies (requires GMAIL_MODE=modify + gmail.modify scope). */
export async function pollInbox(env: Env, max = 15): Promise<number> {
  if (env.GMAIL_MODE !== "modify" || (await getSetting(env, "google_status")) !== "ok") return 0;
  const me = ((await getSetting(env, "google_email")) || env.OWNER_EMAIL).toLowerCase();
  const list = await listMessages(env, "in:inbox newer_than:2d -from:me -category:promotions -category:social", max);
  let n = 0;
  for (const { id } of list.messages ?? []) {
    if (await first(env, "SELECT 1 FROM email_threads WHERE gmail_message_id = ?", id)) continue;
    try {
      const m = await getMessageMeta(env, id);
      const h = Object.fromEntries(Object.entries(m.headers).map(([k, v]) => [k.toLowerCase(), v]));
      const from = parseFromEmail(h.from || "");
      const kind = classifyInbound({ from, subject: h.subject || "", text: m.snippet, headers: h }).kind;
      const bounce = /^(mailer-daemon|postmaster)@/.test(from) || /delivery status notification|undeliverable|address not found/i.test(h.subject || "")
        || (kind === "bounce");
      if (await ingest(env, {
        key: id, mailbox: null, threadId: m.threadId, rfcId: h["message-id"], refs: h.references, from, subject: h.subject || "", snippet: m.snippet,
        bounce, failed: bounce ? failedRecipient({}, m.snippet, [me]) : null, auto: !bounce && (!from || from === me || isAutoReply(h) || kind === "auto"), kind,
      }, [me])) n++;
    } catch (e) { await logError(env, "triage", e); }
  }
  return n;
}

/** Poll SMTP/IMAP inbox and spam with independent resumable cursors.
 * This is partial history only, not a certificate of complete suppression coverage. */
export async function pollMailboxes(env: Env, maxPerFolder = 8): Promise<number> {
  let n = 0;
  for (const cfg of smtpMailboxes(env)) {
    try { n += await pollOne(env, cfg, Math.min(40,Math.max(1,maxPerFolder))); }
    catch (e) {
      if (e instanceof ImapError && e.failure === "auth") await pauseMailbox(env, cfg.id, `IMAP login rejected (${e.message.slice(0, 120)}). Update MAILBOX_${cfg.id.toUpperCase()}_PASS, then resume.`);
      else await logError(env, `imap:${cfg.id}`, e);
    }
  }
  return n;
}

export async function historyCursorKey(cfg: MailboxConfig, folder: string): Promise<string> {
  // Bind cursors to the actual mailbox identity and folder, not just a reusable lane ID.
  const data = new TextEncoder().encode(`${cfg.user.toLowerCase()}\0${folder}`);
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return `imap-history-v2:${cfg.id}:${Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('')}`;
}
async function pollOne(env: Env, cfg: MailboxConfig, maxPerFolder: number): Promise<number> {
  const ours = [cfg.user, ...(await ownAddresses(env))];
  const s = await ImapSession.open({ host: cfg.imapHost, port: cfg.imapPort, user: cfg.user, pass: cfg.pass });
  let n = 0;
  try {
    for (const folder of [...new Set(["INBOX", cfg.spamFolder])]) {
      const key = await historyCursorKey(cfg,folder);
      const previous = await getSetting(env,key);
      let mark: {v:number;u:number;historyThrough:number} | null = null;
      if (previous) {
        try { const p = JSON.parse(previous); if (Number.isSafeInteger(p.v) && p.v > 0 && Number.isSafeInteger(p.u) && p.u >= 0 && Number.isSafeInteger(p.historyThrough) && p.historyThrough >= 0) mark = p; } catch { /* safely restart */ }
      }
      // A folder failure is never silently reported as complete coverage.
      const box = await s.examine(folder);
      if (!Number.isSafeInteger(box.uidValidity) || box.uidValidity < 1 || !Number.isSafeInteger(box.uidNext) || box.uidNext < 1) throw new Error('invalid IMAP UID metadata');
      if (mark?.v === box.uidValidity && mark.u >= box.uidNext) throw new Error('inconsistent IMAP cursor');
      const same = mark?.v === box.uidValidity;
      const from = same ? mark!.u + 1 : 1;
      const historyThrough = same ? mark!.historyThrough : box.uidNext - 1;
      const found = await s.uidSearch(`UID ${from}:*`);
      if (!Array.isArray(found) || found.some(u=>!Number.isSafeInteger(u)||u<1)) throw new Error('invalid IMAP search');
      const uids = found.filter(u=>u>=from && u<box.uidNext).sort((a,b)=>a-b).slice(0,maxPerFolder);
      const messages = await s.fetch(uids);
      if (messages.length !== uids.length || new Set(messages.map(m=>m.uid)).size !== uids.length ||
          uids.some(u=>!messages.some(m=>m.uid===u)) || messages.some(m=>!m.header || !(m.text instanceof Uint8Array)))
        throw new Error('incomplete IMAP fetch');
      for (const msg of messages.sort((a,b)=>a.uid-b.uid)) {
        const h = parseHeaders(msg.header);
        const text = bodyText(h["content-type"] || "text/plain", h["content-transfer-encoding"] || "", msg.text);
        const fromAddr = addrOf(h.from || "");
        const kind = classifyInbound({ from:fromAddr, subject:h.subject || "", text, headers:h }).kind;
        const bounce = isBounce(h) || kind === "bounce";
        const own = freshText(text);
        if (await ingest(env, {
          key:`${key}:${box.uidValidity}:${msg.uid}`, mailbox:cfg.id, threadId:null,
          rfcId:h["message-id"], refs:h.references, from:fromAddr, subject:h.subject || "",
          snippet:snippetOf(bounce ? text : own || text, 500), bounce,
          failed:bounce ? failedRecipient(h,text,ours) : null,
          auto:!bounce && (!fromAddr || ours.includes(fromAddr) || isAutoReply(h) || kind === "auto"), kind,
        }, ours, msg.uid <= historyThrough)) n++;
      }
      const after = await s.examine(folder);
      if (after.uidValidity !== box.uidValidity) throw new Error('IMAP UIDVALIDITY changed during scan');
      const u = uids.length ? Math.max(...uids) : box.uidNext - 1;
      const value = JSON.stringify({v:box.uidValidity,u,historyThrough});
      // Independent CAS prevents overlapping polls from overwriting progress or a lane pause.
      const saved = previous === null
        ? await run(env,"INSERT OR IGNORE INTO settings(key,value,updated_at) VALUES (?,?,datetime('now'))",key,value)
        : await run(env,"UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=? AND value=?",value,key,previous);
      if (!saved.success || !Number(saved.meta?.changes ?? 0)) throw new Error('IMAP cursor changed concurrently');
    }
  } finally { await s.logout(); }
  return n;
}

async function ownAddresses(env: Env): Promise<string[]> {
  return [(await getSetting(env, "google_email")) || "", env.OWNER_EMAIL || "", ...smtpMailboxes(env).map((m) => m.user)].map((e) => e.toLowerCase()).filter(Boolean);
}

/** Store + classify + act on one inbound message. Returns true when it was a real reply that got handled. */
export async function ingest(env: Env, m: Inbound, ours: string[], historyOnly = false): Promise<boolean> {
  const existing = await first(env, "SELECT 1 FROM email_threads WHERE gmail_message_id = ?", m.key);
  const base = [m.key, m.threadId, m.rfcId || null, m.from, m.subject.slice(0, 300), m.snippet.slice(0, 1000), m.mailbox, m.refs?.slice(0, 900) || null] as const;
  const insert = (intent: string | null, status: string, contactId: number | null = null, memberId: number | null = null) => run(env,
    `INSERT OR IGNORE INTO email_threads (gmail_message_id, gmail_thread_id, rfc_message_id, from_email, subject, snippet, mailbox, references_hdr, contact_id, member_id, intent, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, ...base, contactId, memberId, intent, status);

  if (m.kind === "soft" || m.kind === "gone") {
    // Full mailbox, temporary refusal, unmonitored inbox, person left: not a stop and not a bounce. End quietly.
    const target = m.bounce ? m.failed : m.from;
    if (target) await recordUndeliverable(env, target);
    if (!existing) await insert("undeliverable", "auto");
    return false;
  }
  if (m.bounce) {
    if (m.failed) await recordBounce(env, m.failed);
    if (!existing) await insert("bounce", "auto");
    if (m.mailbox) await enforceLaneHealth(env, m.mailbox);
    return false;
  }
  if (m.auto || ours.includes(m.from)) { if (!existing) await insert(null, "skipped"); return false; }

  const contact = await first<{ id: number; company_id: number }>(env, "SELECT id, company_id FROM contacts WHERE lower(email) = ?", m.from);
  const member = await first<{ id: number }>(env, "SELECT id FROM members WHERE lower(email) = ?", m.from);
  const known = contact || member || (await first(env, "SELECT 1 FROM outbox WHERE to_email = ? AND status = 'sent'", m.from));
  if (!known) { if (!existing) await insert(null, "skipped"); return false; } // do not suppress unrelated senders

  const rule = (m.kind === "stop" ? "unsubscribe" : null) ?? ruleIntent(m.subject, m.snippet);
  // A stop must be durable even if a previous run inserted a thread and crashed before action.
  if (rule === "unsubscribe" || rule === "wrong_person") await optOut(env,m.from,historyOnly ? "historical-reply" : "reply");
  if (existing && !historyOnly) return false;
  const intent = rule ?? (historyOnly ? "other" : await classify(env, `Subject: ${m.subject}\n\n${m.snippet}`, INTENTS,
    "Classify the intent of this reply to a sales/marketing email about a website audit report.", "other"));
  if (historyOnly) {
    // Backfill must never fire automated replies to old conversations. Keep them
    // for human review, and hold any queued cold/nurture continuation first.
    await run(env,"UPDATE outbox SET status='skipped', error='historical reply' WHERE lower(to_email)=? AND status='pending' AND class IN ('cold','nurture')",m.from.toLowerCase());
    if (contact) await run(env,"UPDATE touches SET status='replied' WHERE contact_id=? AND status IN ('queued','sent','accepted')",contact.id);
    if (!existing) await insert(intent,"new",contact?.id ?? null,member?.id ?? null);
    return !existing;
  }
  await insert(intent, "new", contact?.id ?? null, member?.id ?? null);
  if (contact) await run(env, "UPDATE touches SET status = CASE WHEN ? IN ('interested','pricing','link_request') THEN 'positive' ELSE 'replied' END WHERE contact_id = ? AND status IN ('sent','accepted')", intent, contact.id);
  await act(env, { ...m, intent, contactId: contact?.id ?? null, companyId: contact?.company_id ?? null });
  return true;
}

const AG_ANSWERS: Intent[] = ["link_request", "interested", "pricing", "question", "other"];
type Acted = Inbound & { intent: Intent; contactId: number | null; companyId: number | null };

async function act(env: Env, x: Acted) {
  const reSubject = x.subject.toLowerCase().startsWith("re:") ? x.subject : `Re: ${x.subject}`;
  const vars: Record<string, unknown> = { ...baseVars(env) };
  if (x.companyId) {
    const a = await first<{ slug: string; domain: string }>(env, "SELECT slug, domain FROM audits WHERE company_id = ? ORDER BY id DESC LIMIT 1", x.companyId);
    if (a) { vars.reportUrl = `${env.SITE_URL}/r/${a.slug}`; vars.domain = a.domain; }
  }
  const done = () => run(env, "UPDATE email_threads SET status = 'auto' WHERE gmail_message_id = ?", x.key);
  const refs = x.refs ? `${x.refs} ${x.rfcId ?? ""}`.trim() : x.rfcId;
  // Agencies (build step 4): any real reply gets the sample pack once, in-thread, with the PDF attached (the reply row
  // carries the agency touch only so the outbox can attach it). Anything else they asked still goes to the owner.
  if (x.companyId && x.contactId && AG_ANSWERS.includes(x.intent) && (await isAgency(env, x.companyId))) {
    const touch = await first<{ id: number }>(env, "SELECT id FROM touches WHERE contact_id = ? AND variant LIKE 'AG%' ORDER BY id DESC LIMIT 1", x.contactId);
    const already = await first(env, "SELECT 1 AS x FROM outbox WHERE class = 'reply' AND contact_id = ? AND touch_id IS NOT NULL LIMIT 1", x.contactId);
    const v = touch ? await agencyVars(env, x.companyId) : null;
    let sent = false;
    if (touch && v && !already) {
      const url = await sampleReportUrl(env, x.companyId);
      if (url) vars.reportUrl = url;
      const queued = await enqueue(env, { to: x.from, subject: reSubject, text: fill(REPLY_AG, { ...vars, ...v, sampleLine: sampleLine(url, String(v.company)) }), cls: "reply",
        threadId: x.threadId, inReplyTo: x.rfcId, references: refs, contactId: x.contactId, touchId: touch.id, mailbox: x.mailbox ?? "gmail" });
      if (queued) {
        await notifyOwner(env, { title: `✅ ${x.from} (agency) replied`, message: `Sample pack queued for delivery (${v.domain}); delivery is not confirmed.\n"${x.snippet.slice(0, 200)}"\nIf they want it weekly, set them up on Leads.`, priority: 3, tags: ["white_check_mark"] });
        sent = true;
      }
    }
    if (x.intent === "link_request" && (sent || already)) return done();
    return draftForHuman(env, x, vars, reSubject, refs);
  }
  switch (x.intent) {
    case "unsubscribe":
      await optOut(env, x.from, "reply");
      if (wantsErasure(x.subject, ownWords(x.snippet))) await deleteDataFor(env, x.from);
      await done();
      if (x.mailbox) await enforceLaneHealth(env, x.mailbox);
      return;
    case "wrong_person":
      await optOut(env, x.from, "wrong_person");
      return done();
    case "not_now":
      await done();
      if (x.companyId) await run(env, "UPDATE companies SET status = 'retired', updated_at = datetime('now') WHERE id = ?", x.companyId); // re-eligible after 90d via score.ts
      return;
    case "link_request":
      if (vars.reportUrl) { // safe to automate: deterministic content, sent in-thread from the same mailbox
        const queued = await enqueue(env, { to: x.from, subject: reSubject, text: fill(REPLY_FALLBACK.link_request, vars), cls: "reply", threadId: x.threadId, inReplyTo: x.rfcId, references: refs, contactId: x.contactId, mailbox: x.mailbox ?? "gmail" });
        if (!queued) return draftForHuman(env, x, vars, reSubject, refs);
        await done();
        await notifyOwner(env, { title: `✅ ${x.from} said yes`, message: `Report queued for delivery${vars.domain ? ` (${vars.domain})` : ""}; delivery is not confirmed.\n"${x.snippet.slice(0, 200)}"\nWatch for their next reply.`, priority: 3, tags: ["white_check_mark"] });
        return;
      }
      return draftForHuman(env, x, vars, reSubject, refs); // no report found → human drafts
    default:
      // owner 2026-11-04: the first touch had no link, so any real reply (interest, a question, pricing) gets the link
      // once, in-thread, straight away; the owner still gets the drafted answer for whatever else they asked.
      if (vars.reportUrl && ["interested", "pricing", "question", "other"].includes(x.intent)
        && !(await first<{ x: number }>(env, "SELECT 1 AS x FROM outbox WHERE class = 'reply' AND lower(to_email) = lower(?) AND body_text LIKE '%/r/%' LIMIT 1", x.from))) {
        await enqueue(env, { to: x.from, subject: reSubject, text: fill(REPLY_FALLBACK.link_request, vars), cls: "reply", threadId: x.threadId, inReplyTo: x.rfcId, references: refs, contactId: x.contactId, mailbox: x.mailbox ?? "gmail" });
      }
      return draftForHuman(env, x, vars, reSubject, refs);
  }
}

async function draftForHuman(env: Env, x: Acted, vars: Record<string, unknown>, reSubject: string, refs?: string) {
  const suggestion = (await generate(env, {
    system: `You draft short, friendly, plain-text email replies for ${signer(env)} of ${BRAND.name} (free website leak audits and monitoring; for agencies, TightBucket Leads at $49/mo and Leads Pro at $99/mo on Whop, founding code FOUNDING29 for $29/mo for life). Max 80 words. No invented facts or prices. Sign as ${signer(env)}.`,
    prompt: `Intent: ${x.intent}\nKnown report link: ${vars.reportUrl ?? "none"}\nTheir message (snippet): ${x.snippet}`,
    maxTokens: 220,
    priority: "interactive", // a real person is waiting on this reply
  })) ?? fill(REPLY_FALLBACK[x.intent] ?? REPLY_FALLBACK.question, vars);
  // Gmail threads get a ready draft in Gmail; SMTP-lane threads are answered from the cockpit (same mailbox).
  let draftId: string | null = null;
  if (!x.mailbox) {
    try {
      const me = ((await getSetting(env, "google_email")) || env.OWNER_EMAIL).toLowerCase();
      const mime = buildMime({ from: me, fromName: signer(env), to: x.from, subject: reSubject, text: suggestion, inReplyTo: x.rfcId, references: refs });
      draftId = (await createDraft(env, mime, x.threadId)).id;
    } catch (e) { await logError(env, "triage_draft", e); }
  }
  await run(env, "UPDATE email_threads SET suggested_reply = ?, draft_id = ?, status = ? WHERE gmail_message_id = ?", suggestion, draftId, draftId ? "drafted" : "new", x.key);
  const hot = x.intent === "interested" || x.intent === "pricing";
  await notifyOwner(env, {
    title: `${hot ? "🔥 " : ""}Reply from ${x.from} (${x.intent})`,
    message: `"${x.snippet.slice(0, 300)}"\nA suggested answer is waiting in the cockpit Inbox.`,
    priority: hot ? 5 : 4, tags: [hot ? "fire" : "email"],
  });
}

export async function inboxQueue(env: Env) {
  return all(env, "SELECT * FROM email_threads WHERE status IN ('new','drafted') ORDER BY id DESC LIMIT 50");
}

/** A bounced address: mark the contact undeliverable, suppress it, and count the bounce against the lane that sent. */
/** A delivery problem that is not the address's fault (full, temporary, unmonitored, left): stop writing, count nothing. */
export async function recordUndeliverable(env: Env, email: string) {
  const e = email.toLowerCase();
  const sent = await first<{ id: number }>(env, "SELECT id FROM outbox WHERE to_email = ? AND status = 'sent' ORDER BY id DESC LIMIT 1", e);
  if (!sent) return;
  await run(env, "INSERT OR IGNORE INTO optouts (email, source) VALUES (?, 'undeliverable')", e);
  await run(env, "UPDATE outbox SET error = 'undeliverable' WHERE id = ? AND error IS NULL", sent.id);
}

export async function recordBounce(env: Env, email: string) {
  const e = email.toLowerCase();
  // Act only on an address we actually sent to: the DSN parser's fallback can pick up an unrelated address quoted in
  // the bounce text, and opting that out (or marking a contact dead) would be wrong.
  const sent = await first<{ id: number }>(env, "SELECT id FROM outbox WHERE to_email = ? AND status = 'sent' ORDER BY id DESC LIMIT 1", e);
  if (!sent) return;
  await run(env, "UPDATE contacts SET verified = -1 WHERE lower(email) = ?", e);
  await run(env, "INSERT OR IGNORE INTO optouts (email, source) VALUES (?, 'bounce')", e);
  await run(env, "UPDATE outbox SET error = 'bounced' WHERE id = ?", sent.id);
}
