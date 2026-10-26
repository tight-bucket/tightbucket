import { describe, expect, it } from "vitest";
import { buildMime, encodeHeaderWord, formatAddress, toGmailRaw } from "../src/mail/mime";
import { b64ToBytes, b64urlToStr } from "../src/lib/crypto";

const dec = (s: string) => new TextDecoder().decode(b64ToBytes(s.replace(/\r\n/g, "")));

describe("MIME builder", () => {
  it("builds a text/plain message with base64 UTF-8 body", () => {
    const m = buildMime({ from: "me@x.com", fromName: "Tendai", to: "you@y.com", subject: "Hi", text: "Héllo ✓" });
    expect(m).toContain("From: Tendai <me@x.com>");
    expect(m).toContain('Content-Type: text/plain; charset="UTF-8"');
    expect(dec(m.split("\r\n\r\n")[1])).toBe("Héllo ✓");
  });
  it("encodes non-ASCII subjects (RFC 2047) and leaves ASCII alone", () => {
    expect(encodeHeaderWord("Plain")).toBe("Plain");
    expect(encodeHeaderWord("Café")).toMatch(/^=\?UTF-8\?B\?.+\?=$/);
  });
  it("blocks header injection", () => {
    const m = buildMime({ from: "me@x.com", to: "you@y.com", subject: "Hi\r\nBcc: evil@z.com", text: "x" });
    expect(m).not.toMatch(/\r\nBcc:/);
    expect(() => formatAddress("a@b.com>\r\nBcc: c@d.com")).toThrow();
  });
  it("adds threading + RFC 8058 one-click unsubscribe headers", () => {
    const m = buildMime({ from: "me@x.com", to: "you@y.com", subject: "Re: x", text: "x", inReplyTo: "<abc@mail>", listUnsubscribe: "https://s.com/u/t" });
    expect(m).toContain("In-Reply-To: <abc@mail>");
    expect(m).toContain("References: <abc@mail>");
    expect(m).toContain("List-Unsubscribe: <https://s.com/u/t>");
    expect(m).toContain("List-Unsubscribe-Post: List-Unsubscribe=One-Click");
  });
  it("builds multipart/alternative when html is provided", () => {
    const m = buildMime({ from: "me@x.com", to: "you@y.com", subject: "x", text: "t", html: "<b>h</b>" }, "seed");
    expect(m).toContain('multipart/alternative; boundary="b_seed"');
    expect(m.trimEnd().endsWith("--b_seed--")).toBe(true);
  });
  it("encodes raw as base64url round-trippable", () => {
    const mime = "Subject: x\r\n\r\nbody";
    expect(toGmailRaw(mime)).not.toMatch(/[+/=]/);
    expect(b64urlToStr(toGmailRaw(mime))).toBe(mime);
  });
});
