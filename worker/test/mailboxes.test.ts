// Mailbox lanes (personal Gmail & co.): SMTP/IMAP protocol, MIME parsing, reply rules, contact discovery, lane routing.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeD1 } from "./helpers/d1";
import { connFromStreams } from "../src/mail/wire";
import { SmtpError, SmtpSession, classify, dotStuff } from "../src/mail/smtp";
import { ImapSession, parseFetch, readResponse } from "../src/mail/imap";
import { bodyText, decodeWords, failedRecipient, freshText, isAutoReply, isBounce, parseHeaders } from "../src/mail/parse";
import { ruleIntent, ingest, pollMailboxes, historyCursorKey } from "../src/mail/triage";
import { decodeCfEmail, emailsInPage, pickContacts, rankEmail } from "../src/audit/contacts";
import { coldCapFor, coldGapSec, getState, healthVerdict, smtpMailboxes } from "../src/mail/mailboxes";
import { nextSendTime, sendWindowUtc, buildDailyQueue, COLD_P, FOLLOWUPS_P, outreachRamp, brakeReason } from "../src/outreach";
import { enqueue, footerFor, processOutbox } from "../src/mail/outbox";
import { persistAudit } from "../src/audit/runner";
import { _resetQuotaState } from "../src/lib/quota";
import type { Finding } from "../src/audit/types";

const enc = new TextEncoder();

/** Scripted server: `onWrite` gets each client write (commands are written whole) and returns the reply bytes. */
function fakeServer(greeting: string, onWrite: (chunk: string) => string | null) {
  let ctrl!: ReadableStreamDefaultController<Uint8Array>;
  const writes: string[] = [];
  const readable = new ReadableStream<Uint8Array>({ start(c) { ctrl = c; if (greeting) c.enqueue(enc.encode(greeting)); } });
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      const s = new TextDecoder().decode(chunk);
      writes.push(s);
      const r = onWrite(s);
      if (r) ctrl.enqueue(enc.encode(r));
    },
  });
  return { conn: connFromStreams(readable, writable, 2000), writes };
}

describe("SMTP client", () => {
  const server = (opts: { auth?: string; rcpt?: (to: string) => string; body?: string } = {}) => fakeServer("220 smtp.gmail.com ESMTP ready\r\n", (c) => {
    if (c.startsWith("EHLO")) return "250-smtp.gmail.com\r\n250-SIZE 60000000\r\n250-8BITMIME\r\n250 AUTH PLAIN LOGIN\r\n";
    if (c.startsWith("AUTH PLAIN")) return opts.auth ?? "235 2.7.0 Authentication successful\r\n";
    if (c.startsWith("MAIL FROM")) return "250 2.1.0 Ok\r\n";
    if (c.startsWith("RCPT TO")) return opts.rcpt ? opts.rcpt(c) : "250 2.1.5 Ok\r\n";
    if (c === "DATA\r\n") return "354 End data with <CR><LF>.<CR><LF>\r\n";
    if (c.endsWith("\r\n.\r\n")) return opts.body ?? "250 2.0.0 Ok: queued as ABC123\r\n";
    if (c === "RSET\r\n") return "250 Ok\r\n";
    if (c === "QUIT\r\n") return "221 Bye\r\n";
    return "500 what\r\n";
  });

  it("logs in with AUTH PLAIN and sends a dot-stuffed message", async () => {
    const { conn, writes } = server();
    const s = await SmtpSession.handshake(conn, { user: "a@gmail.com", pass: "p@ss", helo: "tb.example" });
    const r = await s.send("a@gmail.com", "b@x.com", "Subject: hi\r\n\r\nline one\r\n.hidden dot\r\n");
    expect(r).toContain("queued as ABC123");
    expect(writes[0]).toBe("EHLO tb.example\r\n");
    expect(atob(writes[1].replace("AUTH PLAIN ", "").trim())).toBe("\0a@gmail.com\0p@ss");
    expect(writes).toContain("MAIL FROM:<a@gmail.com> BODY=8BITMIME\r\n");
    const data = writes.find((w) => w.endsWith("\r\n.\r\n"))!;
    expect(data).toContain("\r\n..hidden dot\r\n");
    await s.quit();
  });

  it("classifies failures: bad password, bad recipient (session stays usable), provider limit", async () => {
    await expect(SmtpSession.handshake(server({ auth: "535 5.7.8 Error: authentication failed\r\n" }).conn, { user: "a", pass: "b" }))
      .rejects.toMatchObject({ failure: "auth", code: 535 });

    const { conn } = server({ rcpt: (c) => (c.includes("ghost@") ? "550 5.1.1 User unknown\r\n" : "250 Ok\r\n") });
    const s = await SmtpSession.handshake(conn, { user: "a", pass: "b" });
    await expect(s.send("a@gmail.com", "ghost@x.com", "Subject: x\r\n\r\ny")).rejects.toMatchObject({ failure: "recipient" });
    await expect(s.send("a@gmail.com", "real@x.com", "Subject: x\r\n\r\ny")).resolves.toContain("queued");

    expect(classify("mail", { code: 451, lines: ["4.7.1 Sending limit exceeded, try later"] }).failure).toBe("policy");
    expect(classify("body", { code: 554, lines: ["5.7.1 Message rejected as spam"] }).failure).toBe("policy");
    expect(classify("rcpt", { code: 450, lines: ["mailbox busy"] }).failure).toBe("temporary");
    expect(new SmtpError("recipient", 550, "x").permanent).toBe(true);
    expect(dotStuff("a\n.b\r\n..c")).toBe("a\r\n..b\r\n...c");
  });
});

describe("IMAP client", () => {
  it("reads literals by byte count (UTF-8 safe) and parses FETCH items", async () => {
    const header = "From: Ana <ana@shop.co>\r\nSubject: Re: quick question\r\n\r\n";
    const text = "Jā, sūtiet! 👍\r\n";
    const tb = enc.encode(text).length;
    const hb = enc.encode(header).length;
    const { conn } = fakeServer("", () => null);
    const s2 = fakeServer(`* 3 FETCH (UID 41 FLAGS (\\Seen) BODY[HEADER.FIELDS (FROM SUBJECT)] {${hb}}\r\n${header} BODY[TEXT]<0> {${tb}}\r\n${text})\r\n`, () => null);
    void conn;
    const r = await readResponse(s2.conn);
    const m = parseFetch(r)!;
    expect(m.uid).toBe(41);
    expect(m.flags).toEqual(["\\Seen"]);
    expect(parseHeaders(m.header).subject).toBe("Re: quick question");
    expect(new TextDecoder().decode(m.text)).toBe(text);
  });

  it("LOGIN / EXAMINE / UID SEARCH round-trip", async () => {
    const { conn, writes } = fakeServer("", (c) => {
      const tag = c.split(" ")[0];
      if (c.includes(" LOGIN ")) return `${tag} OK LOGIN completed\r\n`;
      if (c.includes(" EXAMINE ")) return `* 12 EXISTS\r\n* OK [UIDVALIDITY 777] ok\r\n* OK [UIDNEXT 90] ok\r\n${tag} OK [READ-ONLY] done\r\n`;
      if (c.includes(" UID SEARCH ")) return `* SEARCH 88 89\r\n${tag} OK done\r\n`;
      return `${tag} BAD\r\n`;
    });
    const s = ImapSession.over(conn);
    await s.login("me@gmail.com", 'pa"ss');
    expect(writes[0]).toBe('t1 LOGIN "me@gmail.com" "pa\\"ss"\r\n');
    expect(await s.examine("INBOX")).toEqual({ uidValidity: 777, uidNext: 90, exists: 12 });
    expect(await s.uidSearch("UID 88:*")).toEqual([88, 89]);
  });

  it("a rejected LOGIN is an auth failure", async () => {
    const { conn } = fakeServer("", (c) => `${c.split(" ")[0]} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`);
    await expect(ImapSession.over(conn).login("a", "b")).rejects.toMatchObject({ failure: "auth" });
  });
});

describe("inbound parsing", () => {
  it("decodes encoded words, multipart, quoted-printable and base64", () => {
    expect(decodeWords("=?UTF-8?B?SsSBLCBzxat0aWV0?= =?UTF-8?Q?_l=C5=ABdzu?=")).toBe("Jā, sūtiet lūdzu");
    const mp = `--b1\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nYes please =E2=80=94 send it=\r\n over.\r\n\r\nOn Mon, Sam wrote:\r\n> original\r\n--b1\r\nContent-Type: text/html\r\n\r\n<p>Yes</p>\r\n--b1--`;
    const t = bodyText('multipart/alternative; boundary="b1"', "", Uint8Array.from(mp, (c) => c.charCodeAt(0)));
    expect(t).toContain("Yes please — send it over.");
    expect(freshText(t)).toBe("Yes please — send it over.");
    expect(bodyText("text/plain", "base64", enc.encode(btoa("No action needed.").replace(/=+$/, ""))).trim()).toBe("No action needed."); // padding stripped in transit
    const b64 = btoa("Sure, go ahead.\r\n");
    expect(bodyText("text/plain", "base64", enc.encode(b64)).trim()).toBe("Sure, go ahead.");
    expect(bodyText("text/html", "", enc.encode("<div>Hi<br>there</div><blockquote>old</blockquote>"))).toContain("Hi\nthere");
  });

  it("recognises bounces and finds the failed recipient", () => {
    const h = parseHeaders("From: Mail Delivery System <MAILER-DAEMON@mx.google.com>\r\nSubject: Undelivered Mail Returned to Sender\r\nContent-Type: multipart/report; report-type=delivery-status; boundary=x\r\n");
    expect(isBounce(h)).toBe(true);
    expect(failedRecipient(h, "Reporting-MTA: dns; mx1\r\nFinal-Recipient: rfc822; ghost@acme.io\r\nAction: failed", ["me@gmail.com"])).toBe("ghost@acme.io");
    expect(failedRecipient({ "x-failed-recipients": "a@b.co" }, "", [])).toBe("a@b.co");
    expect(isAutoReply(parseHeaders("Subject: Out of office until Monday\r\n"))).toBe(true);
    expect(isAutoReply(parseHeaders("Auto-Submitted: auto-replied\r\nSubject: Re: hi\r\n"))).toBe(true);
    expect(isAutoReply(parseHeaders("Subject: Re: quick question\r\n"))).toBe(false);
  });
});

describe("reply rules for permission asks", () => {
  it.each([
    ["Re: quick question about acme.io", "Yes please", "link_request"],
    ["Re: x", "Hi Sam,\nSure, send it over.\n\nOn Mon, Sam wrote:\n> Want me to send it?", "link_request"],
    ["Re: x", "ok", "link_request"],
    ["Re: x", "yes, how much would the fix cost?", "pricing"],
    ["Re: x", "no", "unsubscribe"],
    ["Re: x", "Delete", "unsubscribe"],
    ["Re: x", "Please don't email me again", "unsubscribe"],
    ["Re: x", "Okay, stop.", "unsubscribe"],
    ["Re: x", "Not interested, thanks", "unsubscribe"],
    ["Re: x", "We already use a vendor for this and I'm not sure what the report would add beyond what they give us every month, can you explain what is different about it in a few lines please? yes I read it.", null],
  ])("%s / %s → %s", (s, b, want) => expect(ruleIntent(s, b)).toBe(want));
});

describe("published-address discovery", () => {
  it("finds mailto, text, obfuscated, Cloudflare-protected and JSON-LD addresses", () => {
    const cf = "5b" + [..."sam@acme.io"].map((c) => (c.charCodeAt(0) ^ 0x5b).toString(16).padStart(2, "0")).join("");
    expect(decodeCfEmail(cf)).toBe("sam@acme.io");
    const found = emailsInPage({
      mailtos: ["hello@acme.io"], text: "Write to ana [at] acme [dot] io or support@acme.io.",
      rawLower: `<span class="__cf_email__" data-cfemail="${cf}">[email&#160;protected]</span>`,
      jsonLd: [{ "@type": "Organization", contactPoint: { email: "mailto:sales@acme.io" } }],
    });
    expect(found.sort()).toEqual(["ana@acme.io", "hello@acme.io", "sales@acme.io", "sam@acme.io", "support@acme.io"]);
  });

  it("ranks people over role inboxes, drops junk, respects 'no unsolicited email'", () => {
    expect(rankEmail("sam.lee@acme.io", "acme.io")).toBe(3);
    expect(rankEmail("hello@acme.io", "acme.io")).toBe(2);
    expect(rankEmail("info@acme.io", "acme.io")).toBe(1);
    expect(rankEmail("support@acme.io", "acme.io")).toBe(0);
    expect(rankEmail("noreply@acme.io", "acme.io")).toBe(-1);
    expect(rankEmail("careers@acme.io", "acme.io")).toBe(-1);
    expect(rankEmail("dev@agency.com", "acme.io")).toBe(-1);       // someone else's domain
    expect(rankEmail("acmeshop@gmail.com", "acme.io")).toBe(3);   // a free address published on their own site
    expect(rankEmail("logo@2x.png", "acme.io")).toBe(-1);
    const pages = [{ url: "https://acme.io/", emails: ["info@acme.io"], noSolicit: false }, { url: "https://acme.io/contact", emails: ["sam@acme.io", "support@acme.io"], noSolicit: false }];
    expect(pickContacts(pages, "acme.io")).toEqual([{ email: "sam@acme.io", quality: 3, url: "https://acme.io/contact" }, { email: "info@acme.io", quality: 1, url: "https://acme.io/" }]);
    expect(pickContacts([{ ...pages[0], noSolicit: true }], "acme.io")).toEqual([]);
  });
});

describe("lane config, warm-up and pacing", () => {
  const env = { MAILBOXES: '[{"id":"gm1","host":"smtp.gmail.com","fromName":"TightBucket","daily":20,"rampTo":40,"rampAfterDays":14,"hourly":8},{"id":"nopass","host":"h"}]', MAILBOX_GM1_USER: "Me@Gmail.com", MAILBOX_GM1_PASS: "x" } as any;
  it("reads mailboxes from MAILBOXES + secrets and ignores unconfigured ones", () => {
    const boxes = smtpMailboxes(env);
    expect(boxes).toHaveLength(1);
    expect(boxes[0]).toMatchObject({ id: "gm1", user: "me@gmail.com", smtpPort: 465, imapPort: 993, daily: 20, rampTo: 40, hourly: 8, noLinks: true, spamFolder: "[Gmail]/Spam", imapHost: "imap.gmail.com" });
    expect(boxes[0].classes).toContain("cold");
    expect(smtpMailboxes({ MAILBOXES: "not json" } as any)).toEqual([]);
  });
  it("ramps after N clean days; a pause restarts the clock; paused lanes get 0", () => {
    const m = smtpMailboxes(env)[0];
    const now = Date.parse("2026-11-20T12:00:00Z");
    expect(coldCapFor(m, { status: "ok" }, now)).toBe(20);
    expect(coldCapFor(m, { status: "ok", firstSentAt: "2026-11-01T00:00:00Z" }, now)).toBe(40);
    expect(coldCapFor(m, { status: "ok", firstSentAt: "2026-11-01T00:00:00Z", lastPauseAt: "2026-11-15T00:00:00Z" }, now)).toBe(20);
    expect(coldCapFor(m, { status: "paused" }, now)).toBe(0);
    expect(coldGapSec(m, 0)).toBe(338); // 3600/8 × 0.75
    expect(coldGapSec(m, 1)).toBe(563);
  });
  it("auto-pause rules", () => {
    expect(healthVerdict({ sent7d: 30, bounced7d: 2, negative7d: 0 })).toBeNull();
    expect(healthVerdict({ sent7d: 30, bounced7d: 15, negative7d: 0 })).toBeNull(); // owner 2026-11-04: a wrong address is not a failure
    expect(healthVerdict({ sent7d: 100, bounced7d: 40, negative7d: 0 })).toBeNull();
    expect(healthVerdict({ sent7d: 100, bounced7d: 3, negative7d: 0 })).toBeNull();
    expect(healthVerdict({ sent7d: 30, bounced7d: 0, negative7d: 3 })).toMatch(/opt-out/);
  });
  it("sends in the recipient's morning, weekdays only", () => {
    expect(sendWindowUtc("acme.io")).toEqual([13.5, 18.5]);
    expect(sendWindowUtc("shop.co.uk")).toEqual([8.5, 12]);
    const fri = new Date("2026-10-30T19:00:00Z"); // Friday, after the US window
    const t = nextSendTime("acme.io", fri, 0);
    expect(t.toISOString()).toBe("2026-11-02T13:30:00.000Z"); // Monday 9:30 ET
    const mon = new Date("2026-11-02T04:05:00Z");
    expect(nextSendTime("shop.fr", mon, 0.5).getUTCHours()).toBe(9);
  });
  it("link-free footer has no URLs but keeps the postal address", () => {
    const f = footerFor({ cls: "cold", noLinks: true, unsub: "https://x/u/t", postal: "1 Main St, Harare", toOwner: false });
    expect(f.text).not.toMatch(/https?:/);
    expect(f.text).toContain("1 Main St, Harare");
    expect(f.text).toContain('Reply "no"');
    expect(footerFor({ cls: "cold", noLinks: false, unsub: "https://x/u/t", postal: "P", toOwner: false }).text).toContain("https://x/u/t");
  });
});

// ---------- D1-backed integration ----------
let env: any, q: (sql: string, ...b: unknown[]) => any[];
const base = {
  SITE_URL: "https://0x.tightbucket.workers.dev", OWNER_NAME: "Sam", OWNER_EMAIL: "sam@x.com", APP_SECRET: "x".repeat(32), DEV_MODE: "false",
  EMAIL_DAILY_CAP: "400", EMAIL_CAP_COLD: "40", GMAIL_MODE: "modify", LLM_MODEL: "@cf/meta/llama-3.1-8b-instruct-fp8-fast",
  MAIL_COORDINATOR_TEST: async () => true,
  MAILBOXES: '[{"id":"gm1","host":"smtp.gmail.com","fromName":"TightBucket","daily":20,"hourly":8}]', MAILBOX_GM1_USER: "tb@gmail.com", MAILBOX_GM1_PASS: "pw",
};
type Sent = { from: string; to: string; mime: string };
let sent: Sent[];
beforeEach(async () => {
  const d = await makeD1(); q = d.q; env = { DB: d.DB, ...base }; _resetQuotaState(); sent = [];
  q("INSERT INTO settings (key, value) VALUES ('postal_address', '1 Main St, Harare, Zimbabwe')");
  vi.spyOn(SmtpSession, "open").mockImplementation(async () => ({
    send: async (from: string, to: string, mime: string) => { sent.push({ from, to, mime }); return "250 queued"; },
    quit: async () => {},
  }) as any);
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
const decodeBody = (mime: string) => new TextDecoder().decode(Uint8Array.from(atob(mime.split("\r\n\r\n")[1].replace(/\s/g, "")), (c) => c.charCodeAt(0)));

describe("outbox lanes (Gmail API not connected → the Gmail SMTP lane carries the mail)", () => {
  it("sends transactional via fallback and paces cold with a gap; rows record lane + Message-ID", async () => {
    await enqueue(env, { to: "member@a.com", subject: "Welcome", text: "Hi", cls: "transactional" });
    for (const to of ["p1@a.io", "p2@b.io", "p3@c.io"]) await enqueue(env, { to, subject: "quick question about a.io", text: "Hi there,\n\nWant me to send it?", cls: "cold", mailbox: "gm1" });
    const r = await processOutbox(env, 15);
    expect(r.sent).toBe(2); // transactional + ONE cold (the next cold waits ~6–9 minutes)
    expect(sent.map((s) => s.to)).toEqual(["member@a.com", "p1@a.io"]);
    const rows = q("SELECT to_email, status, mailbox, rfc_message_id FROM outbox ORDER BY id");
    expect(rows.filter((x) => x.status === "sent").every((x) => x.mailbox === "gm1" && /^<[0-9a-f-]+@gmail\.com>$/.test(x.rfc_message_id))).toBe(true);
    const cold = sent[1].mime;
    expect(cold).toMatch(/^From: TightBucket <tb@gmail\.com>/m);
    expect(cold).toContain("List-Unsubscribe: <mailto:tb@gmail.com?subject=unsubscribe>, <https://");
    expect(cold).not.toContain("multipart");
    const body = decodeBody(cold);
    expect(body).not.toMatch(/https?:\/\//);
    expect(body).toContain("1 Main St, Harare");
    // Right after: cold is still inside the gap.
    expect((await processOutbox(env, 15)).sent).toBe(0);
  });

  it("holds cold without a postal address; respects the lane's daily cap", async () => {
    q("DELETE FROM settings WHERE key = 'postal_address'");
    await enqueue(env, { to: "p1@a.io", subject: "s", text: "t", cls: "cold", mailbox: "gm1" });
    expect((await processOutbox(env, 15)).sent).toBe(0);
    q("INSERT INTO settings (key, value) VALUES ('postal_address', 'P')");
    for (let i = 0; i < 20; i++) q("INSERT INTO outbox (to_email, subject, body_text, class, status, sent_at, mailbox) VALUES (?, 's', 't', 'cold', 'sent', datetime('now','-3 hours'), 'gm1')", `x${i}@a.io`);
    expect((await processOutbox(env, 15)).sent).toBe(0); // 20/20 today
  });

  it("a malformed address fails that row only; the lane keeps sending", async () => {
    await enqueue(env, { to: "REPLACE_WITH_YOUR_GMAIL", subject: "digest", text: "t", cls: "digest" });
    await enqueue(env, { to: "member@a.com", subject: "Welcome", text: "Hi", cls: "transactional" });
    const r = await processOutbox(env, 15);
    expect(r).toMatchObject({ sent: 1, failed: 1 });
    expect(sent.map((s) => s.to)).toEqual(["member@a.com"]);
    expect((await getState(env, "gm1")).status).toBe("ok");
  });

  it("an SMTP login failure pauses the lane and keeps the mail", async () => {
    vi.spyOn(SmtpSession, "open").mockRejectedValue(new SmtpError("auth", 535, "SMTP auth 535: authentication failed"));
    await enqueue(env, { to: "p1@a.io", subject: "s", text: "t", cls: "cold", mailbox: "gm1" });
    const r = await processOutbox(env, 15);
    expect(r).toMatchObject({ sent: 0, deferred: 1 });
    expect((await getState(env, "gm1")).status).toBe("paused");
    expect(q("SELECT status FROM outbox")[0].status).toBe("uncertain");
    expect((await processOutbox(env, 15)).sent).toBe(0); // paused lane: nothing leaves
  });
});

describe("replies on a mailbox lane", () => {
  it("a 'yes' over IMAP → report sent in-thread from the same mailbox", async () => {
    q("INSERT INTO companies (id, domain, name, status) VALUES (1, 'acme.io', 'Acme', 'contacted')");
    q("INSERT INTO contacts (id, company_id, email, email_source) VALUES (1, 1, 'sam@acme.io', 'site')");
    q("INSERT INTO audits (slug, company_id, domain, url, module, score) VALUES ('acme-1', 1, 'acme.io', 'https://acme.io/', 'saas', 55)");
    q("INSERT INTO touches (company_id, contact_id, channel, step, variant, status) VALUES (1, 1, 'email', 1, 'P1', 'sent')");
    vi.spyOn(ImapSession, "open").mockResolvedValue({
      examine: async () => ({ uidValidity: 5, uidNext: 11, exists: 3 }),
      uidSearch: async () => [10],
      fetch: async (ids: number[]) => ids.length ? [{ uid: 10, flags: [], header: "From: Sam <sam@acme.io>\r\nSubject: Re: quick question about acme.io\r\nMessage-ID: <r1@acme.io>\r\nReferences: <o1@gmail.com>\r\nContent-Type: text/plain\r\n", text: enc.encode("Yes please!\r\n\r\nOn Mon, TightBucket wrote:\r\n> Want me to send it?\r\n") }] : [],
      logout: async () => {},
    } as any);
    const cfg=smtpMailboxes(env)[0];
    const inboxKey=await historyCursorKey(cfg,'INBOX'),spamKey=await historyCursorKey(cfg,'[Gmail]/Spam');
    q("INSERT INTO settings (key,value) VALUES (?,?),(?,?)",inboxKey,JSON.stringify({v:5,u:9,historyThrough:9}),spamKey,JSON.stringify({v:5,u:10,historyThrough:10}));
    expect(await pollMailboxes(env)).toBe(1);
    const th = q("SELECT intent, status, mailbox, rfc_message_id FROM email_threads")[0];
    expect(th).toMatchObject({ intent: "link_request", status: "auto", mailbox: "gm1", rfc_message_id: "<r1@acme.io>" });
    const out = q("SELECT to_email, class, mailbox, in_reply_to, references_hdr, body_text FROM outbox")[0];
    expect(out).toMatchObject({ to_email: "sam@acme.io", class: "reply", mailbox: "gm1", in_reply_to: "<r1@acme.io>", references_hdr: "<o1@gmail.com> <r1@acme.io>" });
    expect(out.body_text).toContain("/r/acme-1");
    expect(q("SELECT status FROM touches")[0].status).toBe("positive");
    expect(JSON.parse(q("SELECT value FROM settings WHERE key = ?",inboxKey)[0].value).u).toBe(10);
  });

  it("first poll reads historical UIDs without queuing stale replies", async () => {
    const fetch = vi.fn(async (ids: number[]) => ids.map(uid=>({uid,flags:[],header:"From: unknown@example.test\r\nSubject: hello\r\n",text:enc.encode("hello")})));
    vi.spyOn(ImapSession, "open").mockResolvedValue({ examine: async () => ({ uidValidity: 9, uidNext: 6, exists: 5 }), uidSearch: async () => [1, 2, 3, 4, 5], fetch, logout: async () => {} } as any);
    expect(await pollMailboxes(env)).toBe(0);
    expect(fetch).toHaveBeenCalled();
    const key=await historyCursorKey(smtpMailboxes(env)[0],"INBOX");
    expect(JSON.parse(q("SELECT value FROM settings WHERE key = ?",key)[0].value)).toEqual({v:9,u:5,historyThrough:5});
    expect(q("SELECT COUNT(*) n FROM outbox")[0].n).toBe(0);
  });

  it("a bounce suppresses the address and counts against the lane", async () => {
    q("INSERT INTO contacts (id, email) VALUES (1, 'ghost@acme.io')");
    q("INSERT INTO outbox (to_email, subject, body_text, class, status, sent_at, mailbox) VALUES ('ghost@acme.io', 's', 't', 'cold', 'sent', datetime('now'), 'gm1')");
    await ingest(env, { key: "gm1:i:1:1", mailbox: "gm1", threadId: null, from: "mailer-daemon@mx.google.com", subject: "Undelivered", snippet: "", bounce: true, failed: "ghost@acme.io", auto: false }, ["tb@gmail.com"]);
    expect(q("SELECT verified FROM contacts")[0].verified).toBe(-1);
    expect(q("SELECT error FROM outbox")[0].error).toBe("bounced");
    expect(q("SELECT source FROM optouts")[0].source).toBe("bounce");
  });
});

describe("daily queue with a mailbox lane", () => {
  const F = (id: string, pass: boolean): Finding => ({ checkId: id, title: `Missing ${id}`, pass, severity: "high", weight: 1, metric: `m-${id}`, evidence: "e", fix: "f" });
  it("link-free permission ask, pinned to the lane, timed for the recipient; DE domains go to LinkedIn", async () => {
    for (const [domain, email] of [["acme.io", "sam@acme.io"], ["firma.de", "info@firma.de"]] as const) {
      await persistAudit(env, { module: "saas", url: `https://${domain}/`, domain, score: 50, findings: [F("email.dmarc", false), F("x", false), F("y", true)], checksVersion: "t", facts: { dns: { dmarcPolicy: null, mx: ["mx.x"] } } } as any,
        { url: domain, module: "saas", source: "auto", summary: "s", contacts: [{ email, quality: 3, url: `https://${domain}/contact` }] });
    }
    q("UPDATE companies SET status = 'new', audience = 'saas'");
    const r = await buildDailyQueue(env, new Date("2026-11-09T04:06:00Z")); // Monday, outreach v2 ramp week 1
    expect(r).toMatchObject({ cold: 1, linkedin: 1, perLane: { gm1: 1 } });
    const o = q("SELECT to_email, subject, body_text, mailbox, send_after FROM outbox")[0];
    expect(o.mailbox).toBe("gm1");
    expect(o.to_email).toBe("sam@acme.io");
    expect(o.body_text).not.toMatch(/https?:\/\/|workers\.dev/);
    expect(o.body_text).toMatch(/Want me to send it over\?|Should I send it to you/);
    expect(o.body_text).toContain("plus 1 smaller finding");
    expect(o.send_after >= "2026-11-09 13:30:00" && o.send_after <= "2026-11-09 18:30:00").toBe(true);
    expect(Object.keys(COLD_P)).toEqual(["P1", "P2"]);
    expect(q("SELECT source_url, quality FROM contacts WHERE email = 'sam@acme.io'")[0]).toEqual({ source_url: "https://acme.io/contact", quality: 3 });
  });

  it("no cold email on weekends or while OWNER_NAME is the placeholder", async () => {
    expect((await buildDailyQueue(env, new Date("2026-10-31T04:06:00Z"))).cold).toBe(0); // Saturday
    env.OWNER_NAME = "REPLACE_WITH_YOUR_FIRST_NAME";
    expect((await buildDailyQueue(env, new Date("2026-11-02T04:06:00Z"))).coldBlocked).toMatch(/OWNER_NAME/);
  });

  it("outreach v2: ramp 10/25/50 from 5 Nov, brake on bounces/stops, follow-ups carry the link", () => {
    expect(outreachRamp(new Date("2026-11-04T12:00:00Z"))).toBe(0);
    expect(outreachRamp(new Date("2026-11-05T00:00:00Z"))).toBe(10);
    expect(outreachRamp(new Date("2026-11-11T23:59:00Z"))).toBe(10);
    expect(outreachRamp(new Date("2026-11-12T00:00:00Z"))).toBe(25);
    expect(outreachRamp(new Date("2026-11-19T00:00:00Z"))).toBe(50);
    expect(outreachRamp(new Date("2027-03-01T00:00:00Z"))).toBe(50);
    expect(brakeReason([{ sent7d: 19, bounced7d: 5, negative7d: 5 }])).toBe("");
    expect(brakeReason([{ sent7d: 20, bounced7d: 1, negative7d: 0 }, { sent7d: 20, bounced7d: 1, negative7d: 0 }])).toBe(""); // exactly 5%: fine
    expect(brakeReason([{ sent7d: 20, bounced7d: 10, negative7d: 0 }, { sent7d: 20, bounced7d: 10, negative7d: 0 }])).toBe(""); // bounces never brake
    expect(brakeReason([{ sent7d: 40, bounced7d: 0, negative7d: 1 }])).toBe("");
    expect(brakeReason([{ sent7d: 40, bounced7d: 0, negative7d: 2 }])).toMatch(/stop/);
    expect(FOLLOWUPS_P).toHaveLength(2);
    for (const f of FOLLOWUPS_P) expect(f).toContain("{reportUrl}");
    for (const t of Object.values(COLD_P)) expect(t.text).not.toMatch(/\{reportUrl\}|\{site\}|https?:/);
  });

  it("the ramp caps the day: no more cold than the week allows", async () => {
    for (let i = 0; i < 12; i++) {
      const domain = `co${i}.io`;
      await persistAudit(env, { module: "saas", url: `https://${domain}/`, domain, score: 50, findings: [F("email.dmarc", false)], checksVersion: "t", facts: { dns: { dmarcPolicy: null, mx: ["mx.x"] } } } as any,
        { url: domain, module: "saas", source: "auto", summary: "s", contacts: [{ email: `a@${domain}`, quality: 3, url: `https://${domain}/contact` }] });
    }
    q("UPDATE companies SET status = 'new', audience = 'saas'");
    const r = await buildDailyQueue(env, new Date("2026-11-09T04:06:00Z"));
    expect(r.cold).toBe(10);
    expect(r.ramp).toBe(10);
    expect((await buildDailyQueue(env, new Date("2026-11-09T05:06:00Z"))).cold).toBe(0); // same day: room used up
  });
});

describe("day-7 follow-up carries the audit as a PDF (owner 2026-11-04)", () => {
  const F = (id: string, pass: boolean): Finding => ({ checkId: id, title: `Missing ${id}`, pass, severity: "high", weight: 1, metric: `m-${id}`, evidence: `seen on /${id}`, fix: `add ${id}` });
  it("step 2 is multipart/mixed with the report PDF; step 1 and step 3 stay plain text", async () => {
    const a = await persistAudit(env, { module: "saas", url: "https://acme.io/", domain: "acme.io", score: 41, findings: [F("dmarc", false), F("og", false), F("ok", true)], checksVersion: "t", facts: {} } as any,
      { url: "acme.io", module: "saas", source: "auto", summary: "Two leaks.", contacts: [{ email: "sam@acme.io", quality: 3, url: "https://acme.io/contact" }] });
    const slug = (a as any)?.slug ?? q("SELECT slug FROM audits LIMIT 1")[0].slug;
    const co = q("SELECT id FROM companies LIMIT 1")[0].id;
    const ct = q("SELECT id FROM contacts LIMIT 1")[0].id;
    const touch = (step: number) => q(`INSERT INTO touches (company_id, contact_id, channel, step, variant, audit_slug, status, queued_for) VALUES (${co}, ${ct}, 'email', ${step}, 'P1', '${slug}', 'queued', date('now')) RETURNING id`)[0].id;
    const t2 = touch(2);
    await enqueue(env, { to: "sam@acme.io", subject: "Re: x", text: "Hi Sam, rather than ask twice, I've attached the acme.io report as a PDF.", cls: "cold", mailbox: "gm1", touchId: t2, contactId: ct });
    await processOutbox(env, 5);
    expect(sent.length).toBe(1);
    const m = sent[0].mime;
    expect(m).toMatch(/Content-Type: multipart\/mixed; boundary="jl_/);
    expect(m).toContain('filename="acme.io-tightbucket-report.pdf"');
    const pdfB64 = m.split('filename="acme.io-tightbucket-report.pdf"')[1].split("\r\n\r\n")[1].split("\r\n--")[0];
    const pdf = atob(pdfB64.replace(/\s/g, ""));
    expect(pdf.startsWith("%PDF-1.4")).toBe(true);
    expect(pdf).toContain("acme.io: 41/100");
    expect(pdf).toContain("Missing dmarc");
    expect(pdf).toContain("add dmarc");
    expect(pdf.indexOf("Missing dmarc")).toBeLessThan(pdf.indexOf("Already working"));
    const t1 = touch(1);
    q("DELETE FROM outbox"); sent.length = 0;
    await enqueue(env, { to: "sam@acme.io", subject: "x", text: "Hi Sam, want me to send it?", cls: "cold", mailbox: "gm1", touchId: t1, contactId: ct });
    await processOutbox(env, 5);
    expect(sent[0].mime).not.toContain("multipart");
    expect(sent[0].mime).not.toContain("application/pdf");
  });
  it("the copy: T1 has no link or attachment promise, T2 says the PDF is attached", () => {
    for (const k of ["P1", "P2"] as const) expect(COLD_P[k].text).not.toMatch(/https?:|\{reportUrl\}|attached/);
    expect(FOLLOWUPS_P[0]).toMatch(/attached the \{domain\} report as a PDF/);
  });
});
