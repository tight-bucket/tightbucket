// @ts-nocheck — exercises plain-JS browser modules; types are inferred loosely from JS.
import { describe, expect, it } from "vitest";
import { gradeColdEmail, gradePricingPage, gradeDemoForm } from "../../apps/web/assets/graders.js";
import { parseCsv, toCsv, churnRisk, leadScore } from "../../apps/web/assets/csv.js";
import { cartAbandonment, saasChurn, pipelineVelocity } from "../../apps/web/assets/calculators.js";

describe("browser graders", () => {
  it("cold email: good email beats a spammy one", () => {
    const good = gradeColdEmail("quick idea for acme", "Hi Sam, I noticed your demo form asks for 11 fields. Teams that cut it to 4 usually see more booked calls, and you can enrich company size and industry automatically. I wrote up the three fields I would remove and why, along with the enrichment tool most of our customers use for this. It takes about ten minutes to change. Would it be useful if I sent that over to you this week?");
    const bad = gradeColdEmail("ACT NOW FREE MONEY", "We are the best. Our amazing guarantee. Click here https://a.com https://b.com. Book a 30 minute call tomorrow. {{first_name}}");
    expect(good.score).toBeGreaterThan(bad.score);
    expect(bad.checks.find((c: any) => c.id === "spam").pass).toBe(false);
    expect(bad.checks.find((c: any) => c.id === "placeholders").pass).toBe(false);
  });
  it("pricing page grader detects plans, annual and trial", () => {
    const r = gradePricingPage("Starter $19/mo for individuals. Team $49/mo Most popular. Business $99/mo. Billed annually save 20%. Free trial, no credit card. FAQ: can I cancel? Enterprise: contact sales.");
    expect(r.score).toBe(100);
  });
  it("demo form grader suggests removals", () => {
    const r = gradeDemoForm({ fields: ["First name", "Work email", "Company size", "Industry", "Budget", "Phone", "Job title"], phoneRequired: true });
    expect(r.checks.find((c: any) => c.id === "count").pass).toBe(false);
    expect(r.suggestRemove).toEqual(expect.arrayContaining(["Company size", "Industry", "Budget"]));
  });
});

describe("CSV tools", () => {
  it("parses quoted CSV and round-trips", () => {
    const rows = parseCsv('Name,Note\r\n"Acme, Inc","said ""hi"""\nB,x\n');
    expect(rows).toEqual([{ name: "Acme, Inc", note: 'said "hi"' }, { name: "B", note: "x" }]);
    expect(parseCsv(toCsv(rows))).toEqual(rows);
  });
  it("churn risk ranks inactive, under-used accounts higher", () => {
    const risky = churnRisk({ last_login_days: "28", seats_used: "2", seats_paid: "10", tickets_30d: "5", nps: "4" });
    const healthy = churnRisk({ last_login_days: "1", seats_used: "9", seats_paid: "10", tickets_30d: "0", nps: "9" });
    expect(risky.risk!).toBeGreaterThan(70);
    expect(healthy.risk!).toBeLessThan(25);
    expect(risky.reasons.length).toBeGreaterThan(2);
    expect(churnRisk({}).risk).toBeNull();
  });
  it("lead score favours senior titles in the size band", () => {
    expect(leadScore({ title: "VP Sales", employees: "120" })).toBeGreaterThan(leadScore({ title: "Sales Intern", employees: "5000" }));
  });
});

describe("calculators", () => {
  it("cart abandonment math", () => {
    const r = cartAbandonment({ sessions: 10000, atcRate: 10, checkoutRate: 25, aov: 50, improvement: 10 });
    expect(r).toMatchObject({ carts: 1000, orders: 250, abandoned: 750, monthlyLost: 37500, monthlyRecovered: 3750 });
  });
  it("churn: lowering churn raises LTV and saves ARR", () => {
    const r = saasChurn({ customers: 100, arpa: 100, churnPct: 5, reduceBy: 1 });
    expect(r.ltv).toBe(2000);
    expect(r.newLtv).toBe(2500);
    expect(r.savedArrYear).toBeGreaterThan(0);
  });
  it("pipeline velocity", () => {
    expect(pipelineVelocity({ opps: 30, winRate: 20, dealSize: 10000, cycleDays: 60, liftPct: 10 }).perDay).toBe(1000);
  });
});
