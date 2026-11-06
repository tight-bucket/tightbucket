import { describe, expect, it } from "vitest";
import { ctx, page, HOME_SAAS, SIGNUP_LONG } from "./fixtures";
import { ALL_CHECKS, checksFor, evaluate, scoreFindings, sortFindings } from "../src/audit/registry";
import { MODULES } from "../src/env";
import { templateSummary } from "../src/audit/runner";

describe("check registry", () => {
  it("has unique ids and ≥3 module-specific checks per audience", () => {
    const ids = ALL_CHECKS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const m of MODULES) expect(checksFor(m).filter((c) => c.modules !== "all").length).toBeGreaterThanOrEqual(3);
  });
  it("never throws on an empty page", () => {
    for (const m of MODULES) expect(() => evaluate(ctx(m, ""))).not.toThrow();
  });
});

describe("SaaS audit", () => {
  const c = ctx("saas", HOME_SAAS, {
    sub: { signup: page(SIGNUP_LONG, "https://app.acme.com/signup") },
    psi: { performance: 34, lcpMs: 4200, cls: 0.02, tbtMs: 300, totalBytes: 2_500_000, reportUrl: "https://pagespeed.web.dev/analysis?url=x" },
    dns: { spf: "v=spf1 include:_spf.google.com ~all", dmarc: null, dmarcPolicy: null, dkimSelectors: [], mx: ["aspmx.l.google.com."] },
  });
  const r = evaluate(c);
  const f = (id: string) => r.findings.find((x) => x.checkId === id);
  it("flags slow mobile, long signup form and missing DMARC", () => {
    expect(f("speed.mobile_score")).toMatchObject({ pass: false, metric: "34/100" });
    expect(f("saas.signup_friction")).toMatchObject({ pass: false, metric: "7 fields", severity: "med" });
    expect(f("email.dmarc")).toMatchObject({ pass: false, severity: "high" });
  });
  it("passes things the page does right", () => {
    expect(f("saas.low_risk_start")?.pass).toBe(true);
    expect(f("mobile.viewport")?.pass).toBe(true);
    expect(f("email.spf")?.pass).toBe(true);
  });
  it("skips non-applicable checks (no pricing page fetched, no DKIM evidence)", () => {
    expect(f("saas.annual_option")).toBeUndefined();
    expect(f("email.dkim")).toBeUndefined();
  });
  it("sorts fails first by severity and builds a summary", () => {
    expect(r.findings[0].pass).toBe(false);
    expect(r.findings[0].severity).toBe("high");
    expect(r.score).toBeGreaterThan(0);
    expect(r.score).toBeLessThan(100);
    expect(templateSummary(r)).toContain(`acme.com scored ${r.score}/100`);
  });
});

describe("other modules", () => {
  it("sales: demo path + long demo form + no booking tool", () => {
    const home = `<a href="/demo">Book a demo</a>`;
    const demo = `<form><input name="a"><input name="b"><input name="c"><input name="d"><input name="e"><input name="f"><input name="g"><input name="h"><input name="i"></form>`;
    const r = evaluate(ctx("sales", home, { sub: { demo: page(demo, "https://acme.com/demo") } }));
    expect(r.findings.find((x) => x.checkId === "sales.demo_path")?.pass).toBe(true);
    expect(r.findings.find((x) => x.checkId === "sales.demo_form_length")).toMatchObject({ pass: false, severity: "high" });
    expect(r.findings.find((x) => x.checkId === "sales.instant_booking")?.pass).toBe(false);
  });
  // A storefront is a homepage PLUS a product page. Testing the product checks against a homepage-only fixture is
  // what hid a real bug: when the product page could not be opened the checks still ran against the homepage and
  // reported "no add-to-cart, no reviews" as defects on the prospect's site.
  const PRODUCT = `<h1>Selvedge jean</h1><p>Free shipping on orders over $50. 30-day returns.</p>
    <button name="add">Add to cart</button><script src="https://cdn.judge.me/w.js"></script>`;
  const storefront = () => ctx("ecom", `<a href="/products/jean">Shop</a>`, {
    sub: { product: page(PRODUCT, "https://acme.com/products/jean") },
  });
  it("ecom: detects review vendors and shipping copy on a real product page", () => {
    const r = evaluate(storefront());
    expect(r.findings.find((x) => x.checkId === "ecom.shipping_clarity")?.pass).toBe(true);
    expect(r.findings.find((x) => x.checkId === "ecom.returns")?.pass).toBe(true);
    expect(r.findings.find((x) => x.checkId === "ecom.reviews")?.metric).toContain("Judge.me");
    expect(r.findings.find((x) => x.checkId === "ecom.atc_cta")?.pass).toBe(true);
  });
  it("ecom: accepts a shipping promise phrased in the middle, e.g. 'Free UK delivery over £100'", () => {
    const r = evaluate(ctx("ecom", `<a href="/products/jean">Shop</a>`, {
      sub: { product: page(`<p>Free UK delivery over £100.</p>`, "https://acme.com/products/jean") },
    }));
    expect(r.findings.find((x) => x.checkId === "ecom.shipping_clarity")?.pass).toBe(true);
  });
  it("ecom: stays silent about the product page when it could not be opened", () => {
    // Homepage only: we never saw a product page, so we must not claim its buttons/reviews are missing.
    const r = evaluate(ctx("ecom", `<p>Welcome to the shop.</p>`));
    for (const id of ["ecom.shipping_clarity", "ecom.returns", "ecom.reviews", "ecom.atc_cta"])
      expect(r.findings.find((x) => x.checkId === id), `${id} must be skipped, not failed`).toBeUndefined();
  });
  it("ecom: a product page that is really the homepage is not counted as a product page", () => {
    const r = evaluate(ctx("ecom", `<p>Welcome to the shop.</p>`, {
      sub: { product: page(`<p>Welcome to the shop.</p>`, "https://acme.com/") },
    }));
    expect(r.findings.find((x) => x.checkId === "ecom.atc_cta")).toBeUndefined();
  });
  it("agency: niche + quantified proof", () => {
    const r = evaluate(ctx("agency", `<title>Paid social for Shopify brands</title><h1>Growth for ecommerce</h1><p>+38% ROAS, $2.1M pipeline, 3x leads</p><a href="/case-studies">Case studies</a>`));
    expect(r.findings.find((x) => x.checkId === "agency.niche")?.pass).toBe(true);
    expect(r.findings.find((x) => x.checkId === "agency.proof_numbers")?.pass).toBe(true);
    expect(r.findings.find((x) => x.checkId === "agency.case_studies")?.pass).toBe(true);
  });
});

describe("scoring", () => {
  it("is the weighted pass ratio", () => {
    expect(scoreFindings([{ pass: true, weight: 3 }, { pass: false, weight: 1 }])).toBe(75);
    expect(scoreFindings([])).toBe(0);
  });
  it("sorts fail/high before fail/low before pass", () => {
    const base = { checkId: "x", title: "x", metric: "", evidence: "", fix: "" };
    const s = sortFindings([
      { ...base, pass: true, severity: "high", weight: 9 },
      { ...base, pass: false, severity: "low", weight: 9 },
      { ...base, pass: false, severity: "high", weight: 1 },
    ]);
    expect(s.map((f) => `${f.pass}:${f.severity}`)).toEqual(["false:high", "false:low", "true:high"]);
  });
});

describe("email checks run on the organizational domain (Leads smoke test, 2026-11-06)", () => {
  it("orgDomain: subdomain stores use the brand's domain; country suffixes and shared platforms are kept whole", async () => {
    const { orgDomain } = await import("../src/audit/dns");
    expect(orgDomain("shop.dc.com")).toBe("dc.com");
    expect(orgDomain("acme.com")).toBe("acme.com");
    expect(orgDomain("www.brand.co.uk")).toBe("brand.co.uk");
    expect(orgDomain("brand.com.au")).toBe("brand.com.au");
    expect(orgDomain("store.eu.brand.de")).toBe("brand.de");
    expect(orgDomain("acme.myshopify.com")).toBe("acme.myshopify.com");
    expect(orgDomain("x.github.io")).toBe("x.github.io");
  });
  it("findings name the domain that was checked, not the shop host", () => {
    const dns = { mailDomain: "dc.com", spf: null, dmarc: null, dmarcPolicy: null, dkimSelectors: [], mx: [] };
    const f = evaluate(ctx("ecom", "<html><body>x</body></html>", { domain: "shop.dc.com", dns })).findings;
    const dmarc = f.find((x) => x.checkId === "email.dmarc")!, spf = f.find((x) => x.checkId === "email.spf")!;
    expect(dmarc.evidence).toBe("DNS TXT _dmarc.dc.com not found");
    expect(spf.evidence).toBe("No v=spf1 TXT on dc.com");
  });
});
