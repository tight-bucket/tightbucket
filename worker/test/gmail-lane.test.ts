// Gmail app-password route (docs/GMAIL.md): personal Gmail over SMTP 465 / IMAP 993, no Google Cloud project.
import { describe, expect, it } from "vitest";
import { PROVIDERS, smtpMailboxes } from "../src/mail/mailboxes";

const env = (cfg: unknown[], extra: Record<string, string> = {}) =>
  ({ MAILBOXES: JSON.stringify(cfg), MAILBOX_GM1_USER: "Shop.Owner@Gmail.com", MAILBOX_GM1_PASS: "abcd efgh ijkl mnop", ...extra }) as any;

describe("gmail lane preset", () => {
  it("fills Gmail SMTP/IMAP hosts, ports and the Gmail spam folder from the provider name", () => {
    expect(smtpMailboxes(env([{ id: "gm1", provider: "gmail" }]))[0]).toMatchObject({
      provider: "gmail", host: "smtp.gmail.com", imapHost: "imap.gmail.com", smtpPort: 465, imapPort: 993, spamFolder: "[Gmail]/Spam", user: "shop.owner@gmail.com",
    });
  });
  it("defaults to gmail when no host is given", () => {
    expect(smtpMailboxes(env([{ id: "gm1" }]))[0].host).toBe("smtp.gmail.com");
  });
  it("strips the display spaces Google shows in app passwords", () => {
    expect(smtpMailboxes(env([{ id: "gm1" }]))[0].pass).toBe("abcdefghijklmnop");
  });
  it("clamps hourly so no rolling 24 h can reach Google's ~500 limit", () => {
    const [m] = smtpMailboxes(env([{ id: "gm1", provider: "gmail", hourly: 60 }]));
    expect(m.hourly).toBe(PROVIDERS.gmail.hourlyMax);
    expect(m.hourly * 24).toBeLessThan(500);
  });
  it("stays off until both secrets exist", () => {
    expect(smtpMailboxes({ MAILBOXES: '[{"id":"gm1","provider":"gmail"}]', MAILBOX_GM1_USER: "a@gmail.com" } as any)).toHaveLength(0);
  });
  it("a custom host keeps working, reading IMAP from the same host", () => {
    expect(smtpMailboxes(env([{ id: "gm1", host: "mail.example.org" }]))[0]).toMatchObject({ provider: "custom", imapHost: "mail.example.org", spamFolder: "INBOX/spam" });
  });
});
