import { b64url, bytesToB64 } from "../lib/crypto";

const enc = new TextEncoder();
const clean = (v: string) => v.replace(/[\r\n]+/g, " ").trim(); // header-injection guard

export function encodeHeaderWord(v: string): string {
  const c = clean(v);
  return /^[\x20-\x7e]*$/.test(c) ? c : `=?UTF-8?B?${bytesToB64(enc.encode(c))}?=`;
}
export function formatAddress(email: string, name?: string): string {
  const e = clean(email);
  if (!/^[^@\s<>"]+@[^@\s<>"]+$/.test(e)) throw new Error(`Invalid email: ${e}`);
  return name ? `${encodeHeaderWord(name.replace(/"/g, ""))} <${e}>` : e;
}
const b64Body = (s: string) => bytesToB64(enc.encode(s)).replace(/.{1,76}/g, "$&\r\n").trimEnd();

export interface MimeInput {
  from: string; fromName?: string; to: string; subject: string; text: string; html?: string;
  inReplyTo?: string | null; references?: string | null; messageId?: string;
  listUnsubscribe?: string; // https URL; adds RFC 8058 one-click header
  listUnsubscribeMailto?: string; // address for "mailto:...?subject=unsubscribe" (works in every client)
  replyTo?: string;
}

export function buildMime(m: MimeInput, boundarySeed = crypto.randomUUID()): string {
  const h: string[] = [
    `From: ${formatAddress(m.from, m.fromName)}`,
    `To: ${formatAddress(m.to)}`,
    `Subject: ${encodeHeaderWord(m.subject)}`,
    `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`,
    "MIME-Version: 1.0",
  ];
  if (m.messageId) h.push(`Message-ID: ${clean(m.messageId)}`);
  if (m.replyTo) h.push(`Reply-To: ${formatAddress(m.replyTo)}`);
  if (m.inReplyTo) h.push(`In-Reply-To: ${clean(m.inReplyTo)}`);
  if (m.references || m.inReplyTo) h.push(`References: ${clean(m.references || m.inReplyTo!)}`);
  if (m.listUnsubscribe || m.listUnsubscribeMailto) {
    const targets = [
      m.listUnsubscribeMailto ? `<mailto:${clean(m.listUnsubscribeMailto)}?subject=unsubscribe>` : "",
      m.listUnsubscribe ? `<${clean(m.listUnsubscribe)}>` : "",
    ].filter(Boolean);
    h.push(`List-Unsubscribe: ${targets.join(", ")}`);
    if (m.listUnsubscribe) h.push("List-Unsubscribe-Post: List-Unsubscribe=One-Click");
  }
  if (!m.html) {
    h.push('Content-Type: text/plain; charset="UTF-8"', "Content-Transfer-Encoding: base64");
    return `${h.join("\r\n")}\r\n\r\n${b64Body(m.text)}\r\n`;
  }
  const b = `b_${boundarySeed.replace(/-/g, "")}`;
  h.push(`Content-Type: multipart/alternative; boundary="${b}"`);
  return [
    h.join("\r\n"), "",
    `--${b}`, 'Content-Type: text/plain; charset="UTF-8"', "Content-Transfer-Encoding: base64", "", b64Body(m.text),
    `--${b}`, 'Content-Type: text/html; charset="UTF-8"', "Content-Transfer-Encoding: base64", "", b64Body(m.html),
    `--${b}--`, "",
  ].join("\r\n");
}

/** Gmail API wants base64url of the full RFC 2822 message. */
export const toGmailRaw = (mime: string) => b64url(enc.encode(mime));
