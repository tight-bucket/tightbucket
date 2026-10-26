import type { Env } from "../env";
import { all, first, getSetting, logError, run } from "../lib/db";
import { fill } from "../lib/util";
import { classify, generate } from "../llm";
import { createDraft, getMessageMeta, listMessages, parseFromEmail } from "./gmail";
import { buildMime } from "./mime";
import { enqueue, optOut } from "./outbox";
import { baseVars } from "./sequences";
import { REPLY_FALLBACK } from "./templates";
import { BRAND } from "../brand";

export const INTENTS = ["interested", "pricing", "link_request", "not_now", "unsubscribe", "wrong_person", "question", "other"] as const;
export type Intent = (typeof INTENTS)[number];

/** Rule-first intent detection (cheap, deterministic); LLM only when rules don't decide. */
export function ruleIntent(subject: string, snippet: string): Intent | null {
  const t = `${subject} ${snippet}`.toLowerCase();
  if (/\b(unsubscribe|remove me|stop emailing|take me off|opt.?out)\b/.test(t)) return "unsubscribe";
  if (/\b(wrong person|not the right person|no longer (work|with)|left the company)\b/.test(t)) return "wrong_person";
  if (/\b(send (me )?the (link|report)|where.*(link|report)|share the (link|report)|link please)\b/.test(t)) return "link_request";
  if (/\b(how much|pricing|price|cost|quote)\b/.test(t)) return "pricing";
  if (/\b(not now|maybe later|next quarter|circle back|not a priority)\b/.test(t)) return "not_now";
  return null;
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
      const from = parseFromEmail(m.headers.from || "");
      if (/^(mailer-daemon|postmaster)@/.test(from) || /delivery status notification|undeliverable|address not found/i.test(m.headers.subject || "")) {
        await recordBounce(env, m.snippet, me);
        await run(env, "INSERT OR IGNORE INTO email_threads (gmail_message_id, gmail_thread_id, from_email, subject, snippet, intent, status) VALUES (?, ?, ?, ?, ?, 'bounce', 'auto')", id, m.threadId, from, m.headers.subject || "", m.snippet);
        continue;
      }
      if (!from || from === me || m.headers["auto-submitted"]?.startsWith("auto") || /bulk|list/.test(m.headers.precedence || "")) {
        await run(env, "INSERT OR IGNORE INTO email_threads (gmail_message_id, gmail_thread_id, from_email, subject, status) VALUES (?, ?, ?, ?, 'skipped')", id, m.threadId, from, m.headers.subject || "");
        continue;
      }
      const contact = await first<{ id: number; company_id: number }>(env, "SELECT id, company_id FROM contacts WHERE lower(email) = ?", from.toLowerCase());
      const member = await first<{ id: number }>(env, "SELECT id FROM members WHERE lower(email) = ?", from.toLowerCase());
      const known = contact || member || (await first(env, "SELECT 1 FROM outbox WHERE to_email = ? AND status = 'sent'", from));
      if (!known) { // not a reply to us: leave for the human, don't spend LLM calls
        await run(env, "INSERT OR IGNORE INTO email_threads (gmail_message_id, gmail_thread_id, from_email, subject, snippet, status) VALUES (?, ?, ?, ?, ?, 'skipped')", id, m.threadId, from, m.headers.subject || "", m.snippet);
        continue;
      }
      const subject = m.headers.subject || "";
      const intent = ruleIntent(subject, m.snippet) ?? (await classify(env, `Subject: ${subject}\n\n${m.snippet}`, INTENTS,
        "Classify the intent of this reply to a sales/marketing email about a website audit report.", "other"));

      await run(env,
        `INSERT INTO email_threads (gmail_message_id, gmail_thread_id, rfc_message_id, from_email, subject, snippet, contact_id, member_id, intent, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'new')`,
        id, m.threadId, m.headers["message-id"] || null, from, subject, m.snippet, contact?.id ?? null, member?.id ?? null, intent);
      if (contact) await run(env, "UPDATE touches SET status = CASE WHEN ? IN ('interested','pricing','link_request') THEN 'positive' ELSE 'replied' END WHERE contact_id = ? AND status IN ('sent','accepted')", intent, contact.id);

      await act(env, { id, threadId: m.threadId, rfcId: m.headers["message-id"], refs: m.headers.references, from, subject, snippet: m.snippet, intent, contactId: contact?.id ?? null, companyId: contact?.company_id ?? null, me });
      n++;
    } catch (e) { await logError(env, "triage", e); }
  }
  return n;
}

async function act(env: Env, x: { id: string; threadId: string; rfcId?: string; refs?: string; from: string; subject: string; snippet: string; intent: Intent; contactId: number | null; companyId: number | null; me: string }) {
  const reSubject = x.subject.toLowerCase().startsWith("re:") ? x.subject : `Re: ${x.subject}`;
  const vars: Record<string, unknown> = { ...baseVars(env) };
  if (x.companyId) {
    const a = await first<{ slug: string }>(env, "SELECT slug FROM audits WHERE company_id = ? ORDER BY id DESC LIMIT 1", x.companyId);
    if (a) vars.reportUrl = `${env.SITE_URL}/r/${a.slug}`;
  }
  switch (x.intent) {
    case "unsubscribe":
      await optOut(env, x.from, "reply");
      await run(env, "UPDATE email_threads SET status = 'auto' WHERE gmail_message_id = ?", x.id);
      return;
    case "wrong_person":
      await optOut(env, x.from, "wrong_person");
      await run(env, "UPDATE email_threads SET status = 'auto' WHERE gmail_message_id = ?", x.id);
      return;
    case "not_now":
      await run(env, "UPDATE email_threads SET status = 'auto' WHERE gmail_message_id = ?", x.id);
      if (x.companyId) await run(env, "UPDATE companies SET status = 'retired', updated_at = datetime('now') WHERE id = ?", x.companyId); // re-eligible after 90d via score.ts
      return;
    case "link_request":
      if (vars.reportUrl) { // safe to automate: deterministic content
        await enqueue(env, { to: x.from, subject: reSubject, text: fill(REPLY_FALLBACK.link_request, vars), cls: "reply", threadId: x.threadId, inReplyTo: x.rfcId, references: x.refs ? `${x.refs} ${x.rfcId}` : x.rfcId, contactId: x.contactId });
        await run(env, "UPDATE email_threads SET status = 'auto' WHERE gmail_message_id = ?", x.id);
        return;
      }
      return draftForHuman(env, x, vars, reSubject); // no report found → human drafts
    default:
      return draftForHuman(env, x, vars, reSubject);
  }
}

async function draftForHuman(env: Env, x: Parameters<typeof act>[1], vars: Record<string, unknown>, reSubject: string) {
  // Draft (never auto-send) a reply in Gmail for the human to review and send in one tap.
  const suggestion = (await generate(env, {
    system: `You draft short, friendly, plain-text email replies for ${env.OWNER_NAME} of ${BRAND.name} (website leak audits; Free/Pro/Agency plans on Whop; fixed-price Fix Sprints). Max 80 words. No invented facts or prices. Sign as ${env.OWNER_NAME}.`,
    prompt: `Intent: ${x.intent}\nKnown report link: ${vars.reportUrl ?? "none"}\nTheir message (snippet): ${x.snippet}`,
    maxTokens: 220,
    priority: "interactive", // a real person is waiting on this reply
  })) ?? fill(REPLY_FALLBACK[x.intent] ?? REPLY_FALLBACK.question, vars);
  let draftId: string | null = null;
  try {
    const mime = buildMime({ from: x.me, fromName: env.OWNER_NAME, to: x.from, subject: reSubject, text: suggestion, inReplyTo: x.rfcId, references: x.refs ? `${x.refs} ${x.rfcId}` : x.rfcId });
    draftId = (await createDraft(env, mime, x.threadId)).id;
  } catch (e) { await logError(env, "triage_draft", e); }
  await run(env, "UPDATE email_threads SET suggested_reply = ?, draft_id = ?, status = ? WHERE gmail_message_id = ?", suggestion, draftId, draftId ? "drafted" : "new", x.id);

}

export async function inboxQueue(env: Env) {
  return all(env, "SELECT * FROM email_threads WHERE status IN ('new','drafted') ORDER BY id DESC LIMIT 50");
}

/** Bounce notices quote the failed address in the snippet; mark the contact undeliverable (feeds bounce-rate gate). */
async function recordBounce(env: Env, snippet: string, me: string) {
  // First address in the notice that ISN'T ours (bounces often quote our own address too).
  const email = (snippet.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? []).map((e) => e.toLowerCase()).find((e) => e !== me && !/^(mailer-daemon|postmaster)@/.test(e));
  if (!email) return;
  await run(env, "UPDATE contacts SET verified = -1 WHERE lower(email) = ?", email);
  await run(env, "INSERT OR IGNORE INTO optouts (email, source) VALUES (?, 'bounce')", email);
  await run(env, "UPDATE outbox SET error = 'bounced' WHERE id = (SELECT id FROM outbox WHERE to_email = ? AND status = 'sent' ORDER BY id DESC LIMIT 1)", email);
}
