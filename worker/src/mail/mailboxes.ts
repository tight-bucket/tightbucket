import type { Env } from "../env";
import { all, getSetting, setSetting } from "../lib/db";
import { safeJson } from "../lib/util";
import { notifyOwner } from "../lib/notify";
import { CLASS_PRIORITY, type MailClass } from "./budget";
import { BRAND } from "../brand";

/** Sending lanes. "gmail" is the optional Gmail API lane (needs a Google Cloud OAuth client, so it stays off by
 *  default); every entry in MAILBOXES is an SMTP/IMAP mailbox. The default lane is a personal Gmail over
 *  SMTP 465 / IMAP 993 with an app password (docs/GMAIL.md): no Google Cloud project, no OAuth, no billing.
 *
 *  MAILBOXES = '[{"id":"gm1","provider":"gmail","fromName":"TightBucket","daily":20,"rampTo":60,"hourly":10}]'
 *  secrets:   MAILBOX_GM1_USER (the Gmail address), MAILBOX_GM1_PASS (16-character Google app password)
 *
 *  Google allows ~500 recipients per rolling 24 h, so a gmail lane's `hourly` is clamped to 18 (18 x 24 = 432).
 */
/** Provider presets: a lane names a provider instead of hosts; explicit fields still win. */
export const PROVIDERS: Record<string, { host: string; imapHost: string; spamFolder: string; hourlyMax: number }> = {
  gmail: { host: "smtp.gmail.com", imapHost: "imap.gmail.com", spamFolder: "[Gmail]/Spam", hourlyMax: 18 },
};

export interface MailboxConfig {
  id: string;
  provider: string;
  host: string;
  imapHost: string;
  smtpPort: number;
  imapPort: number;
  user: string;
  pass: string;
  fromName: string;
  /** Cold emails per day while warming up, and after `rampAfterDays` clean days. */
  daily: number;
  rampTo: number;
  rampAfterDays: number;
  /** Hard ceiling per rolling hour for everything this mailbox sends (provider limit minus headroom). */
  hourly: number;
  /** Classes this mailbox may carry. Cold always; the others only as a fallback while Gmail isn't connected. */
  classes: MailClass[];
  spamFolder: string;
  /** Plain-text, link-free first touches (permission ask). Default true: free/new mailboxes earn trust slowly. */
  noLinks: boolean;
}

export interface MailboxState {
  status: "ok" | "paused";
  reason?: string;
  since?: string;
  /** Provider asked us to slow down: no sends until then (ISO). */
  cooldownUntil?: string;
  firstSentAt?: string;
  lastPauseAt?: string;
  /** IMAP high-water marks per folder: { INBOX: { v: uidValidity, u: lastUid } } */
  imap?: Record<string, { v: number; u: number }>;
  lastPollOk?: string;
  placement?: { at: string; token?: string; toGmail?: string; fromGmail?: string };
}

const ID = /^[a-z][a-z0-9]{1,15}$/;

export function smtpMailboxes(env: Env): MailboxConfig[] {
  const raw = safeJson<any[]>(env.MAILBOXES, []);
  if (!Array.isArray(raw)) return [];
  const out: MailboxConfig[] = [];
  for (const m of raw) {
    const id = String(m?.id || "").toLowerCase();
    if (!ID.test(id) || id === "gmail" || out.some((o) => o.id === id)) continue;
    const key = id.toUpperCase();
    const vars = env as unknown as Record<string, string | undefined>;
    const user = (vars[`MAILBOX_${key}_USER`] || m.user || "").trim();
    // Google shows app passwords as four groups of four; the spaces are display only.
    const pass = (vars[`MAILBOX_${key}_PASS`] || "").replace(/\s+/g, "");
    const provider = String(m.provider || (!m.host || m.host === PROVIDERS.gmail.host ? "gmail" : "custom")).toLowerCase();
    const preset = PROVIDERS[provider];
    const host = String(m.host || preset?.host || "");
    if (!user || !pass || !host) continue; // not configured on this deployment
    const num = (v: unknown, d: number, max: number) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.min(n, max) : d; };
    const hourly = Math.min(num(m.hourly, 8, 60), preset?.hourlyMax ?? 60);
    const daily = num(m.daily, 25, 500);
    out.push({
      id, provider, host, imapHost: String(m.imapHost || preset?.imapHost || host), smtpPort: num(m.smtpPort, 465, 65535), imapPort: num(m.imapPort, 993, 65535),
      user: user.toLowerCase(), pass, fromName: String(m.fromName || (/REPLACE|YOUR_/i.test(env.OWNER_NAME || "") ? "" : env.OWNER_NAME) || BRAND.name).slice(0, 60),
      daily, rampTo: Math.max(daily, num(m.rampTo, daily, 500)), rampAfterDays: num(m.rampAfterDays, 14, 365),
      hourly,
      // Unknown class names (typos) would silently strand mail: keep only real classes, else the default set.
      classes: (() => { const c = Array.isArray(m.classes) ? m.classes.filter((x: unknown): x is MailClass => typeof x === "string" && x in CLASS_PRIORITY) : []; return c.length ? c : ["cold", "reply", "transactional", "digest"] as MailClass[]; })(),
      spamFolder: String(m.spamFolder || preset?.spamFolder || "INBOX/spam"),
      noLinks: m.noLinks !== false,
    });
  }
  return out;
}

export const mailboxById = (env: Env, id: string | null | undefined) => (id ? smtpMailboxes(env).find((m) => m.id === id) ?? null : null);

export async function getState(env: Env, id: string): Promise<MailboxState> {
  return { status: "ok", ...safeJson<Partial<MailboxState>>(await getSetting(env, `mbx:${id}`), {}) } as MailboxState;
}
/** setSetting skips the write when nothing changed (same JSON). */
export async function saveState(env: Env, id: string, s: MailboxState) {
  await setSetting(env, `mbx:${id}`, JSON.stringify(s));
}

export async function pauseMailbox(env: Env, id: string, reason: string, state?: MailboxState) {
  const s = state ?? (await getState(env, id));
  if (s.status === "paused" && s.reason === reason) return;
  const now = new Date().toISOString();
  Object.assign(s, { status: "paused", reason: reason.slice(0, 200), since: now, lastPauseAt: now });
  await saveState(env, id, s);
  await notifyOwner(env, { title: `Mailbox ${id} paused`, message: `${reason}\nCold email on this lane is stopped until you resume it in the cockpit (Health).`, priority: 4, tags: ["warning"], click: `${env.SITE_URL}/admin/#health` });
}

export async function resumeMailbox(env: Env, id: string) {
  const s = await getState(env, id);
  Object.assign(s, { status: "ok", reason: undefined, since: new Date().toISOString(), cooldownUntil: undefined });
  await saveState(env, id, s);
}

/** Today's cold cap: warm-up volume until the lane has `rampAfterDays` days of history with no pause. */
export function coldCapFor(m: MailboxConfig, s: MailboxState, now = Date.now()): number {
  if (s.status !== "ok") return 0;
  const day = 86_400_000;
  const since = Math.max(s.firstSentAt ? Date.parse(s.firstSentAt) : now, s.lastPauseAt ? Date.parse(s.lastPauseAt) : 0);
  return now - since >= m.rampAfterDays * day ? m.rampTo : m.daily;
}

export const usable = (s: MailboxState, now = Date.now()) => s.status === "ok" && !(s.cooldownUntil && Date.parse(s.cooldownUntil) > now);

/** Seconds between cold sends on a lane: spreads the hour evenly with ±25% jitter (no bursts, human cadence). */
export const coldGapSec = (m: MailboxConfig, rnd = Math.random()) => Math.round((3600 / Math.max(1, m.hourly)) * (0.75 + rnd * 0.5));

export interface LaneHealth { lane: string; sent7d: number; bounced7d: number; replies7d: number; negative7d: number; positive7d: number }

/** 7-day reputation per lane (served by idx_outbox_sent / a bounded email_threads range). */
export async function laneHealth(env: Env): Promise<LaneHealth[]> {
  const sent = await all<{ lane: string; sent: number; bounced: number }>(env,
    `SELECT COALESCE(mailbox,'gmail') AS lane, COUNT(*) AS sent, SUM(CASE WHEN error LIKE 'bounced%' THEN 1 ELSE 0 END) AS bounced
     FROM outbox WHERE status IN ('sent','failed') AND sent_at > datetime('now','-7 days') AND class IN ('cold','nurture') GROUP BY lane`);
  const th = await all<{ lane: string; replies: number; negative: number; positive: number }>(env,
    `SELECT COALESCE(mailbox,'gmail') AS lane, COUNT(*) AS replies,
       SUM(CASE WHEN intent = 'unsubscribe' THEN 1 ELSE 0 END) AS negative,   -- only a person's stop (owner 2026-11-04)
       SUM(CASE WHEN intent IN ('interested','pricing','link_request') THEN 1 ELSE 0 END) AS positive
     FROM email_threads WHERE received_at > datetime('now','-7 days') AND intent IS NOT NULL AND intent NOT IN ('bounce','undeliverable') GROUP BY lane`);
  const lanes = new Set([...sent.map((r) => r.lane), ...th.map((r) => r.lane)]);
  return [...lanes].map((lane) => {
    const s = sent.find((r) => r.lane === lane); const t = th.find((r) => r.lane === lane);
    return { lane, sent7d: Number(s?.sent ?? 0), bounced7d: Number(s?.bounced ?? 0), replies7d: Number(t?.replies ?? 0), negative7d: Number(t?.negative ?? 0), positive7d: Number(t?.positive ?? 0) };
  });
}

/** Auto-pause rule for a lane. Pure (unit-tested). */
export function healthVerdict(h: Pick<LaneHealth, "sent7d" | "bounced7d" | "negative7d">): string | null {
  const rate = (n: number) => (h.sent7d ? n / h.sent7d : 0);
  if (h.bounced7d >= 3 && (rate(h.bounced7d) > 0.05 || (h.sent7d >= 40 && rate(h.bounced7d) > 0.03)))
    return `bounce rate ${(rate(h.bounced7d) * 100).toFixed(1)}% (${h.bounced7d}/${h.sent7d}, 7 days): check the contact sources`;
  if (h.negative7d >= 3 && rate(h.negative7d) > 0.08)
    return `opt-out rate ${(rate(h.negative7d) * 100).toFixed(1)}% (${h.negative7d}/${h.sent7d}, 7 days): the message or targeting is off`;
  return null;
}

/** Pause any SMTP lane whose 7-day numbers breach the rules. Called daily and after each bounce/opt-out. */
export async function enforceLaneHealth(env: Env, only?: string) {
  const boxes = smtpMailboxes(env).filter((m) => !only || m.id === only);
  if (!boxes.length) return 0;
  const health = await laneHealth(env);
  let paused = 0;
  for (const m of boxes) {
    const h = health.find((x) => x.lane === m.id);
    const verdict = h && healthVerdict(h);
    if (!verdict) continue;
    const s = await getState(env, m.id);
    if (s.status === "ok") { await pauseMailbox(env, m.id, verdict, s); paused++; }
  }
  return paused;
}

/** Message-ID on the mailbox's own domain (threading for SMTP lanes is by RFC headers, not Gmail thread ids). */
export const newMessageId = (m: Pick<MailboxConfig, "user">) => `<${crypto.randomUUID()}@${m.user.split("@")[1] || "mail.local"}>`;
