// Regression tests for the full-code review fixes (see docs: each one is a way the pipeline could break).
import { describe, expect, it } from "vitest";
import { makeD1 } from "./helpers/d1";
import { encodeHeaderWord, formatAddress } from "../src/mail/mime";
import { classify } from "../src/llm";
import { readTextLimited } from "../src/lib/security";
import { HttpError } from "../src/lib/http";
import { contactEmail, signer } from "../src/lib/identity";
import { smtpMailboxes } from "../src/mail/mailboxes";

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
  const base: any = { OWNER_NAME: "REPLACE_WITH_YOUR_FIRST_NAME", OWNER_EMAIL: "REPLACE_WITH_YOUR_GMAIL", SITE_URL: "https://0x.tightbucket.workers.dev",
    CONTACT_EMAIL: "hello@tightbucket.com", MAILBOXES: '[{"id":"gm1","host":"smtp.gmail.com"}]', MAILBOX_GM1_USER: "box@gmail.com", MAILBOX_GM1_PASS: "p" };
  it("never signs as the placeholder, never shows a dead @tightbucket.com contact before the domain is live", () => {
    expect(signer(base)).toBe("The TightBucket team");
    expect(contactEmail(base)).toBe("box@gmail.com");
    expect(contactEmail({ ...base, SITE_URL: "https://tightbucket.pages.dev" })).toBe("box@gmail.com"); // @tightbucket.com retired: still undeliverable on the pages.dev site
    expect(smtpMailboxes(base)[0].fromName).toBe("TightBucket");
  });
  it("mailbox classes: typos are dropped, an all-typo list falls back to the defaults", () => {
    const mk = (classes: unknown) => smtpMailboxes({ ...base, MAILBOXES: JSON.stringify([{ id: "gm1", host: "h", classes }]) })[0].classes;
    expect(mk(["nurture", "replys"])).toEqual(["nurture"]);
    expect(mk(["nope"])).toEqual(["transactional", "digest", "nurture"]);
  });
});
