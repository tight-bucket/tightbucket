/** Inbound message parsing for IMAP mailboxes: just enough MIME to classify replies and catch bounces. */

export function parseHeaders(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const unfolded = raw.replace(/\r?\n[ \t]+/g, " ");
  for (const line of unfolded.split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i <= 0) continue;
    const k = line.slice(0, i).trim().toLowerCase();
    if (!(k in out)) out[k] = decodeWords(line.slice(i + 1).trim());
  }
  return out;
}

function decodeCharset(bytes: Uint8Array, charset: string): string {
  try { return new TextDecoder(charset.toLowerCase() || "utf-8").decode(bytes); }
  catch { return new TextDecoder("utf-8").decode(bytes); }
}

function b64Bytes(s: string): Uint8Array {
  let clean = s.replace(/[^A-Za-z0-9+/]/g, "");
  const rem = clean.length % 4; // restore stripped "=" padding; a dangling single char (truncated fetch) is dropped
  clean = rem === 1 ? clean.slice(0, -1) : rem ? clean + "=".repeat(4 - rem) : clean;
  try { return Uint8Array.from(atob(clean), (ch) => ch.charCodeAt(0)); } catch { return new Uint8Array(0); }
}

function qpBytes(s: string, header = false): Uint8Array {
  const src = header ? s.replace(/_/g, " ") : s.replace(/=\r?\n/g, "");
  const out: number[] = [];
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === "=" && /^[0-9A-F]{2}$/i.test(src.slice(i + 1, i + 3))) { out.push(parseInt(src.slice(i + 1, i + 3), 16)); i += 2; }
    else { const code = src.charCodeAt(i); if (code < 128) out.push(code); else out.push(...new TextEncoder().encode(ch)); }
  }
  return new Uint8Array(out);
}

/** RFC 2047 encoded words: =?UTF-8?B?...?= / =?ISO-8859-1?Q?...?= */
export function decodeWords(s: string): string {
  return s
    .replace(/(=\?[^?]+\?[BQ]\?[^?]*\?=)\s+(?==\?)/gi, "$1") // whitespace between adjacent encoded words is dropped
    .replace(/=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi, (_, cs: string, kind: string, data: string) =>
      decodeCharset(kind.toUpperCase() === "B" ? b64Bytes(data) : qpBytes(data, true), cs.replace(/\*.*$/, "")));
}

export const addrOf = (v: string) => ((v.match(/<([^>]+)>/)?.[1] ?? v.match(/[^\s<>"(),;:]+@[^\s<>"(),;:]+/)?.[0] ?? v).trim().toLowerCase());

const param = (header: string, name: string) => header.match(new RegExp(`${name}\\s*=\\s*"?([^";]+)"?`, "i"))?.[1]?.trim() ?? "";

function decodePart(body: string, cte: string, charset: string): string {
  const e = cte.toLowerCase();
  const bytes = e.includes("base64") ? b64Bytes(body) : e.includes("quoted-printable") ? qpBytes(body) : Uint8Array.from(body, (c) => c.charCodeAt(0) & 0xff);
  return decodeCharset(bytes, charset || "utf-8");
}

export const htmlToText = (h: string) => h
  .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
  .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>|<\/li>/gi, "\n")
  .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, "\n> (quoted)\n")
  .replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/[ \t]+/g, " ");

/** Best-effort readable text of a (possibly truncated) body. `raw` is BODY[TEXT] as latin-1-ish bytes. */
export function bodyText(contentType: string, cte: string, raw: Uint8Array, depth = 0): string {
  const latin = Array.from(raw, (b) => String.fromCharCode(b)).join("");
  const ct = (contentType || "text/plain").toLowerCase();
  if (ct.startsWith("multipart/") && depth < 3) {
    const boundary = param(contentType, "boundary");
    if (!boundary) return "";
    const parts = latin.split(`--${boundary}`).slice(1).filter((p) => !p.startsWith("--"));
    let html = "";
    for (const p of parts) {
      const split = p.search(/\r?\n\r?\n/);
      if (split < 0) continue;
      const h = parseHeaders(p.slice(0, split));
      const body = p.slice(split).replace(/^\r?\n\r?\n/, "");
      const pct = h["content-type"] || "text/plain";
      const bytes = Uint8Array.from(body, (c) => c.charCodeAt(0) & 0xff);
      if (/^multipart\//i.test(pct)) { const t = bodyText(pct, h["content-transfer-encoding"] || "", bytes, depth + 1); if (t.trim()) return t; continue; }
      if (/^text\/plain/i.test(pct)) return decodePart(body, h["content-transfer-encoding"] || "", param(pct, "charset"));
      if (/^text\/html/i.test(pct) && !html) html = htmlToText(decodePart(body, h["content-transfer-encoding"] || "", param(pct, "charset")));
      if (/^message\/delivery-status/i.test(pct)) return body; // DSN: keep the machine-readable part
    }
    return html;
  }
  const t = decodePart(latin, cte, param(contentType, "charset"));
  return ct.startsWith("text/html") ? htmlToText(t) : t;
}

/** The new part of a reply: everything above the quoted original ("> ..." / "On ... wrote:" / Outlook headers). */
export function freshText(text: string): string {
  const lines = text.replace(/\r/g, "").split("\n");
  const out: string[] = [];
  for (const l of lines) {
    const t = l.trim();
    if (/^>/.test(t)) break;
    if (/^(On\s.+wrote:|Le\s.+a écrit\s?:|Am\s.+schrieb.+:|El\s.+escribió:)$/i.test(t)) break;
    if (/^-{2,}\s*(Original Message|Forwarded message)/i.test(t) || /^_{5,}$/.test(t)) break;
    if (/^From:\s.+/i.test(t) && out.length) break; // Outlook-style quoted header block
    if (/^(Sent from my|Get Outlook for)/i.test(t)) break;
    out.push(l);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export const snippetOf = (s: string, n = 400) => s.replace(/\s+/g, " ").trim().slice(0, n);

export function isBounce(h: Record<string, string>): boolean {
  const from = addrOf(h.from || "");
  return /^(mailer-daemon|postmaster|mail-daemon)@/.test(from)
    || /multipart\/report/i.test(h["content-type"] || "") && /delivery-status/i.test(h["content-type"] || "")
    || /^(undeliver|delivery status notification|mail delivery (failed|subsystem)|returned mail|failure notice|delivery failure)/i.test(h.subject || "");
}

/** The address that bounced: X-Failed-Recipients, else the DSN's Final-Recipient, else the first foreign address. */
export function failedRecipient(h: Record<string, string>, text: string, ours: string[]): string | null {
  const x = h["x-failed-recipients"];
  if (x) return addrOf(x.split(",")[0]);
  const fr = text.match(/(?:Final|Original)-Recipient:\s*rfc822;\s*<?([^\s>]+@[^\s>]+)>?/i)?.[1];
  if (fr) return fr.toLowerCase();
  const mine = new Set(ours.map((o) => o.toLowerCase()));
  return (text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? []).map((e) => e.toLowerCase())
    .find((e) => !mine.has(e) && !/^(mailer-daemon|postmaster|mail-daemon|noreply|no-reply)@/.test(e)) ?? null;
}

export function isAutoReply(h: Record<string, string>): boolean {
  return (h["auto-submitted"] || "").toLowerCase().startsWith("auto")
    || /bulk|list|junk/i.test(h.precedence || "")
    || /^(auto(matic)?[ -]?(reply|response)|out of (the )?office|abwesenheit|absence|automatische antwort|vacation)/i.test(h.subject || "");
}
