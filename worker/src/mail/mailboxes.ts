import type { Env } from "../env";
import { getSetting, setSetting } from "../lib/db";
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
  /** Hard ceiling per rolling hour for everything this mailbox sends (provider limit minus headroom). */
  hourly: number;
  /** Classes this mailbox may carry (fallback while Gmail isn't connected). */
  classes: MailClass[];
  spamFolder: string;
}

export interface MailboxState {
  status: "ok" | "paused";
  reason?: string;
  since?: string;
  /** Provider asked us to slow down: no sends until then (ISO). */
  cooldownUntil?: string;
  firstSentAt?: string;
  lastPauseAt?: string;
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
    out.push({
      id, provider, host, imapHost: String(m.imapHost || preset?.imapHost || host), smtpPort: num(m.smtpPort, 465, 65535), imapPort: num(m.imapPort, 993, 65535),
      user: user.toLowerCase(), pass, fromName: String(m.fromName || (/REPLACE|YOUR_/i.test(env.OWNER_NAME || "") ? "" : env.OWNER_NAME) || BRAND.name).slice(0, 60),
      hourly,
      // Unknown class names (typos) would silently strand mail: keep only real classes, else the default set.
      classes: (() => { const c = Array.isArray(m.classes) ? m.classes.filter((x: unknown): x is MailClass => typeof x === "string" && x in CLASS_PRIORITY) : []; return c.length ? c : ["transactional", "digest", "nurture"] as MailClass[]; })(),
      spamFolder: String(m.spamFolder || preset?.spamFolder || "INBOX/spam"),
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
  await notifyOwner(env, { title: `Mailbox ${id} paused`, message: `${reason}\nSending on this lane is stopped until you resume it in the cockpit (Health).`, priority: 4, tags: ["warning"], click: `${env.SITE_URL}/admin/#health` });
}

export async function resumeMailbox(env: Env, id: string) {
  const s = await getState(env, id);
  Object.assign(s, { status: "ok", reason: undefined, since: new Date().toISOString(), cooldownUntil: undefined });
  await saveState(env, id, s);
}

export const usable = (s: MailboxState, now = Date.now()) => s.status === "ok" && !(s.cooldownUntil && Date.parse(s.cooldownUntil) > now);


/** Message-ID on the mailbox's own domain (threading for SMTP lanes is by RFC headers, not Gmail thread ids). */
export const newMessageId = (m: Pick<MailboxConfig, "user">) => `<${crypto.randomUUID()}@${m.user.split("@")[1] || "mail.local"}>`;
