// Build step 5: "Get this fixed". A store owner asks for help on their report, confirms by email, and the request goes
// to ONE paying Leads Pro subscriber covering their country. Real SQL over the real migrations, through the worker.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeD1 } from "./helpers/d1";
import worker from "../src/index";
import { persistAudit } from "../src/audit/runner";
import { packFindings } from "../src/audit/store";
import { buildPack } from "../src/leads/packs";
import { coveredCountries, routeRequest, warmFor, warmSweep, WARM_MONTHLY_CAP } from "../src/leads/warm";
import { leadsPage } from "../src/leads/page";
import { deleteDataFor } from "../src/lib/privacy";
import { _resetQuotaState } from "../src/lib/quota";
import { LEADS_QUOTA } from "../src/leads/plan";

const SITE = "https://0x.tightbucket.workers.dev";
let env: any, q: (sql: string, ...b: unknown[]) => any[];
const ctx = { waitUntil: () => {} } as any;
beforeEach(async () => {
  const d = await makeD1(); q = d.q; _resetQuotaState();
  env = { DB: d.DB, SITE_URL: SITE, OWNER_NAME: "Sam", OWNER_EMAIL: "sam@x.com", APP_SECRET: "x".repeat(32), DEV_MODE: "false", EMAIL_DAILY_CAP: "400" };
});
afterEach(() => vi.restoreAllMocks());

let n = 0;
/** A Leads workspace: plan, comped flag, countries, terms accepted. */
function agency(o: { plan?: string; comped?: number; countries?: string; email?: string; brand?: string; terms?: boolean } = {}) {
  n++;
  const email = o.email ?? `owner${n}@agency${n}.io`;
  const m = q("INSERT INTO members (whop_user_id, email, name, plan, status, comped, branding_json) VALUES (?, ?, ?, ?, 'active', ?, ?) RETURNING id",
    o.comped ? null : `user_${n}`, email, `Owner ${n}`, o.plan ?? "leads_pro", o.comped ?? 0, o.brand ? JSON.stringify({ name: o.brand, website: `https://agency${n}.io` }) : null)[0].id;
  const ws = q("INSERT INTO workspaces (slug, name, owner_member_id) VALUES (?, ?, ?) RETURNING id", `ws${n}`, `WS ${n}`, m)[0].id;
  q("INSERT INTO lead_prefs (workspace_id, countries, sender, terms_at) VALUES (?, ?, ?, ?)", ws, o.countries ?? "US", `Jo, Agency ${n}`, o.terms === false ? null : "2026-11-01 00:00:00");
  return { ws, email };
}
async function report(domain = "glowshop.com", module = "ecom") {
  await persistAudit(env, { module, url: `https://${domain}/`, domain, score: 55, checksVersion: "t", facts: {},
    findings: [{ checkId: "ecom.returns", title: "Returns", pass: false, severity: "med", weight: 5, metric: "no returns window", evidence: `https://${domain}/products/a`, fix: "State it" }] } as any,
    { url: domain, module: module as any, source: "instant", summary: "s" });
  return q("SELECT slug FROM audits WHERE domain = ? ORDER BY id DESC", domain)[0].slug as string;
}
async function store(domain: string, country = "US") {
  const f = [{ checkId: "ecom.returns", title: "r", pass: false, severity: "med", metric: "m", evidence: "e", fix: "f", weight: 1 }];
  q(`INSERT INTO stores (domain, rank, audited_at, status, name, country, niche, score, checks_version, fails, hard_fails, read_full, findings_z)
     VALUES (?, 50000, datetime('now','-1 day'), 'ok', ?, ?, 'beauty', 60, 'v1', ',ecom.returns,', ',ecom.returns,', 1, ?)`, domain, domain, country, await packFindings(f as any));
}
const get = (path: string) => worker.fetch(new Request(SITE + path), env, ctx);
const post = (path: string, form: Record<string, string>, origin = SITE) =>
  worker.fetch(new Request(SITE + path, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin, "cf-connecting-ip": "198.51.100.9" }, body: new URLSearchParams(form).toString() }), env, ctx);
const ask = (slug: string, extra: Record<string, string> = {}) => post("/api/fix", { slug, email: "Owner@GlowShop.com", name: "Ana", country: "US", note: "Can you do this week?", consent: "1", ...extra });
const confirmToken = () => decodeURIComponent(q("SELECT body_text FROM outbox WHERE subject LIKE 'Confirm:%' ORDER BY id DESC")[0].body_text.match(/fix\/confirm\?t=(\S+)/)[1]);

describe("who can receive requests", () => {
  it("only paying claims-tier subscribers who accepted the terms; comped, Leads (basic) and unset ones never", async () => {
    expect(LEADS_QUOTA.leads_pro.claims).toBeGreaterThan(0);
    agency({ comped: 1, countries: "US,GB" });
    agency({ plan: "leads", countries: "CA" });
    agency({ countries: "AU", terms: false });
    expect(await coveredCountries(env, true)).toEqual([]);
    agency({ plan: "agency", countries: "GB,US" }); // legacy Agency has the Leads Pro quota
    expect(await coveredCountries(env, true)).toEqual(["GB", "US"]);
  });
});

describe("report page card", () => {
  it("hidden when nobody covers the country (no Sprint button either); shown with the store's country when covered", async () => {
    const slug = await report();
    let page = await (await get(`/r/${slug}`)).text();
    expect(page).not.toContain('id="fix"');
    expect(page).not.toContain("Have us fix the top"); // the Fix Sprint was retired on 2026-11-06
    expect(page).not.toContain("/go/sprint");
    agency({ countries: "US" });
    await coveredCountries(env, true);
    page = await (await get(`/r/${slug}`)).text();
    expect(page).toContain("Get this fixed");
    expect(page).toContain('action="/api/fix"');
    expect(page).toContain('<option value="US">'); // store country unknown: pick from covered countries
    expect(page).not.toContain("Have us fix");
    await store("glowshop.com", "GB");
    page = await (await get(`/r/${slug}`)).text();
    expect(page).not.toContain('action="/api/fix"'); // a GB store and no GB agency: no promise we can't keep
    q("UPDATE stores SET country = 'US'");
    page = await (await get(`/r/${slug}`)).text();
    expect(page).toContain('<input type="hidden" name="country" value="US">');
    const saas = await report("app.io", "saas");
    expect(await (await get(`/r/${saas}`)).text()).not.toContain('action="/api/fix"');
  });
});

describe("request, confirm, route", () => {
  it("nothing is shared before the owner confirms; a GET (mail scanner) doesn't confirm; the POST routes to one agency", async () => {
    const a = agency({ countries: "US", brand: "Northwind Studio" });
    await coveredCountries(env, true);
    const slug = await report();
    const r = await ask(slug);
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe(`/r/${slug}?fix=sent#fix`);
    expect(q("SELECT status, email, name, country FROM warm_requests")[0]).toEqual({ status: "unconfirmed", email: "owner@glowshop.com", name: "Ana", country: "US" });
    expect(q("SELECT COUNT(*) AS n FROM outbox WHERE to_email = ?", a.email)[0].n).toBe(0);
    expect(q("SELECT token_hash FROM warm_requests")[0].token_hash).not.toBe(confirmToken()); // only the hash is stored
    await ask(slug); // asking twice doesn't make two requests
    expect(q("SELECT COUNT(*) AS n FROM warm_requests")[0].n).toBe(1);

    const t = confirmToken();
    const view = await (await get(`/fix/confirm?t=${encodeURIComponent(t)}`)).text();
    expect(view).toContain("Yes, pass it on");
    expect(q("SELECT status FROM warm_requests")[0].status).toBe("unconfirmed");
    const done = await (await post("/fix/confirm", { t })).text();
    expect(done).toContain("We've passed it on");
    expect(q("SELECT status, workspace_id FROM warm_requests")[0]).toEqual({ status: "routed", workspace_id: a.ws });
    const toAgency = q("SELECT subject, body_text FROM outbox WHERE to_email = ?", a.email)[0];
    expect(toAgency.subject).toBe("A store owner asked for help: glowshop.com");
    expect(toAgency.body_text).toContain("Email: owner@glowshop.com");
    expect(toAgency.body_text).toContain('Their note: "Can you do this week?"');
    const toOwner = q("SELECT subject, body_text FROM outbox WHERE to_email = 'owner@glowshop.com' AND subject LIKE 'We''ve passed%'")[0];
    expect(toOwner.subject).toBe("We've passed your glowshop.com request to Northwind Studio");
    expect(toOwner.body_text).toContain("(https://agency");
    expect(toOwner.body_text).toContain("takes nothing from you");
    // The same link again changes nothing.
    await post("/fix/confirm", { t });
    expect(q("SELECT COUNT(*) AS n FROM outbox WHERE to_email = ?", a.email)[0].n).toBe(1);
    // It shows on the agency's Leads page.
    const items = await warmFor(env, a.ws);
    expect(items).toHaveLength(1);
    const html = leadsPage(env, { base: "/app/w/ws/", hidden: "", isOwner: true, quota: LEADS_QUOTA.leads_pro, planName: "Leads Pro", used: { week: 0, month: 0, claims: 0 },
      prefs: { workspace_id: a.ws, countries: "US", niches: "", services: "cro", keyword: null, sender: null, terms_at: "x" }, weeks: [], week: "2026-W45", leads: [], sender: "Jo", whiteLabelName: null, warm: items });
    expect(html).toContain("Warm requests");
    expect(html).toContain("mailto:owner@glowshop.com");
  });

  it("refuses bad input: no consent, uncovered country, cross-site posts, honeypot, opted-out address, white-label reports", async () => {
    agency({ countries: "US" });
    await coveredCountries(env, true);
    const slug = await report();
    expect((await ask(slug, { consent: "" })).status).toBe(400);
    expect((await ask(slug, { country: "GB" })).status).toBe(409);
    expect((await post("/api/fix", { slug, email: "a@b.com", country: "US", consent: "1" }, "https://evil.example")).status).toBe(403);
    expect((await ask(slug, { website: "http://spam" })).status).toBe(400);
    q("INSERT INTO optouts (email, source) VALUES ('owner@glowshop.com', 'reply')");
    expect((await ask(slug)).status).toBe(409);
    q("UPDATE audits SET source = 'leads'");
    expect((await ask(slug, { email: "x@y.com" })).status).toBe(404);
    expect(q("SELECT COUNT(*) AS n FROM warm_requests")[0].n).toBe(0);
  });

  it("a claim holder gets the store's request first; otherwise the fewest recent requests; the monthly cap is respected", async () => {
    const a1 = agency({ countries: "US" });
    const a2 = agency({ countries: "US" });
    const mk = (domain: string) => q("INSERT INTO warm_requests (token_hash, domain, email, country, status, confirmed_at) VALUES (?, ?, ?, 'US', 'waiting', datetime('now')) RETURNING id", `h-${domain}`, domain, `o@${domain}`)[0].id;
    q("INSERT INTO lead_claims (domain, workspace_id, until) VALUES ('claimed.com', ?, datetime('now','+10 days'))", a2.ws);
    expect(await routeRequest(env, mk("claimed.com"))).toBe(true);
    expect(q("SELECT workspace_id FROM warm_requests WHERE domain = 'claimed.com'")[0].workspace_id).toBe(a2.ws);
    expect(await routeRequest(env, mk("next.com"))).toBe(true);
    expect(q("SELECT workspace_id FROM warm_requests WHERE domain = 'next.com'")[0].workspace_id).toBe(a1.ws); // a2 already had one
    for (let i = 0; i < WARM_MONTHLY_CAP * 2; i++) q("INSERT INTO warm_requests (token_hash, domain, email, country, status, workspace_id, routed_at) VALUES (?, ?, 'x@y.z', 'US', 'routed', ?, datetime('now'))", `f${i}`, `f${i}.com`, i % 2 ? a1.ws : a2.ws);
    expect(await routeRequest(env, mk("full.com"))).toBe(false); // both at the cap: it waits
    expect(await coveredCountries(env, true)).toEqual([]);
  });

  it("other subscribers aren't sent a store while its owner talks to the agency it went to", async () => {
    const a1 = agency({ countries: "US" });
    const a2 = agency({ countries: "US" });
    await store("held.com"); await store("free.com");
    q("INSERT INTO warm_requests (token_hash, domain, email, country, status, workspace_id, routed_at) VALUES ('h', 'held.com', 'o@held.com', 'US', 'routed', ?, datetime('now'))", a1.ws);
    await buildPack(env, a2.ws);
    expect(q("SELECT domain FROM lead_deliveries WHERE workspace_id = ?", a2.ws).map((r) => r.domain)).toEqual(["free.com"]);
    await buildPack(env, a1.ws);
    expect(q("SELECT domain FROM lead_deliveries WHERE workspace_id = ? ORDER BY domain", a1.ws).map((r) => r.domain)).toEqual(["free.com", "held.com"]);
  });

  it("daily sweep: routes when an agency appears, closes after 14 days and says so, deletes stale unconfirmed; deletion requests erase", async () => {
    const id = q("INSERT INTO warm_requests (token_hash, domain, email, name, country, status, confirmed_at) VALUES ('a', 'late.com', 'o@late.com', 'Lu', 'US', 'waiting', datetime('now','-2 days')) RETURNING id")[0].id;
    q("INSERT INTO warm_requests (token_hash, domain, email, country, status, confirmed_at) VALUES ('b', 'old.com', 'o@old.com', 'CA', 'waiting', datetime('now','-15 days'))");
    q("INSERT INTO warm_requests (token_hash, domain, email, country, status, created_at) VALUES ('c', 'x.com', 'o@x.com', 'US', 'unconfirmed', datetime('now','-8 days'))");
    expect(await warmSweep(env)).toEqual({ routed: 0, expired: 1, deleted: 1 });
    expect(q("SELECT status, email FROM warm_requests WHERE domain = 'old.com'")[0]).toEqual({ status: "expired", email: "" });
    expect(q("SELECT body_text FROM outbox WHERE to_email = 'o@old.com'")[0].body_text).toContain("no agency in Canada could take your old.com request within 14 days");
    agency({ countries: "US" });
    expect(await warmSweep(env)).toMatchObject({ routed: 1 });
    expect(q("SELECT status FROM warm_requests WHERE id = ?", id)[0].status).toBe("routed");
    await deleteDataFor(env, "o@late.com");
    expect(q("SELECT COUNT(*) AS n FROM warm_requests WHERE domain = 'late.com'")[0].n).toBe(0);
  });
});
