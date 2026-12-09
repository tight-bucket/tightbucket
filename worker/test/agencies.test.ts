// Build step 4: agencies found through builder credits on harvested stores, and the agency variant of the outreach
// (text-only T1 with one honest number; day 7 or a yes brings five real stores as a PDF plus one sample report under
// the agency's own name; day 14 is the last note). Real SQL over the real migrations.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeD1 } from "./helpers/d1";
import { packFindings } from "../src/audit/store";
import { loadAudit, persistAudit } from "../src/audit/runner";
import { renderReport } from "../src/render/report";
import { logoOf, offersOf } from "../src/audit/agencyFacts";
import { agencyName, agencyProfile, agencyVars, discoverAgencies, sampleLeads, samplePdf, sampleReportUrl } from "../src/growth/agencies";
import { buildDailyQueue, COLD_AG, onDomain, queueFollowups } from "../src/outreach";
import { processOutbox } from "../src/mail/outbox";
import { ingest } from "../src/mail/triage";
import { SmtpSession } from "../src/mail/smtp";
import { sampleBranding } from "../src/index";
import { _resetQuotaState } from "../src/lib/quota";

let env: any, q: (sql: string, ...b: unknown[]) => any[];
let sent: { to: string; mime: string }[];
beforeEach(async () => {
  const d = await makeD1(); q = d.q; _resetQuotaState(); sent = [];
  env = { DB: d.DB, SITE_URL: "https://0x.tightbucket.workers.dev", OWNER_NAME: "Sam", OWNER_EMAIL: "sam@x.com", APP_SECRET: "x".repeat(32), DEV_MODE: "false",
    MAIL_COORDINATOR_TEST: async () => true, EMAIL_DAILY_CAP: "400", EMAIL_CAP_COLD: "40", GMAIL_MODE: "modify", LLM_MODEL: "@cf/meta/llama-3.1-8b-instruct-fp8-fast",
    MAILBOXES: '[{"id":"gm1","host":"smtp.gmail.com","fromName":"TightBucket","daily":20,"hourly":8}]', MAILBOX_GM1_USER: "tb@gmail.com", MAILBOX_GM1_PASS: "pw" };
  q("INSERT INTO settings (key, value) VALUES ('postal_address', 'Jacaranda Labs, P.O. Box 900, Bulawayo, Zimbabwe')");
  vi.spyOn(SmtpSession, "open").mockImplementation(async () => ({ send: async (_f: string, to: string, mime: string) => { sent.push({ to, mime }); return "250 ok"; }, quit: async () => {} }) as any);
});
afterEach(() => { vi.restoreAllMocks(); });

let rank = 30_000;
async function store(domain: string, o: { country?: string | null; fails?: string[]; credit?: string | null; audited?: string; niche?: string } = {}) {
  const fails = o.fails ?? ["ecom.returns"];
  const findings = fails.map((checkId) => ({ checkId, title: checkId, pass: false, severity: "med", metric: `${checkId} measured on ${domain}`, evidence: `https://${domain}/products/x`, fix: "fix", weight: 1 }));
  q(`INSERT INTO stores (domain, rank, audited_at, status, name, country, niche, score, checks_version, fails, hard_fails, read_full, findings_z, contact_email, contact_url, credit)
     VALUES (?, ?, datetime('now', ?), 'ok', ?, ?, ?, 60, 'v1', ?, ?, 1, ?, ?, ?, ?)`,
    domain, rank++, o.audited ?? "-2 days", domain, o.country === undefined ? "US" : o.country, o.niche ?? "apparel", `,${fails.join(",")},`, `,${fails.join(",")},`,
    await packFindings(findings as any), `hello@${domain}`, `https://${domain}/pages/contact`, o.credit ?? null);
}
/** The agency's own site audit (how its published inbox is found), with what its homepage says it does. */
async function agencyAudit(domain: string, contacts: { email: string; quality: number; url: string }[], offers = ["cro"]) {
  await persistAudit(env, { module: "agency", url: `https://${domain}/`, domain, score: 92, findings: [{ checkId: "agency.cta", title: "CTA", pass: true, severity: "low", weight: 1, metric: "ok", evidence: "", fix: "" }],
    checksVersion: "t", facts: { title: "Mote Agency | Shopify design studio", offers, logo: `https://${domain}/logo.png` } } as any,
    { url: domain, module: "agency", source: "auto", summary: "s", contacts });
  q("UPDATE companies SET status = 'new' WHERE domain = ?", domain);
}
async function seedMarket(n = 7) {
  await store("client-one.com", { credit: "mote.agency" });
  for (let i = 0; i < n; i++) await store(`shop${i}.com`);
  await store("dmarc-only.com", { fails: ["email.dmarc"] });
  await store("old.com", { audited: "-40 days" });
  await store("gb-shop.co.uk", { country: "GB" });
}
const MONDAY = new Date("2026-11-09T04:06:00Z");
const latin1 = (b: Uint8Array) => new TextDecoder("latin1").decode(b);
const pdfText = (mime: string) => {
  const part = mime.split(/Content-Type: application\/pdf[^\r\n]*\r\n/)[1] || "";
  const b64 = part.split("\r\n\r\n")[1]?.split("\r\n--")[0] || "";
  return latin1(Uint8Array.from(atob(b64.replace(/\s/g, "")), (c) => c.charCodeAt(0)));
};

describe("what an agency says it does", () => {
  it("reads service words and a logo from the homepage; names the agency from its title", () => {
    expect(offersOf("We build Shopify stores and run Klaviyo email flows")).toEqual(["email", "cro"]);
    expect(offersOf("Technical SEO for ecommerce")).toEqual(["seo"]);
    expect(offersOf("We make films")).toEqual([]);
    expect(logoOf({ finalUrl: "https://mote.agency/", images: [{ src: "/a/hero.jpg", alt: "", loading: null }, { src: "/img/Mote-Logo.svg", alt: null, loading: null }] })).toBe("https://mote.agency/img/Mote-Logo.svg");
    expect(logoOf({ finalUrl: "http://mote.agency/", images: [{ src: "/logo.png", alt: "", loading: null }] })).toBeNull(); // http only: no mixed content
    expect(agencyName("Mote Agency | Shopify design", "mote.agency")).toBe("Mote Agency");
    expect(agencyName("Home", "fuelcreatives.com")).toBe("Fuelcreatives");
    expect(onDomain("hi@mote.agency", "mote.agency") && onDomain("a@mail.mote.agency", "mote.agency")).toBe(true);
    expect(onDomain("mote@gmail.com", "mote.agency") || onDomain("x@notmote.agency", "mote.agency")).toBe(false);
  });
});

describe("agency discovery from builder credits", () => {
  it("credited agencies become prospects once; theme vendors, platforms, self-credits and opted-out domains don't", async () => {
    await store("a-store.com", { credit: "mote.agency" });
    await store("b-store.com", { credit: "mote.agency" });
    await store("c-store.com", { credit: "adornthemes.com" });
    await store("d-store.com", { credit: "github.com" });
    await store("shop.brand.com", { credit: "brand.com" });
    await store("e-store.com", { credit: "gone.agency" });
    q("INSERT INTO bot_optouts (domain) VALUES ('gone.agency')");
    expect(await discoverAgencies(env)).toBe(1);
    expect(q("SELECT domain, audience, source, status FROM companies")).toEqual([{ domain: "mote.agency", audience: "agency", source: "credit", status: "new" }]);
    expect(q("SELECT detail, evidence_url FROM signals WHERE type = 'store_credit' ORDER BY detail")).toEqual([
      { detail: "a-store.com", evidence_url: "https://a-store.com/" }, { detail: "b-store.com", evidence_url: "https://b-store.com/" }]);
    q("DELETE FROM settings WHERE key = 'agencies_scan_at'");
    expect(await discoverAgencies(env)).toBe(0); // idempotent
    expect(q("SELECT COUNT(*) AS n FROM signals")[0].n).toBe(2);
  });
});

describe("agency profile and sample", () => {
  it("market from the credited stores, problem from the work it does, honest count, five real stores with no contacts", async () => {
    await seedMarket();
    await discoverAgencies(env);
    await agencyAudit("mote.agency", [{ email: "hello@mote.agency", quality: 3, url: "https://mote.agency/contact" }]);
    const id = q("SELECT id FROM companies WHERE domain = 'mote.agency'")[0].id;
    const p = (await agencyProfile(env, id))!;
    expect(p).toMatchObject({ country: "US", services: ["cro"], check: "ecom.returns", count: 8, days: 7, name: "Mote Agency", logo: "https://mote.agency/logo.png" });
    const v = (await agencyVars(env, id))!;
    expect(v).toMatchObject({ count: 8, where: " in United States", creditStore: "client-one.com", work: "store design and conversion", period: "In the last 7 days" });
    const leads = await sampleLeads(env, p);
    expect(leads).toHaveLength(5);
    expect(leads.map((l) => l.domain)).not.toContain("client-one.com"); // never their own client
    expect(leads.every((l) => /^shop\d\.com$/.test(l.domain) && l.where.startsWith("https://") && /^\d{4}-\d{2}-\d{2}$/.test(l.checked))).toBe(true);
    const pdf = (await samplePdf(env, id, "Jacaranda Labs, P.O. Box 900, Bulawayo, Zimbabwe"))!;
    const text = latin1(pdf.content);
    expect(text).toContain("shop0.com");
    expect(text).not.toMatch(/hello@shop/); // contacts stay in the app
    expect(text).toContain("Bulawayo");
  });

  it("an email-only agency is pitched the email problem; too few matching stores means no pitch", async () => {
    await seedMarket(1);
    for (let i = 0; i < 3; i++) await store(`mail${i}.com`, { fails: ["email.dmarc"] });
    await discoverAgencies(env);
    await agencyAudit("mote.agency", [], ["email"]);
    const id = q("SELECT id FROM companies WHERE domain = 'mote.agency'")[0].id;
    expect(await agencyProfile(env, id)).toMatchObject({ check: "email.dmarc", count: 4 });
    q("UPDATE stores SET hard_fails = ',ecom.returns,' WHERE hard_fails LIKE '%dmarc%'");
    expect(await agencyVars(env, id)).toBeNull();
  });

  it("the sample report carries the agency's name and logo, is made once, and hides our upsell", async () => {
    await seedMarket();
    await discoverAgencies(env);
    await agencyAudit("mote.agency", []);
    const id = q("SELECT id FROM companies WHERE domain = 'mote.agency'")[0].id;
    const url = (await sampleReportUrl(env, id))!;
    expect(url).toMatch(/^https:\/\/0x\.tightbucket\.workers\.dev\/r\/shop0-com-/);
    expect(await sampleReportUrl(env, id)).toBe(url);
    expect(q("SELECT COUNT(*) AS n FROM audits WHERE source = 'sample'")[0].n).toBe(1);
    const a = (await loadAudit(env, url.split("/r/")[1]))!;
    const b = sampleBranding(a.facts)!;
    expect(b).toEqual({ name: "Mote Agency", logoUrl: "https://mote.agency/logo.png", website: "https://mote.agency" });
    const html = renderReport(env, a, { branding: b });
    expect(html).toContain("Mote Agency");
    expect(html).toContain("https://mote.agency/logo.png");
    expect(html).not.toContain("Have us fix");
    expect(sampleBranding({ branding: { name: "X", logoUrl: "javascript:alert(1)" } })).toEqual({ name: "X" });
  });
});

describe("agency outreach: T1, day 7, reply", () => {
  async function ready(contacts: { email: string; quality: number; url: string }[]) {
    await seedMarket();
    await discoverAgencies(env);
    await agencyAudit("mote.agency", contacts);
    return q("SELECT id FROM companies WHERE domain = 'mote.agency'")[0].id as number;
  }

  it("T1 goes only to an inbox on the agency's own domain, text only, with the number and the credit", async () => {
    await ready([{ email: "mote.studio@gmail.com", quality: 4, url: "https://mote.agency/" }, { email: "hello@mote.agency", quality: 3, url: "https://mote.agency/contact" }]);
    const r = await buildDailyQueue(env, MONDAY);
    expect(r.cold).toBe(1);
    const o = q("SELECT to_email, subject, body_text, mailbox FROM outbox")[0];
    expect(o.to_email).toBe("hello@mote.agency");
    expect(o.subject).toBe("your credit on client-one.com");
    expect(o.body_text).toContain("I found Mote Agency through your credit on client-one.com.");
    expect(o.body_text).toContain("In the last 7 days we checked online stores in United States and found 8 with no returns window anywhere near the buy button.");
    expect(o.body_text).not.toMatch(/https?:\/\/|workers\.dev|\.dev\//);
    expect(q("SELECT step, variant, status FROM touches")[0]).toEqual({ step: 1, variant: "AG1", status: "queued" });
    expect(COLD_AG.text).not.toMatch(/\{reportUrl\}|\{sampleUrl\}/);
  });

  it("with only an off-domain address the agency goes to the LinkedIn list instead", async () => {
    await ready([{ email: "mote.studio@gmail.com", quality: 4, url: "https://mote.agency/" }]);
    const r = await buildDailyQueue(env, MONDAY);
    expect(r).toMatchObject({ cold: 0, linkedin: 1 });
    const t = q("SELECT channel, variant, body FROM touches")[0];
    expect(t).toMatchObject({ channel: "linkedin", variant: "AG1" });
    expect(t.body).toContain("your credit on client-one.com");
  });

  it("day 7: five stores attached as a PDF and one sample report under their name; a yes gets the pack once", async () => {
    const id = await ready([{ email: "hello@mote.agency", quality: 3, url: "https://mote.agency/contact" }]);
    await buildDailyQueue(env, MONDAY);
    q("UPDATE outbox SET send_after = datetime('now','-1 minute')");
    await processOutbox(env, 5);
    expect(sent).toHaveLength(1);
    expect(sent[0].mime).not.toContain("application/pdf"); // T1: no attachment
    q("UPDATE touches SET sent_at = datetime('now','-8 days')");
    expect(await queueFollowups(env, new Date())).toBe(1);
    const f = q("SELECT body_text, subject, send_after FROM outbox WHERE id = 2")[0];
    expect(f.subject).toBe("Re: your credit on client-one.com");
    expect(f.body_text).toContain("I've attached five of them");
    expect(f.body_text).toMatch(/report under Mote Agency's name, the way your prospect would see it: https:\/\/0x\.tightbucket\.workers\.dev\/r\/shop0-com-/);
    q("UPDATE outbox SET send_after = datetime('now','-1 minute') WHERE id = 2");
    q("UPDATE outbox SET sent_at = datetime('now','-8 days') WHERE id = 1");
    await processOutbox(env, 5);
    expect(sent).toHaveLength(2);
    expect(sent[1].mime).toContain("application/pdf");
    expect(pdfText(sent[1].mime)).toContain("shop0.com");
    expect(q("SELECT step, status FROM touches ORDER BY id")).toEqual([{ step: 1, status: "sent" }, { step: 2, status: "sent" }]);

    // They answer "yes please": the pack goes in-thread once, the touch stays positive (no more follow-ups).
    await ingest(env, { key: "gm1:i:1:9", mailbox: "gm1", threadId: null, from: "hello@mote.agency", subject: "Re: your credit on client-one.com", snippet: "yes please", bounce: false, auto: false }, ["tb@gmail.com"]);
    const reply = q("SELECT body_text, touch_id, class FROM outbox WHERE class = 'reply'");
    expect(reply).toHaveLength(1);
    expect(reply[0].body_text).toContain("Here they are: five stores in United States");
    expect(reply[0].touch_id).not.toBeNull();
    q("UPDATE outbox SET send_after = datetime('now','-1 minute') WHERE class = 'reply'");
    await processOutbox(env, 5);
    expect(sent.at(-1)!.mime).toContain("application/pdf");
    expect(q("SELECT status FROM touches ORDER BY id")).toEqual([{ status: "positive" }, { status: "positive" }]);
    await ingest(env, { key: "gm1:i:1:10", mailbox: "gm1", threadId: null, from: "hello@mote.agency", subject: "Re: your credit on client-one.com", snippet: "send me the report", bounce: false, auto: false }, ["tb@gmail.com"]);
    expect(q("SELECT COUNT(*) AS n FROM outbox WHERE class = 'reply'")[0].n).toBe(1);
    expect(id).toBeGreaterThan(0);
  });
});
