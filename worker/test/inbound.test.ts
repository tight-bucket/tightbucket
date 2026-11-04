import { describe, expect, it } from "vitest";
import { classifyInbound, failedRecipient } from "../src/mail/inbound";
import fixtures from "./fixtures/inbound.json";

// Owner 2026-11-04: wrong inbox, full inbox, unavailable, unmonitored are delivery problems, never stop replies.
describe("inbound classifier (shared fixtures)", () => {
  for (const f of fixtures as { name: string; from: string; subject: string; text: string; headers?: Record<string, string>; kind: string }[]) {
    it(f.name, () => expect(classifyInbound(f).kind).toBe(f.kind));
  }
  it("names the failed recipient", () => {
    expect(failedRecipient({ text: "Final-Recipient: rfc822; Gone@Shop.co.zw" }, ["gone@shop.co.zw"])).toBe("gone@shop.co.zw");
  });
});
