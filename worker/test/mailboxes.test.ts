// Mailbox lanes (personal Gmail & co.): SMTP/IMAP protocol, MIME parsing, reply rules, contact discovery, lane routing.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeD1 } from "./helpers/d1";
import { connFromStreams } from "../src/mail/wire";
import { SmtpError, SmtpSession, classify, dotStuff } from "../src/mail/smtp";
import { decodeCfEmail, pickContacts, rankEmail, emailsInPage } from "../src/audit/contacts";
import { getState, smtpMailboxes } from "../src/mail/mailboxes";
import { enqueue, footerFor, processOutbox } from "../src/mail/outbox";
import { _resetQuotaState } from "../src/lib/quota";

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
    expect(boxes[0]).toMatchObject({ id: "gm1", user: "me@gmail.com", smtpPort: 465, imapPort: 993, hourly: 8, spamFolder: "[Gmail]/Spam", imapHost: "imap.gmail.com" });
    expect(boxes[0].classes).toEqual(["transactional", "digest", "nurture"]);
    expect(smtpMailboxes({ MAILBOXES: "not json" } as any)).toEqual([]);
  });
});

// ---------- D1-backed integration ----------
let env: any, q: (sql: string, ...b: unknown[]) => any[];
const base = {
  SITE_URL: "https://0x.tightbucket.workers.dev", OWNER_NAME: "Sam", OWNER_EMAIL: "sam@x.com", APP_SECRET: "x".repeat(32), DEV_MODE: "false",
  EMAIL_DAILY_CAP: "400", GMAIL_MODE: "modify", LLM_MODEL: "@cf/meta/llama-3.1-8b-instruct-fp8-fast",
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

describe("outbox lanes (Gmail API not connected \u2192 the Gmail SMTP lane carries the mail)", () => {
  it("sends via the fallback lane; rows record lane + Message-ID", async () => {
    await enqueue(env, { to: "member@a.com", subject: "Welcome", text: "Hi", cls: "transactional" });
    const r = await processOutbox(env, 15);
    expect(r.sent).toBe(1);
    const rows = q("SELECT to_email, status, mailbox, rfc_message_id, body_text FROM outbox ORDER BY id");
    expect(rows.every((x) => x.mailbox === "gm1" && /^<[0-9a-f-]+@gmail\.com>$/.test(x.rfc_message_id))).toBe(true);
    expect(sent[0].mime).toMatch(/^From: TightBucket <tb@gmail\.com>/m);
    // The SMTP fallback sends the assembled MIME (text + transactional footer), not the stored body.
    expect(decodeBody(sent[0].mime)).toContain("Delete my data:");
  });

  it("a malformed address fails that row only; the lane keeps sending", async () => {
    await enqueue(env, { to: "REPLACE_WITH_YOUR_GMAIL", subject: "digest", text: "t", cls: "digest" });
    await enqueue(env, { to: "member@a.com", subject: "Welcome", text: "Hi", cls: "transactional" });
    const r = await processOutbox(env, 15);
    expect(r).toMatchObject({ sent: 1, failed: 1 });
    expect(sent.map((s) => s.to)).toEqual(["member@a.com"]);
    expect((await getState(env, "gm1")).status).toBe("ok");
  });

  it("legacy cold/reply rows are skipped, never sent", async () => {
    q("INSERT INTO outbox (to_email, subject, body_text, class, priority, mailbox) VALUES ('old@a.io', 's', 't', 'cold', 4, 'gm1')");
    q("INSERT INTO outbox (to_email, subject, body_text, class, priority, mailbox) VALUES ('old@b.io', 's', 't', 'reply', 2, 'gm1')");
    const r = await processOutbox(env, 15);
    expect(r.sent).toBe(0);
    expect(sent).toEqual([]);
    expect(q("SELECT class, status, error FROM outbox ORDER BY id")).toEqual([
      { class: "cold", status: "skipped", error: "unsupported mail class" },
      { class: "reply", status: "skipped", error: "unsupported mail class" },
    ]);
  });

  it("an SMTP login failure pauses the lane and keeps the mail", async () => {
    vi.spyOn(SmtpSession, "open").mockRejectedValue(new SmtpError("auth", 535, "SMTP auth 535: authentication failed"));
    await enqueue(env, { to: "member@a.com", subject: "Welcome", text: "Hi", cls: "transactional", mailbox: "gm1" });
    const r = await processOutbox(env, 15);
    expect(r).toMatchObject({ sent: 0, deferred: 1 });
    expect((await getState(env, "gm1")).status).toBe("paused");
    expect(q("SELECT status FROM outbox")[0].status).toBe("pending");
    expect((await processOutbox(env, 15)).sent).toBe(0); // paused lane: nothing leaves
  });
});
