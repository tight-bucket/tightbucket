// Regression tests for the full-code review fixes (see docs: each one is a way the pipeline could break).
import { describe, expect, it } from "vitest";
import { makeD1 } from "./helpers/d1";
import { recordBounce, ruleIntent } from "../src/mail/triage";
import { encodeHeaderWord, formatAddress } from "../src/mail/mime";
import { classify } from "../src/llm";
import { readTextLimited } from "../src/lib/security";
import { HttpError } from "../src/lib/http";
import { contactEmail, signer } from "../src/lib/identity";
import { smtpMailboxes } from "../src/mail/mailboxes";

describe("reply rules read the sender's own words, not our quoted mail", () => {
  it.each([
    ["Re: quick question", "Interesting.\n\nOn Mon, TightBucket wrote:\n> Reply 'stop' or delete my data here: https://x/u/1", null],
    ["Re: what would it cost to fix acme.io?", "Interesting", null],
    ["Re: x", "Thanks!\n\n> What would the fix cost?", null],
    ["unsubscribe", "", "unsubscribe"],
    ["Re: x", "unsubscribe", "unsubscribe"],
  ])("%s / %j → %s", (s, b, want) => expect(ruleIntent(s, b)).toBe(want));
});

describe("MIME headers", () => {
  it("long non-ASCII subjects are split into several ≤75-char encoded words that decode back intact", () => {
    const subject = "Ваш сайт теряет клиентов: вот что мы нашли на главной странице и в форме регистрации ✓";
    const enc = encodeHeaderWord(subject);
    const words = enc.split("\r\n ");
    expect(words.length).toBeGreaterThan(1);
    for (const w of words) { expect(w.length).toBeLessThanOrEqual(75); expect(w).toMatch(/^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/); }
    const bytes = words.flatMap((w) => [...atob(w.slice(10, -2))].map((c) => c.charCodeAt(0)));
    expect(new TextDecoder().decode(new Uint8Array(bytes))).toBe(subject);
  });
  it("display names with specials are quoted; quotes/backslashes can't break out", () => {
    expect(formatAddress("a@b.com", "Smith, Jane")).toBe('"Smith, Jane" <a@b.com>');
    expect(formatAddress("a@b.com", "TightBucket")).toBe("TightBucket <a@b.com>");
    // the injected quote is stripped, so the fake address stays inside the quoted display name
    expect(formatAddress("a@b.com", 'Evil" <x@y.z>, "')).toBe('"Evil <x@y.z>," <a@b.com>');
  });
});

describe("bounces", () => {
  it("only addresses we actually sent to are opted out / marked bounced", async () => {
    const { DB, q } = await makeD1();
    const env: any = { DB };
    q("INSERT INTO outbox (to_email, subject, body_text, class, priority, status, sent_at) VALUES ('real@acme.io', 's', 'b', 'cold', 4, 'sent', datetime('now'))");
    await recordBounce(env, "quoted-stranger@other.io");
    expect(q("SELECT COUNT(*) AS n FROM optouts")[0].n).toBe(0);
    await recordBounce(env, "REAL@acme.io");
    expect(q("SELECT email, source FROM optouts")).toEqual([{ email: "real@acme.io", source: "bounce" }]);
    expect(q("SELECT error FROM outbox")[0].error).toBe("bounced");
  });
});

describe("llm.classify label matching", () => {
  it("'not now' / 'Not_now.' map to not_now", async () => {
    for (const out of ["not now", "Not_now.", "NOT-NOW"]) {
      const env: any = { AI: { run: async () => ({ response: out }) }, LLM_MODEL: "m", DB: (await makeD1()).DB };
      expect(await classify(env, "text", ["interested", "not_now", "unsubscribe"] as const, "Classify.", "interested")).toBe("not_now");
    }
  });
});

describe("request bodies", () => {
  it("readTextLimited stops a chunked body at the cap instead of buffering it all", async () => {
    const big = new ReadableStream({ start(c) { for (let i = 0; i < 40; i++) c.enqueue(new Uint8Array(10_000)); c.close(); } });
    const req = new Request("https://x/", { method: "POST", body: big, duplex: "half" } as any);
    await expect(readTextLimited(req, 100_000)).rejects.toBeInstanceOf(HttpError);
  });
});

describe("identity while placeholders are still set", () => {
  const base: any = { OWNER_NAME: "REPLACE_WITH_YOUR_FIRST_NAME", OWNER_EMAIL: "REPLACE_WITH_YOUR_GMAIL", SITE_URL: "https://tightbucket.attestos.workers.dev",
    CONTACT_EMAIL: "hello@tightbucket.com", MAILBOXES: '[{"id":"gm1","host":"smtp.gmail.com"}]', MAILBOX_GM1_USER: "box@gmail.com", MAILBOX_GM1_PASS: "p" };
  it("never signs as the placeholder, never shows a dead @tightbucket.com contact before the domain is live", () => {
    expect(signer(base)).toBe("The TightBucket team");
    expect(contactEmail(base)).toBe("box@gmail.com");
    expect(contactEmail({ ...base, SITE_URL: "https://tightbucket.com" })).toBe("hello@tightbucket.com");
    expect(smtpMailboxes(base)[0].fromName).toBe("TightBucket");
  });
  it("mailbox classes: typos are dropped, an all-typo list falls back to the defaults", () => {
    const mk = (classes: unknown) => smtpMailboxes({ ...base, MAILBOXES: JSON.stringify([{ id: "gm1", host: "h", classes }]) })[0].classes;
    expect(mk(["cold", "replys"])).toEqual(["cold"]);
    expect(mk(["nope"])).toEqual(["cold", "reply", "transactional", "digest"]);
  });
});
