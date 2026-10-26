import { describe, expect, it } from "vitest";
import { page, HOME_SAAS } from "./fixtures";
import { parseAttrs, decodeEntities } from "../src/audit/extract";
import { discoverSubpages, sameSite } from "../src/audit/discover";

describe("extractFacts", () => {
  const p = page(HOME_SAAS);
  it("reads head metadata", () => {
    expect(p.title).toBe("Acme — Analytics for B2B SaaS teams");
    expect(p.metaDescription).toMatch(/^Acme gives/);
    expect(p.viewport).toBe(true);
    expect(p.ogImage).toBe(true);
    expect(p.lang).toBe("en");
  });
  it("collects headings, links, mailtos, scripts, images, JSON-LD", () => {
    expect(p.h1).toEqual(["Product analytics for SaaS"]);
    expect(p.links.find((l) => l.text === "Pricing")?.href).toBe("https://acme.com/pricing");
    expect(p.mailtos).toEqual(["hello@acme.com"]);
    expect(p.scripts[0]).toContain("intercom");
    expect(p.images.filter((i) => i.alt === null)).toHaveLength(1);
    expect(p.jsonLdTypes).toContain("Organization");
  });
  it("excludes script contents from visible text", () => {
    expect(p.text).toContain("no credit card required");
    expect(p.text).not.toContain("should not appear");
  });
  it("parses attributes and entities", () => {
    expect(parseAttrs(`<input type="email" name='e' required>`)).toEqual({ type: "email", name: "e", required: "" });
    expect(decodeEntities("A &amp; B &#39;c&#39; &#x41;")).toBe("A & B 'c' A");
  });
});

describe("discoverSubpages", () => {
  const p = page(HOME_SAAS);
  it("finds pricing and cross-subdomain signup for SaaS", () => {
    expect(discoverSubpages(p, "acme.com", "saas")).toEqual({ pricing: "https://acme.com/pricing", signup: "https://app.acme.com/signup" });
  });
  it("same-site check accepts subdomains only", () => {
    expect(sameSite("https://app.acme.com/x", "acme.com")).toBe(true);
    expect(sameSite("https://acme.com.evil.io/x", "acme.com")).toBe(false);
  });
});
