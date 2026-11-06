// Leads Pro audit widget: the agency's settings in the app, the snippet, the public iframe (/embed/KEY) with a
// per-widget frame-ancestors list, the email gate and consent, caps, the lead row and owner email, white label, and
// the rule that a widget audit never feeds TightBucket's own prospecting. Real SQL over the real migrations.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeD1 } from "./helpers/d1";
import worker from "../src/index";
import { HttpError } from "../src/lib/http";
import { portalApp } from "../src/portal/routes";
import { handleEvent } from "../src/webhooks/whop";
import { persistAudit } from "../src/audit/runner";
import { deleteDataFor, retentionSweep } from "../src/lib/privacy";
import { cspFor } from "../src/lib/security";
import { _resetQuotaState } from "../src/lib/quota";
import { WIDGET_IP_DAILY, WIDGET_MONTHLY, ancestors, parseDomains, widgetAllowed } from "../src/leads/widget";

const SITE = "https://0x.tightbucket.workers.dev";
const PLAN_MAP = JSON.stringify({ plan_FREE: "free", plan_LEADS: "leads", plan_LP: "leads_pro" });
let env: any, q: (sql: string, ...b: unknown[]) => any[];
const ctx = { waitUntil: () => {} } as any;
beforeEach(async () => {
  const d = await makeD1(); q = d.q; _resetQuotaState();
  env = { DB: d.DB, SITE_URL: SITE, OWNER_NAME: "Sam", OWNER_EMAIL: "sam@example.org", APP_SECRET: "s".repeat(32), DEV_MODE: "false",
    WHOP_APP_ID: "REPLACE_WITH_WHOP_APP_ID", WHOP_PLAN_MAP: PLAN_MAP, WHOP_FREE_URL: "https://whop.com/x/free", EMAIL_DAILY_CAP: "400" };
});
afterEach(() => vi.restoreAllMocks());

type Res = { status: number; location: string; cookies: string[]; body: string };
async function call(path: string, o: { form?: Record<string, string>; cookie?: string } = {}): Promise<Res> {
  const headers: Record<string, string> = { "cf-connecting-ip": "198.51.100.7" };
  if (o.cookie) headers.cookie = o.cookie;
  let body: string | undefined;
  if (o.form) { headers["content-type"] = "application/x-www-form-urlencoded"; headers.origin = SITE; body = new URLSearchParams(o.form).toString(); }
  const req = new Request(SITE + path, { method: o.form ? "POST" : "GET", headers, body });
  try {
    const r = await portalApp(req, env, ctx, new URL(req.url).pathname);
    return { status: r.status, location: r.headers.get("location") || "", cookies: (r.headers as any).getSetCookie?.() ?? [], body: await r.text() };
  } catch (e) {
    return { status: e instanceof HttpError ? e.status : 500, location: "", cookies: [], body: String((e as Error).message) };
  }
}
const sessionOf = (r: Res) => (r.cookies.find((c) => c.startsWith("tb_member=") && !c.includes("Max-Age=0")) || "").split(";")[0];
const csrfOf = (h: string) => h.match(/name="csrf" value="([^"]+)"/)?.[1] || "";
async function owner(plan: string, user = "user_a", email = "alex@acme.io") {
  await handleEvent(env, { type: "membership.activated", data: { id: `mem_${user}`, user: { id: user, email, name: "Alex Doe" }, plan: { id: plan } } });
  const text = q("SELECT body_text FROM outbox WHERE to_email = ? AND subject LIKE '%You''re in%' ORDER BY id DESC", email)[0].body_text;
  const t = decodeURIComponent(text.match(/\/app\/auth\/link\?t=(\S+)/)[1]);
  const cookie = sessionOf(await call("/app/auth/link", { form: { t } }));
  const base = (await call("/app/", { cookie })).location;
  const row = q("SELECT w.id, m.id AS mid FROM workspaces w JOIN members m ON m.id = w.owner_member_id WHERE m.email = ?", email)[0];
  return { cookie, base, ws: row.id as number, mid: row.mid as number, email, csrf: csrfOf((await call(base, { cookie })).body) };
}
async function setup(o: { gate?: string; brand?: string } = {}) {
  const a = await owner("plan_LP");
  if (o.brand) q("UPDATE members SET branding_json = ? WHERE id = ?", JSON.stringify({ name: o.brand }), a.mid);
  const page = await call(`${a.base}leads/widget`, { cookie: a.cookie });
  expect(page.status).toBe(200);
  const r = await call(`${a.base}api/leads/widget`, { cookie: a.cookie, form: { csrf: a.csrf, domains: "https://www.Northwind-Studio.com/contact", module: "ecom", gate: o.gate ?? "email",
    heading: "Is your store leaking sales?", cta_label: "Book a call", cta_url: "https://northwind-studio.com/book", color: "#123abc", notify: "1" } });
  expect(r.location).toContain("leads/widget?ok=");
  const key = q("SELECT wkey FROM widgets WHERE workspace_id = ?", a.ws)[0].wkey as string;
  return { ...a, key };
}
/** A recent audit of the site under the owner, so the widget reuses it instead of fetching the network. */
async function seedAudit(mid: number, domain = "glowshop.com") {
  await persistAudit(env, { module: "ecom", url: `https://${domain}/`, domain, score: 58, checksVersion: "t", facts: {},
    findings: [
      { checkId: "email.dmarc", title: "DMARC", pass: false, severity: "high", weight: 5, metric: "no DMARC record", evidence: "dns", fix: "Publish a DMARC record" },
      { checkId: "ecom.returns", title: "Returns", pass: false, severity: "med", weight: 5, metric: "no returns window", evidence: "page", fix: "State the returns window" },
    ] } as any, { url: domain, module: "ecom", source: "widget", memberId: mid, summary: "s", contacts: [{ email: `hello@${domain}`, url: `https://${domain}/contact`, quality: 1 }] as any });
}
const embed = (key: string, o: { form?: Record<string, string>; ip?: string; origin?: string } = {}) => worker.fetch(new Request(`${SITE}/embed/${key}?p=${encodeURIComponent("https://northwind-studio.com/audit")}`, o.form
  ? { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin: o.origin ?? SITE, "cf-connecting-ip": o.ip ?? "203.0.113.5", referer: `${SITE}/embed/${key}?p=${encodeURIComponent("https://northwind-studio.com/audit")}` }, body: new URLSearchParams(o.form).toString() }
  : { headers: { "cf-connecting-ip": o.ip ?? "203.0.113.5" } }), env, ctx);

describe("settings", () => {
  it("parses sites: strips scheme/path, adds www, refuses junk and more than five", () => {
    expect(parseDomains("https://www.Agency.com/contact, shop.agency.co.uk")).toEqual(["agency.com", "www.agency.com", "shop.agency.co.uk", "www.shop.agency.co.uk"]);
    expect(() => parseDomains("not a site")).toThrow(HttpError);
    expect(() => parseDomains("x.workers.dev")).toThrow(HttpError);
    expect(() => parseDomains("a1.com b1.com c1.com d1.com e1.com f1.com")).toThrow(/Up to 5/);
    expect(ancestors("a.com,www.a.com")).toBe("https://a.com https://www.a.com");
  });
  it("is Leads Pro only: Leads sees an upsell and cannot save", async () => {
    expect(widgetAllowed({ plan: "leads_pro", status: "active" } as any)).toBe(true);
    expect(widgetAllowed({ plan: "leads", status: "active" } as any)).toBe(false);
    expect(widgetAllowed({ plan: "leads_pro", status: "canceled" } as any)).toBe(false);
    const a = await owner("plan_LEADS", "user_b", "bo@b.io");
    const p = await call(`${a.base}leads/widget`, { cookie: a.cookie });
    expect(p.status).toBe(402);
    expect(p.body).toContain("part of Leads Pro");
    const r = await call(`${a.base}api/leads/widget`, { cookie: a.cookie, form: { csrf: a.csrf, domains: "b.io" } });
    expect(decodeURIComponent(r.location)).toContain("part of Leads Pro");
    expect(q("SELECT COUNT(*) AS n FROM widgets")[0].n).toBe(0);
    expect((await call(`${a.base}leads`, { cookie: a.cookie })).body).toContain("audit widget for your own website is part of Leads Pro");
  });
  it("saves, shows the snippet and preview, links from Leads, and a new key retires the old one", async () => {
    const a = await setup();
    const w = q("SELECT * FROM widgets WHERE workspace_id = ?", a.ws)[0];
    expect(w).toMatchObject({ domains: "northwind-studio.com,www.northwind-studio.com", gate: "email", color: "#123abc", cta_url: "https://northwind-studio.com/book", notify: 1 });
    const page = (await call(`${a.base}leads/widget`, { cookie: a.cookie })).body;
    expect(page).toContain(`data-tightbucket-widget=&quot;${a.key}&quot;`);
    expect(page).toContain(`${SITE}/w.js`);
    expect(page).toContain(`src="/embed/${a.key}"`);
    expect(page).toContain("Live on northwind-studio.com");
    expect((await call(`${a.base}leads`, { cookie: a.cookie })).body).toContain(`${a.base}leads/widget`);
    const bad = await call(`${a.base}api/leads/widget`, { cookie: a.cookie, form: { csrf: a.csrf, domains: "a.com", cta_url: "http://a.com" } });
    expect(decodeURIComponent(bad.location)).toContain("must start with https://");
    await call(`${a.base}api/leads/widget/rotate`, { cookie: a.cookie, form: { csrf: a.csrf } });
    const key2 = q("SELECT wkey FROM widgets WHERE workspace_id = ?", a.ws)[0].wkey;
    expect(key2).not.toBe(a.key);
    expect((await embed(a.key)).status).toBe(404);
    expect((await embed(key2)).status).toBe(200);
  });
});

describe("the iframe", () => {
  it("is framed only by the agency's sites (and our app preview), with no TightBucket branding", async () => {
    const a = await setup({ brand: "Northwind Studio" });
    const r = await embed(a.key);
    expect(r.status).toBe(200);
    const csp = r.headers.get("content-security-policy") || "";
    expect(csp).toContain("frame-ancestors 'self' https://northwind-studio.com https://www.northwind-studio.com;");
    expect(r.headers.get("x-frame-options")).toBeNull();
    expect(r.headers.get("x-frame-ancestors")).toBeNull();
    expect(r.headers.get("cache-control")).toBe("no-store");
    const h = await r.text();
    expect(h).toContain("Is your store leaking sales?");
    expect(h).toContain("Northwind Studio may contact me about this report.");
    expect(h).toContain('src="/assets/embed.js"');
    expect(h).not.toMatch(/tightbucket/i);
    expect(h).not.toMatch(/<script>(?!<\/script>)/); // CSP: no inline scripts
    // Other pages keep refusing to be framed, whatever a handler tries to pass.
    expect(cspFor("/r/x", "https://evil.com")).toContain("frame-ancestors 'none'");
  });
  it("unknown keys 404; a lapsed plan switches it off", async () => {
    expect((await embed("nosuchkey123")).status).toBe(404);
    const a = await setup();
    q("UPDATE members SET status = 'canceled' WHERE id = ?", a.mid);
    const r = await embed(a.key);
    expect(r.status).toBe(403);
    expect(await r.text()).toContain("switched off");
  });
  it("gates on email and consent, then shows the result, records the lead and emails only the owner", async () => {
    const a = await setup({ brand: "Northwind Studio" });
    await seedAudit(a.mid);
    const before = q("SELECT COUNT(*) AS n FROM outbox")[0].n;
    let r = await embed(a.key, { form: { url: "glowshop.com", email: "", name: "" } });
    expect(r.status).toBe(400);
    expect(await r.text()).toContain("valid email");
    r = await embed(a.key, { form: { url: "glowshop.com", email: "pat@glowshop.com" } });
    expect(await r.text()).toContain("tick the box");
    r = await embed(a.key, { form: { url: "https://glowshop.com", email: "Pat@GlowShop.com", name: "Pat", consent: "1" } });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-security-policy")).toContain("https://northwind-studio.com");
    const h = await r.text();
    expect(h).toContain(">58<");
    expect(h).toContain("No DMARC record"); // PHRASES leak for email.dmarc, capitalised
    expect(h).toContain('href="https://northwind-studio.com/book"');
    expect(h).toContain("Book a call");
    expect(h).toMatch(new RegExp(`${SITE}/r/glowshop-com-`));
    const lead = q("SELECT * FROM widget_leads WHERE workspace_id = ?", a.ws);
    expect(lead).toHaveLength(1);
    expect(lead[0]).toMatchObject({ site: "glowshop.com", email: "pat@glowshop.com", name: "Pat", score: 58, page: "https://northwind-studio.com/audit" });
    const mail = q("SELECT to_email, subject, body_text FROM outbox ORDER BY id").slice(before);
    expect(mail).toHaveLength(1);
    expect(mail[0].to_email).toBe(a.email);
    expect(mail[0].subject).toBe("New lead from your website: glowshop.com scored 58/100");
    expect(mail[0].body_text).toContain("Email: pat@glowshop.com\nPat\nScore: 58/100");
    expect(mail[0].body_text).toContain("Pat saw the score");
    expect(mail[0].body_text).toContain(`/app/w/`);
    expect(q("SELECT COUNT(*) AS n FROM contacts WHERE lower(email) = 'pat@glowshop.com'")[0].n).toBe(0);
    // The agency sees it in the app and the CSV.
    expect((await call(`${a.base}leads/widget`, { cookie: a.cookie })).body).toContain("pat@glowshop.com");
    const csv = await call(`${a.base}leads/widget.csv`, { cookie: a.cookie });
    expect(csv.body.split("\n")[1]).toContain('"glowshop.com","pat@glowshop.com","Pat","58"');
  });
  it("without the gate it shows the result straight away and sends no email", async () => {
    const a = await setup({ gate: "none" });
    await seedAudit(a.mid);
    const g = await (await embed(a.key)).text();
    expect(g).not.toContain('name="email"');
    const before = q("SELECT COUNT(*) AS n FROM outbox")[0].n;
    const r = await embed(a.key, { form: { url: "glowshop.com" } });
    expect(r.status).toBe(200);
    expect(q("SELECT email FROM widget_leads")[0].email).toBeNull();
    expect(q("SELECT COUNT(*) AS n FROM outbox")[0].n).toBe(before);
  });
  it("refuses honeypots and posts from other sites", async () => {
    const a = await setup({ gate: "none" });
    await seedAudit(a.mid);
    expect((await embed(a.key, { form: { url: "glowshop.com", hp: "x" } })).status).toBe(400);
    expect((await embed(a.key, { form: { url: "glowshop.com" }, origin: "https://evil.example.org" })).status).toBe(403);
    expect(q("SELECT COUNT(*) AS n FROM widget_leads")[0].n).toBe(0);
  });
  it("caps checks per visitor per day and per workspace per month", async () => {
    const a = await setup({ gate: "none" });
    await seedAudit(a.mid);
    for (let i = 0; i < WIDGET_IP_DAILY; i++) expect((await embed(a.key, { form: { url: "glowshop.com" } })).status).toBe(200);
    const r = await embed(a.key, { form: { url: "glowshop.com" } });
    expect(r.status).toBe(429);
    expect(await r.text()).not.toMatch(/tightbucket|join free/i);
    q("UPDATE usage SET count = ? WHERE key = ?", WIDGET_MONTHLY, `ws:${a.ws}:widget`);
    const m = await embed(a.key, { form: { url: "glowshop.com" }, ip: "203.0.113.99" });
    expect(m.status).toBe(503);
    expect(q("SELECT COUNT(*) AS n FROM widget_leads")[0].n).toBe(WIDGET_IP_DAILY);
  });
});

describe("data rules", () => {
  it("a widget audit never becomes a TightBucket prospect (no signals, no contacts)", async () => {
    const a = await setup();
    await seedAudit(a.mid, "leakyshop.com");
    const c = q("SELECT id FROM companies WHERE domain = 'leakyshop.com'")[0].id;
    expect(q("SELECT COUNT(*) AS n FROM signals WHERE company_id = ?", c)[0].n).toBe(0);
    expect(q("SELECT COUNT(*) AS n FROM contacts WHERE company_id = ?", c)[0].n).toBe(0);
  });
  it("privacy deletion removes widget leads; they expire after 12 months", async () => {
    const a = await setup({ gate: "email" });
    await seedAudit(a.mid);
    await embed(a.key, { form: { url: "glowshop.com", email: "pat@glowshop.com", consent: "1" } });
    q("INSERT INTO widget_leads (workspace_id, site, email, created_at) VALUES (?, 'old.com', 'o@old.com', datetime('now','-13 months'))", a.ws);
    await retentionSweep(env);
    expect(q("SELECT site FROM widget_leads").map((r) => r.site)).toEqual(["glowshop.com"]);
    await deleteDataFor(env, "Pat@glowshop.com");
    expect(q("SELECT COUNT(*) AS n FROM widget_leads")[0].n).toBe(0);
  });
});
