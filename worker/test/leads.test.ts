// TightBucket Leads (member app): plans, settings and terms, weekly packs from the harvested stores table, the contact
// rule (owner option B: no addresses for EU/EEA/UK stores), claims, white-label reports, openers, CSV, the Monday job,
// and opt-outs. Real SQL over the real migrations.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeD1 } from "./helpers/d1";
import { HttpError } from "../src/lib/http";
import { portalApp } from "../src/portal/routes";
import { handleEvent } from "../src/webhooks/whop";
import { runJobs } from "../src/jobs";
import { queueLeadPacks } from "../src/cron";
import { packFindings } from "../src/audit/store";
import { loadAudit } from "../src/audit/runner";
import { renderReport } from "../src/render/report";
import { addBotOptout, deleteDataFor } from "../src/lib/privacy";
import { PLAN_LIMITS } from "../src/lib/usage";
import { buildPack, claim, leadsCsv, listLeads, makeReport, opener } from "../src/leads/packs";
import { GDPR, isoWeek, leadChecks, offeredServices, showsInbox } from "../src/leads/plan";
import { PROVEN } from "../src/leakPhrase";

const SITE = "https://tightbucket.pages.dev";
const PLAN_MAP = JSON.stringify({ plan_FREE: "free", plan_PRO: "pro", plan_AG: "agency", plan_LEADS: "leads", plan_LP: "leads_pro" });
let env: any, q: (sql: string, ...b: unknown[]) => any[];
const ctx = { waitUntil: () => {} } as any;

beforeEach(async () => {
  const d = await makeD1();
  q = d.q;
  env = { DB: d.DB, SITE_URL: SITE, OWNER_NAME: "Sam", OWNER_EMAIL: "sam@example.org", APP_SECRET: "s".repeat(32), DEV_MODE: "false",
    WHOP_APP_ID: "REPLACE_WITH_WHOP_APP_ID", WHOP_PLAN_MAP: PLAN_MAP, WHOP_FREE_URL: "https://whop.com/x/free", EMAIL_DAILY_CAP: "400" };
});
afterEach(() => vi.unstubAllGlobals());

type Res = { status: number; location: string; cookies: string[]; body: string; type: string };
async function call(path: string, o: { form?: Record<string, string | string[]>; cookie?: string } = {}): Promise<Res> {
  const headers: Record<string, string> = { "cf-connecting-ip": "198.51.100.7" };
  if (o.cookie) headers.cookie = o.cookie;
  let body: string | undefined;
  if (o.form) {
    headers["content-type"] = "application/x-www-form-urlencoded"; headers.origin = SITE;
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(o.form)) for (const x of Array.isArray(v) ? v : [v]) p.append(k, x);
    body = p.toString();
  }
  const req = new Request(SITE + path, { method: o.form ? "POST" : "GET", headers, body });
  try {
    const r = await portalApp(req, env, ctx, new URL(req.url).pathname);
    return { status: r.status, location: r.headers.get("location") || "", cookies: (r.headers as any).getSetCookie?.() ?? [], body: await r.text(), type: r.headers.get("content-type") || "" };
  } catch (e) {
    return { status: e instanceof HttpError ? e.status : 500, location: "", cookies: [], body: String((e as Error).message), type: "" };
  }
}
const sessionOf = (r: Res) => (r.cookies.find((c) => c.startsWith("tb_member=") && !c.includes("Max-Age=0")) || "").split(";")[0];
const csrfOf = (html: string) => html.match(/name="csrf" value="([^"]+)"/)?.[1] || "";
const param = (loc: string, k: string) => new URL(loc, SITE).searchParams.get(k) || "";
const buy = (user: string, email: string, plan: string) =>
  handleEvent(env, { type: "membership.activated", data: { id: `mem_${user}_${plan}`, user: { id: user, email, name: "Alex Doe" }, plan: { id: plan } } });

/** Buy a plan, claim the workspace from the welcome email, return the session and the workspace base path. */
async function owner(plan: string, user = "user_a", email = "alex@acme.io") {
  await buy(user, email, plan);
  const text = q("SELECT body_text FROM outbox WHERE to_email = ? AND subject LIKE '%You''re in%' ORDER BY id DESC", email)[0].body_text;
  const t = decodeURIComponent(text.match(/\/app\/auth\/link\?t=(\S+)/)[1]);
  const cookie = sessionOf(await call("/app/auth/link", { form: { t } }));
  const home = await call("/app/", { cookie });
  const base = home.location;
  const ws = q("SELECT w.id FROM workspaces w JOIN members m ON m.id = w.owner_member_id WHERE m.email = ?", email)[0].id;
  return { cookie, base, ws, csrf: csrfOf((await call(base, { cookie })).body) };
}

type F = [string, "high" | "med" | "low"];
const METRIC: Record<string, string> = { "email.dmarc": "no DMARC record", "email.spf": "SPF missing" };
let rank = 1;
async function store(domain: string, o: { country?: string | null; niche?: string; fails?: F[]; email?: string | null; audited?: string; full?: number; about?: string } = {}) {
  const fails = o.fails ?? [["ecom.returns", "med"]];
  const findings = [...fails.map(([checkId, severity]) => ({ checkId, title: checkId, pass: false, severity, metric: METRIC[checkId] ?? `${checkId} metric`, evidence: `${checkId} evidence on ${domain}`, fix: "fix it", weight: 1 })),
    { checkId: "trust.https", title: "HTTPS", pass: true, severity: "high", metric: "ok", evidence: "", fix: "", weight: 1 }];
  const hard = fails.filter(([, s]) => s !== "low").map(([c]) => c);
  q(`INSERT INTO stores (domain, rank, audited_at, status, name, country, currency, products, niche, score, checks_version, fails, hard_fails, read_full, findings_z, contact_email, contact_url, about)
     VALUES (?, ?, datetime('now', ?), 'ok', ?, ?, 'USD', 40, ?, 61, 'v1', ?, ?, ?, ?, ?, ?, ?)`,
    domain, rank++, o.audited ?? "-2 days", `${domain.split(".")[0]} | Shop`, o.country === undefined ? "US" : o.country, o.niche ?? "beauty",
    `,${fails.map(([c]) => c).join(",")},`, hard.length ? `,${hard.join(",")},` : "", o.full ?? 1, await packFindings(findings as any),
    o.email === undefined ? `hello@${domain}` : o.email, `https://${domain}/pages/contact`, o.about ?? `${domain} skincare`);
}
const prefs = (o: { csrf: string }, extra: Record<string, string | string[]> = {}) =>
  ({ csrf: o.csrf, country: "US", service: ["email", "seo", "cro"], terms: "1", sender: "Jo, Northwind Studio", ...extra });

describe("plans", () => {
  it("Leads and Leads Pro are paid, white-label plans with workspaces; welcome mail lists the leads", async () => {
    expect(PLAN_LIMITS.leads.whiteLabel && PLAN_LIMITS.leads_pro.whiteLabel).toBe(true);
    await buy("user_l", "lee@north.io", "plan_LEADS");
    const m = q("SELECT plan, status FROM members WHERE email = 'lee@north.io'")[0];
    expect(m).toMatchObject({ plan: "leads", status: "active" });
    expect(q("SELECT COUNT(*) AS n FROM workspaces")[0].n).toBe(1);
    const mail = q("SELECT subject, body_text FROM outbox WHERE subject LIKE '%You''re in%'")[0];
    expect(mail.subject).toContain("Leads");
    expect(mail.body_text).toContain("100 evidence leads a month");
    expect(mail.body_text).toContain("room for 3 people");
    expect(mail.body_text).not.toContain("exclusive claims");
    await buy("user_p", "pat@west.io", "plan_LP");
    const pro = q("SELECT body_text FROM outbox WHERE to_email = 'pat@west.io' AND subject LIKE '%You''re in%'")[0].body_text;
    expect(pro).toContain("300 evidence leads a month");
    expect(pro).toContain("exclusive claims on up to 25 stores");
    expect(pro).toContain("room for 10 people");
  });

  it("Pro (stores) has no Leads: no nav, and the page says so", async () => {
    const o = await owner("plan_PRO");
    expect((await call(o.base, { cookie: o.cookie })).body).not.toContain(`${o.base}leads`);
    const r = await call(`${o.base}leads`, { cookie: o.cookie });
    expect(r.status).toBe(402);
    expect(r.body).toContain("isn't on this plan");
  });

  it("only proven checks can carry a lead; groups without one aren't offered", () => {
    for (const c of leadChecks(["email", "seo", "cro"])) expect(PROVEN.has(c)).toBe(true);
    expect(leadChecks(["cro"])).not.toContain("ecom.shipping_clarity"); // 27/30: below the 95% bar
    expect(offeredServices(new Set(["email.dmarc"])).map((s) => s.id)).toEqual(["email"]);
  });

  it("ISO weeks", () => {
    expect(isoWeek(new Date("2026-11-06T12:00:00Z"))).toBe("2026-W45");
    expect(isoWeek(new Date("2027-01-01T12:00:00Z"))).toBe("2026-W53");
    expect(isoWeek(new Date("2026-01-01T12:00:00Z"))).toBe("2026-W01");
  });
});

describe("settings and the first pack", () => {
  it("needs the honest-use terms; one country on Leads; then delivers matching, fresh, proven leads at once", async () => {
    const o = await owner("plan_LEADS");
    const page = await call(`${o.base}leads`, { cookie: o.cookie });
    expect(page.status).toBe(200);
    expect(page.body).toContain("Honest-use terms");
    // no terms → refused
    let r = await call(`${o.base}api/leads/prefs`, { cookie: o.cookie, form: prefs(o, { terms: "" }) });
    expect(param(r.location, "err")).toMatch(/honest-use terms/);
    // two countries on Leads → refused
    r = await call(`${o.base}api/leads/prefs`, { cookie: o.cookie, form: prefs(o, { country: ["US", "CA"] }) });
    expect(param(r.location, "err")).toMatch(/one country/);

    await store("good-one.com", { fails: [["email.dmarc", "high"], ["ecom.returns", "med"]] });
    await store("good-two.com", { fails: [["seo.title_meta", "med"]] });
    await store("pnone-only.com", { fails: [["email.dmarc", "low"]] }); // DMARC that only monitors: not a lead
    await store("unproven-only.com", { fails: [["ecom.shipping_clarity", "med"]] }); // not proven
    await store("stale.com", { audited: "-90 days" });
    await store("partial.com", { full: 0 });
    await store("canada.com", { country: "CA" });
    await store("blocked.shop.com", {});
    q("INSERT INTO bot_optouts (domain, source) VALUES ('shop.com', 'form')"); // parent-domain opt-out
    r = await call(`${o.base}api/leads/prefs`, { cookie: o.cookie, form: prefs(o) });
    expect(param(r.location, "ok")).toMatch(/first 2 leads/);
    const got = q("SELECT domain, lead_json, also FROM lead_deliveries ORDER BY domain");
    expect(got.map((x) => x.domain)).toEqual(["good-one.com", "good-two.com"]);
    expect(JSON.parse(got[0].lead_json)).toMatchObject({ checkId: "email.dmarc", severity: "high" });
    expect(got[0].also).toBe("ecom.returns");

    const view = await call(`${o.base}leads`, { cookie: o.cookie });
    expect(view.body).toContain("good-one.com");
    expect(view.body).toContain("email.dmarc evidence on good-one.com");
    expect(view.body).toContain("no DMARC record"); // phrase, not the raw title
    expect(view.body).toContain("2 / 25");
    expect(view.body).not.toContain("Claim for"); // claims are Leads Pro
    // later saves don't re-run the pack this week
    r = await call(`${o.base}api/leads/prefs`, { cookie: o.cookie, form: prefs(o) });
    expect(param(r.location, "ok")).toMatch(/Monday/);
  });

  it("household names come after the long tail of stores with traffic", async () => {
    const o = await owner("plan_LEADS");
    q("INSERT INTO lead_prefs (workspace_id, countries, services, terms_at) VALUES (?, 'US', 'cro', datetime('now'))", o.ws);
    await store("big-brand.com"); await store("mid-store.com"); await store("no-rank.com");
    q("UPDATE stores SET rank = CASE domain WHEN 'big-brand.com' THEN 900 WHEN 'mid-store.com' THEN 150000 ELSE NULL END");
    for (let i = 0; i < 3; i++) await buildPack(env, o.ws, new Date(), 1);
    expect(q("SELECT domain FROM lead_deliveries ORDER BY id").map((x) => x.domain)).toEqual(["mid-store.com", "big-brand.com", "no-rank.com"]);
  });

  it("niche, keyword and the kind of work narrow the pack", async () => {
    const o = await owner("plan_LEADS");
    await store("vegan-glow.com", { niche: "beauty", about: "Vegan skincare", fails: [["ecom.reviews", "med"]] });
    await store("plain-glow.com", { niche: "beauty", about: "Skincare", fails: [["ecom.reviews", "med"]] });
    await store("dog-bowl.com", { niche: "pets", about: "Vegan dog treats", fails: [["ecom.reviews", "med"]] });
    await store("mail-only.com", { niche: "beauty", about: "Vegan soap", fails: [["email.spf", "high"]] });
    await call(`${o.base}api/leads/prefs`, { cookie: o.cookie, form: prefs(o, { niche: "beauty", keyword: "vegan", service: "cro" }) });
    expect(q("SELECT domain FROM lead_deliveries").map((x) => x.domain)).toEqual(["vegan-glow.com"]);
  });

  it("weekly and monthly caps; never the same store twice; at most 3 workspaces per store in 30 days", async () => {
    for (let i = 0; i < 30; i++) await store(`s${i}.com`);
    const a = await owner("plan_LEADS");
    await call(`${a.base}api/leads/prefs`, { cookie: a.cookie, form: prefs(a) });
    expect(q("SELECT COUNT(*) AS n FROM lead_deliveries WHERE workspace_id = ?", a.ws)[0].n).toBe(25);
    expect((await buildPack(env, a.ws)).added).toBe(0); // week is full
    // next week: only stores it hasn't had
    const next = new Date(Date.now() + 7 * 86400_000);
    expect((await buildPack(env, a.ws, next)).added).toBe(5);
    expect(q("SELECT COUNT(DISTINCT domain) AS n FROM lead_deliveries WHERE workspace_id = ?", a.ws)[0].n).toBe(30);

    for (const [u, e] of [["u2", "b@b2.io"], ["u3", "c@c3.io"], ["u4", "d@d4.io"]]) {
      const o = await owner("plan_LEADS", u, e);
      await call(`${o.base}api/leads/prefs`, { cookie: o.cookie, form: prefs(o) });
    }
    const per = q("SELECT domain, COUNT(*) AS n FROM lead_deliveries GROUP BY domain");
    expect(Math.max(...per.map((x) => x.n))).toBe(3);
  });
});

describe("contacts (option B)", () => {
  it("shows the published inbox outside the EU/EEA/UK; a contact-page link inside, or when unsure; honours opt-outs", async () => {
    expect(GDPR.has("GB") && GDPR.has("DE") && GDPR.has("NO") && !GDPR.has("US")).toBe(true);
    expect(showsInbox(null)).toBe(false);
    const o = await owner("plan_LP");
    await call(`${o.base}api/leads/prefs`, { cookie: o.cookie, form: prefs(o, { country: ["US", "GB", "DE", "AU"] }) });
    await store("us-shop.com", { country: "US" });
    await store("uk-shop.com", { country: "GB" });
    await store("de-shop.com", { country: "DE" });
    await store("au-shop.com", { country: "AU" });
    q("INSERT INTO optouts (email, source) VALUES ('hello@au-shop.com', 'reply')");
    await buildPack(env, o.ws, new Date(Date.now() + 7 * 86400_000));
    const page = (await call(`${o.base}leads`, { cookie: o.cookie })).body;
    expect(page).toContain("mailto:hello@us-shop.com");
    for (const d of ["uk-shop.com", "de-shop.com", "au-shop.com"]) expect(page).not.toContain(`hello@${d}`);
    expect(page).toContain("https://uk-shop.com/pages/contact");
    expect(page).toContain("EU and UK stores: we don't list addresses.");
    const csv = leadsCsv(env, await listLeads(env, o.ws), "Jo");
    expect(csv).toContain("hello@us-shop.com");
    expect(csv).not.toMatch(/hello@(uk|de|au)-shop\.com/);
  });
});

describe("claims, reports, openers, CSV", () => {
  it("Leads Pro claims: exclusive for 30 days, capped, not extendable, other workspaces skip the store", async () => {
    await store("claim-me.com");
    const a = await owner("plan_LP");
    const b = await owner("plan_LP", "u_b", "b@bee.io");
    await call(`${a.base}api/leads/prefs`, { cookie: a.cookie, form: prefs(a) });
    let r = await call(`${a.base}api/leads/claim`, { cookie: a.cookie, form: { csrf: a.csrf, domain: "claim-me.com" } });
    expect(param(r.location, "ok")).toMatch(/yours for 30 days/);
    expect(r.location).toMatch(/#lead-\d+$/);
    r = await call(`${a.base}api/leads/claim`, { cookie: a.cookie, form: { csrf: a.csrf, domain: "claim-me.com" } });
    expect(param(r.location, "err")).toMatch(/already yours/);
    await call(`${b.base}api/leads/prefs`, { cookie: b.cookie, form: prefs(b) });
    expect(q("SELECT COUNT(*) AS n FROM lead_deliveries WHERE workspace_id = ?", b.ws)[0].n).toBe(0);
    // a Leads (not Pro) workspace can't claim
    const c = await owner("plan_LEADS", "u_c", "c@sea.io");
    q("INSERT INTO lead_deliveries (workspace_id, domain, week, lead_json) VALUES (?, 'claim-me.com', '2026-W45', '{}')", c.ws);
    r = await call(`${c.base}api/leads/claim`, { cookie: c.cookie, form: { csrf: c.csrf, domain: "claim-me.com" } });
    expect(param(r.location, "err")).toMatch(/Leads Pro/);
    // the cap
    for (let i = 0; i < 25; i++) q("INSERT INTO lead_claims (domain, workspace_id, until) VALUES (?, ?, datetime('now','+5 days'))", `x${i}.com`, b.ws);
    q("INSERT INTO lead_deliveries (workspace_id, domain, week, lead_json) VALUES (?, 'free-one.com', '2026-W45', '{}')", b.ws);
    const owner_b = q("SELECT * FROM members WHERE email = 'b@bee.io'")[0];
    await expect(claim(env, b.ws, owner_b, "free-one.com")).rejects.toThrow(/25 active claims/);
    // release frees it for others
    r = await call(`${a.base}api/leads/release`, { cookie: a.cookie, form: { csrf: a.csrf, domain: "claim-me.com" } });
    expect(q("SELECT COUNT(*) AS n FROM lead_claims WHERE domain = 'claim-me.com'")[0].n).toBe(0);
  });

  it("white-label report: saved from the evidence, dated the day it was checked, under the agency's brand", async () => {
    await store("report-me.com", { audited: "-10 days" });
    const o = await owner("plan_LEADS");
    q("UPDATE members SET branding_json = ? WHERE email = 'alex@acme.io'", JSON.stringify({ name: "Northwind Studio", logoUrl: "", color: "#123456", website: "" }));
    await call(`${o.base}api/leads/prefs`, { cookie: o.cookie, form: prefs(o) });
    const r = await call(`${o.base}api/leads/report`, { cookie: o.cookie, form: { csrf: o.csrf, domain: "report-me.com" } });
    expect(param(r.location, "ok")).toMatch(/Report ready/);
    const slug = q("SELECT report_slug FROM lead_deliveries")[0].report_slug;
    const row = q("SELECT a.source, a.member_id, a.created_at, s.audited_at FROM audits a JOIN stores s ON s.domain = a.domain WHERE a.slug = ?", slug)[0];
    expect(row.source).toBe("leads");
    expect(row.created_at).toBe(row.audited_at); // never "checked today"
    expect(q("SELECT COUNT(*) AS n FROM companies")[0].n).toBe(0); // not fed into TightBucket's own outreach
    const a = (await loadAudit(env, slug))!;
    const html = renderReport(env, a, { branding: { name: "Northwind Studio" } as any });
    expect(html).toContain("Northwind Studio");
    expect(html).toContain("ecom.returns evidence on report-me.com");
    // making it again returns the same report
    await call(`${o.base}api/leads/report`, { cookie: o.cookie, form: { csrf: o.csrf, domain: "report-me.com" } });
    expect(q("SELECT COUNT(*) AS n FROM audits")[0].n).toBe(1);
    const page = (await call(`${o.base}leads`, { cookie: o.cookie })).body;
    expect(page).toContain(`/r/${slug}?print=1`);
  });

  it("opener: text only, one proven problem, the agency's name; CSV neutralises formulas", async () => {
    const lead = { domain: "luna.com", name: "Luna Skincare | Clean serums", lead: { checkId: "email.dmarc", title: "DMARC", severity: "high", metric: "no DMARC record", evidence: "", fix: "" } } as any;
    const o = opener(lead, "Jo, Northwind Studio");
    expect(o.subject).toBe("DMARC on luna.com");
    expect(o.body).toContain("Hi Luna Skincare team");
    expect(o.body).toContain("no DMARC record on the domain");
    expect(o.body).toContain("customers your emails never reach");
    expect(o.body).toMatch(/Jo, Northwind Studio$/);
    expect(o.body).not.toMatch(/https?:|www\./);
    const csv = leadsCsv(env, [{ ...lead, id: 1, week: "2026-W45", status: "new", report_slug: null, created_at: "", also: [], name: "=HYPERLINK(1)", country: "US", currency: "USD",
      products: 1, niche: "beauty", score: 50, audited_at: "2026-11-01 00:00:00", about: null, contact_email: "hi@luna.com", contact_url: null, claimed_until: null, claimed_by_other: false }], "Jo");
    expect(csv.split("\n")[0]).toContain("opener_body");
    expect(csv).toContain(`"'=HYPERLINK(1)"`);
  });

  it("statuses and the CSV route; teammates can work leads but not change settings", async () => {
    await store("work-me.com");
    const o = await owner("plan_LEADS");
    await call(`${o.base}api/leads/prefs`, { cookie: o.cookie, form: prefs(o) });
    let r = await call(`${o.base}api/leads/status`, { cookie: o.cookie, form: { csrf: o.csrf, domain: "work-me.com", status: "contacted" } });
    expect(q("SELECT status FROM lead_deliveries")[0].status).toBe("contacted");
    r = await call(`${o.base}api/leads/status`, { cookie: o.cookie, form: { csrf: o.csrf, domain: "work-me.com", status: "spam" } });
    expect(param(r.location, "err")).toMatch(/Unknown status/);
    r = await call(`${o.base}api/leads/status`, { cookie: o.cookie, form: { csrf: o.csrf, domain: "not-mine.com", status: "won" } });
    expect(param(r.location, "err")).toMatch(/isn't in your leads/);
    const csv = await call(`${o.base}leads.csv`, { cookie: o.cookie });
    expect(csv.type).toContain("text/csv");
    expect(csv.body).toContain("work-me.com");
    // teammate
    await call(`${o.base}api/team/invite`, { cookie: o.cookie, form: { csrf: o.csrf, email: "tam@acme.io" } });
    const inv = q("SELECT body_text FROM outbox WHERE to_email = 'tam@acme.io'")[0].body_text;
    const t = decodeURIComponent(inv.match(/\/app\/invite\?t=(\S+)/)[1]);
    const tc = sessionOf(await call("/app/invite", { form: { t, name: "Tam", password: "correct horse battery", confirm: "correct horse battery" } }));
    const tcsrf = csrfOf((await call(o.base, { cookie: tc })).body);
    expect(tcsrf).toBeTruthy();
    r = await call(`${o.base}api/leads/prefs`, { cookie: tc, form: prefs({ csrf: tcsrf }) });
    expect(param(r.location, "err")).toMatch(/owner/);
    r = await call(`${o.base}api/leads/status`, { cookie: tc, form: { csrf: tcsrf, domain: "work-me.com", status: "won" } });
    expect(q("SELECT status FROM lead_deliveries")[0].status).toBe("won");
  });
});

describe("the Monday job and privacy", () => {
  it("queues one job per set-up Leads workspace, fills the pack over several runs, then emails once", async () => {
    for (let i = 0; i < 60; i++) await store(`m${i}.com`);
    const o = await owner("plan_LP");
    q("INSERT INTO lead_prefs (workspace_id, countries, services, terms_at) VALUES (?, 'US', 'cro', datetime('now'))", o.ws);
    const pro = await owner("plan_PRO", "u_x", "x@pro.io"); // not a Leads plan: no job
    q("INSERT INTO lead_prefs (workspace_id, countries, services, terms_at) VALUES (?, 'US', 'cro', datetime('now'))", pro.ws);
    expect(await queueLeadPacks(env)).toBe(1);
    for (let i = 0; i < 4; i++) await runJobs(env, 2);
    expect(q("SELECT COUNT(*) AS n FROM lead_deliveries WHERE workspace_id = ?", o.ws)[0].n).toBe(60);
    expect(q("SELECT COUNT(*) AS n FROM jobs")[0].n).toBe(0);
    const mails = q("SELECT subject, body_text FROM outbox WHERE subject LIKE '%new leads%'");
    expect(mails).toHaveLength(1);
    expect(mails[0].subject).toBe("60 new leads in Acme");
    expect(mails[0].body_text).toContain(`${o.base}leads`);
  });

  it("a store's opt-out removes it from every pack, claim and lead report; deletion clears the opener name", async () => {
    await store("gone.com");
    const o = await owner("plan_LP");
    await call(`${o.base}api/leads/prefs`, { cookie: o.cookie, form: prefs(o) });
    await claim(env, o.ws, q("SELECT * FROM members WHERE email = 'alex@acme.io'")[0], "gone.com");
    await makeReport(env, o.ws, q("SELECT * FROM members WHERE email = 'alex@acme.io'")[0], "gone.com");
    await addBotOptout(env, "gone.com", "form");
    expect(q("SELECT COUNT(*) AS n FROM lead_deliveries")[0].n + q("SELECT COUNT(*) AS n FROM lead_claims")[0].n + q("SELECT COUNT(*) AS n FROM audits")[0].n).toBe(0);
    q("UPDATE members SET status = 'canceled' WHERE email = 'alex@acme.io'");
    await deleteDataFor(env, "alex@acme.io");
    expect(q("SELECT sender FROM lead_prefs")[0].sender).toBeNull();
  });
});
