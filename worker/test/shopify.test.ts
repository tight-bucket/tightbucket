import { describe, expect, it } from "vitest";
import { isShopDomain, signQueryForTest, signWebhookForTest, verifyQueryHmac, verifyWebhookHmac } from "../../integrations/shopify-app/src/hmac";

describe("Shopify HMAC", () => {
  it("verifies install query HMAC and rejects tampering", async () => {
    const p = new URLSearchParams({ shop: "acme.myshopify.com", timestamp: "1700000000", code: "abc" });
    p.set("hmac", await signQueryForTest("sec", p));
    expect(await verifyQueryHmac("sec", p)).toBe(true);
    p.set("shop", "evil.myshopify.com");
    expect(await verifyQueryHmac("sec", p)).toBe(false);
  });
  it("verifies webhook HMAC", async () => {
    const body = '{"shop_id":1}';
    expect(await verifyWebhookHmac("sec", body, await signWebhookForTest("sec", body))).toBe(true);
    expect(await verifyWebhookHmac("sec", body + " ", await signWebhookForTest("sec", body))).toBe(false);
  });
  it("validates shop domains", () => {
    expect(isShopDomain("acme-store.myshopify.com")).toBe(true);
    expect(isShopDomain("acme.myshopify.com.evil.com")).toBe(false);
    expect(isShopDomain(null)).toBe(false);
  });
});
