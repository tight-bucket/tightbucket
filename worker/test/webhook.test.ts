import { describe, expect, it } from "vitest";
import { signStandardWebhook, verifyStandardWebhook } from "../src/webhooks/verify";
import { extract } from "../src/webhooks/whop";
import { bytesToB64, hmacSha256 } from "../src/lib/crypto";

const SECRET = "ws_test_secret";
const body = JSON.stringify({ id: "evt_1", type: "payment.succeeded", data: { id: "pay_1", user: { id: "user_1", email: "A@B.com" }, plan: { id: "plan_PRO" }, total: 39 } });

describe("Standard Webhooks verification", () => {
  it("accepts a valid signature", async () => {
    const ts = Math.floor(Date.now() / 1000);
    const sig = await signStandardWebhook(SECRET, "msg_1", ts, body);
    expect(await verifyStandardWebhook(SECRET, { id: "msg_1", timestamp: String(ts), signature: sig }, body)).toBe(true);
  });
  it("accepts when one of several space-separated signatures matches", async () => {
    const ts = Math.floor(Date.now() / 1000);
    const sig = await signStandardWebhook(SECRET, "msg_1", ts, body);
    expect(await verifyStandardWebhook(SECRET, { id: "msg_1", timestamp: String(ts), signature: `v1,bogus ${sig}` }, body)).toBe(true);
  });
  it("rejects tampered body, wrong id, stale timestamp, missing headers", async () => {
    const ts = Math.floor(Date.now() / 1000);
    const sig = await signStandardWebhook(SECRET, "msg_1", ts, body);
    expect(await verifyStandardWebhook(SECRET, { id: "msg_1", timestamp: String(ts), signature: sig }, body + " ")).toBe(false);
    expect(await verifyStandardWebhook(SECRET, { id: "msg_2", timestamp: String(ts), signature: sig }, body)).toBe(false);
    const old = ts - 600;
    const oldSig = await signStandardWebhook(SECRET, "msg_1", old, body);
    expect(await verifyStandardWebhook(SECRET, { id: "msg_1", timestamp: String(old), signature: oldSig }, body)).toBe(false);
    expect(await verifyStandardWebhook(SECRET, { id: null, timestamp: String(ts), signature: sig }, body)).toBe(false);
  });
  it("supports base64 whsec_ secrets (Standard Webhooks convention)", async () => {
    const raw = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const secret = `whsec_${bytesToB64(raw)}`;
    const ts = Math.floor(Date.now() / 1000);
    const sig = `v1,${bytesToB64(await hmacSha256(raw, `m.${ts}.${body}`))}`;
    expect(await verifyStandardWebhook(secret, { id: "m", timestamp: String(ts), signature: sig }, body)).toBe(true);
  });
});

describe("Whop payload extraction", () => {
  it("normalises payment fields", () => {
    const x = extract(JSON.parse(body));
    expect(x).toMatchObject({ type: "payment.succeeded", userId: "user_1", email: "a@b.com", planId: "plan_PRO", paymentId: "pay_1", amount: 39 });
  });
  it("uses data.id as membership id for membership events", () => {
    const x = extract({ type: "membership.activated", data: { id: "mem_1", user_id: "user_9", plan_id: "plan_FREE" } });
    expect(x).toMatchObject({ membershipId: "mem_1", userId: "user_9", planId: "plan_FREE", paymentId: null });
  });
});
