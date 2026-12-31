// Tenant workspaces: created at purchase, handed over by email + in Whop, team invites with seats by plan, roles,
// isolation between tenants, Fix Sprint tracking, pause on plan end, privacy.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeD1 } from "./helpers/d1";
import { HttpError } from "../src/lib/http";
import { portalApp } from "../src/portal/routes";
import { handleEvent } from "../src/webhooks/whop";
import { whopApp } from "../src/whop/view";
import { adminApi } from "../src/admin/routes";
import { deleteDataFor } from "../src/lib/privacy";
import { defaultName, ensureWorkspace, seatLimit, slugify } from "../src/portal/workspaces";

const SITE = "https://tightbucket.pages.dev";
const PLAN_MAP = JSON.stringify({ plan_FREE: "free", plan_PRO: "pro", plan_AG: "agency", plan_SPRINT: "sprint" });
let env: any, q: (sql: string, ...b: unknown[]) => any[];
const ctx = { waitUntil: () => {} } as any;

beforeEach(async () => {
  const d = await makeD1();
  q = d.q;
  env = { DB: d.DB, SITE_URL: SITE, OWNER_NAME: "Sam", OWNER_EMAIL: "sam@example.org", APP_SECRET: "s".repeat(32), DEV_MODE: "false",
    WHOP_APP_ID: "REPLACE_WITH_WHOP_APP_ID", WHOP_PLAN_MAP: PLAN_MAP, WHOP_FREE_URL: "https://whop.com/x/free", EMAIL_DAILY_CAP: "400" };
});
afterEach(() => vi.unstubAllGlobals());

type Res = { status: number; location: string; cookies: string[]; body: string };
async function call(path: string, o: { form?: Record<string, string>; cookie?: string; method?: string } = {}): Promise<Res> {
  const headers: Record<string, string> = { "cf-connecting-ip": "198.51.100.7" };
  if (o.cookie) headers.cookie = o.cookie;
  const method = o.method || (o.form ? "POST" : "GET");
  if (method === "POST") { headers["content-type"] = "application/x-www-form-urlencoded"; headers.origin = SITE; }
  const req = new Request(SITE + path, { method, headers, body: o.form ? new URLSearchParams(o.form).toString() : undefined });
  try {
    const r = await portalApp(req, env, ctx, new URL(req.url).pathname);
    const cookies: string[] = (r.headers as any).getSetCookie?.() ?? [];
    return { status: r.status, location: r.headers.get("location") || "", cookies, body: await r.text() };
  } catch (e) {
    return { status: e instanceof HttpError ? e.status : 500, location: "", cookies: [], body: String((e as Error).message) };
  }
}
const sessionOf = (r: Res) => (r.cookies.find((c) => c.startsWith("tb_member=") && !c.includes("Max-Age=0")) || "").split(";")[0];
const csrfOf = (html: string) => html.match(/name="csrf" value="([^"]+)"/)?.[1] || "";
const errOf = (loc: string) => new URL(loc, SITE).searchParams.get("err") || "";
const mail = (subjectLike: string) => q("SELECT to_email, subject, body_text FROM outbox WHERE subject LIKE ? ORDER BY id DESC", `%${subjectLike}%`);
const urlIn = (text: string, path: string) => decodeURIComponent(text.match(new RegExp(`${SITE.replace(/\./g, "\\.")}${path}\\?t=(\\S+)`))?.[1] || "");
const buy = (user: string, email: string, plan: string, id = `mem_${user}_${plan}`, type = "membership.activated") =>
  handleEvent(env, { type, data: { id, user: { id: user, email, name: "Alex Doe" }, plan: { id: plan } } });
const memberId = (email: string) => q("SELECT id FROM members WHERE lower(email) = ? ORDER BY id LIMIT 1", email)[0]?.id;

/** Claim the workspace from the handover email (confirm page, then POST), then open it. */
async function claim(text: string): Promise<{ cookie: string; ws: Res; path: string }> {
  const t = urlIn(text, "/app/auth/link");
  expect((await call(`/app/auth/link?t=${encodeURIComponent(t)}`)).cookies).toHaveLength(0); // GET never signs in
  const cookie = sessionOf(await call("/app/auth/link", { form: { t } }));
  const home = await call("/app/", { cookie });
  expect(home.location).toMatch(/^\/app\/w\/[a-z0-9-]+\/$/);
  return { cookie, ws: await call(home.location, { cookie }), path: home.location };
}

describe("created and handed over at purchase", () => {
  it("Pro: one workspace, welcome email with a one-time claim link, 3 seats", async () => {
    await buy("user_a", "alex@acme.io", "plan_PRO");
    const ws = q("SELECT * FROM workspaces")[0];
    expect(ws).toMatchObject({ name: "Acme", owner_member_id: memberId("alex@acme.io") });
    expect(ws.slug).toMatch(/^acme-[0-9a-f]{6}$/);
    expect(ws.handed_over_at).toBeTruthy();
    expect(q("SELECT role FROM workspace_members WHERE workspace_id = ?", ws.id)).toEqual([{ role: "owner" }]);
    const [welcome] = mail("You're in");
    expect(welcome.to_email).toBe("alex@acme.io");
    expect(welcome.body_text).toContain(`${SITE}/app/w/${ws.slug}/`);
    expect(welcome.body_text).toContain("room for 3 people");
    const { ws: page } = await claim(welcome.body_text);
    expect(page.status).toBe(200);
    expect(page.body).toContain("Team · Acme");
    expect(page.body).toContain("1 of 3 seats used");
    expect(page.body).toContain("API key"); // owner sees it
  });

  it("is idempotent: webhook retries and an upgrade keep the same workspace; Agency gets 10 seats", async () => {
    await buy("user_a", "alex@acme.io", "plan_PRO");
    await buy("user_a", "alex@acme.io", "plan_PRO");
    await buy("user_a", "alex@acme.io", "plan_AG");
    expect(q("SELECT COUNT(*) AS n FROM workspaces")[0].n).toBe(1);
    const [latest] = mail("You're in");
    expect(latest.body_text).toContain("room for 10 people");
  });

  it("Fix Sprint (no subscription): a project workspace in intake, handed over in the intake email", async () => {
    await buy("user_s", "sam@gmail.com", "plan_SPRINT", "mem_s1");
    const ws = q("SELECT * FROM workspaces")[0];
    expect(ws.name).toBe("Alex's workspace"); // free-mail address → named after the person
    expect(ws.sprint_status).toBe("intake");
    const [intake] = mail("Fix Sprint booked");
    const { ws: page } = await claim(intake.body_text);
    expect(page.body).toContain('id="sprint"');
    expect(page.body).toContain("1 of 3 seats used");
  });

  it("free joins don't get a workspace; a member who already paid but has none gets one on first visit", async () => {
    await buy("user_f", "free@acme.io", "plan_FREE");
    expect(q("SELECT COUNT(*) AS n FROM workspaces")[0].n).toBe(0);
    q("INSERT INTO members (id, whop_user_id, email, plan, status, comped, comp_plan, password_hash) VALUES (50, NULL, 'vip@studio.co', 'agency', 'active', 1, 'agency', NULL)");
    const { handoverLink } = await import("../src/portal/workspaces");
    const t = decodeURIComponent((await handoverLink(env, 50)).split("t=")[1]);
    const cookie = sessionOf(await call("/app/auth/link", { form: { t } }));
    expect((await call("/app/", { cookie })).location).toMatch(/^\/app\/w\/studio-/);
  });

  it("the Whop app shows a one-click 'Open workspace' button to paid buyers", async () => {
    await buy("user_a", "alex@acme.io", "plan_PRO");
    const r = await whopApp(new Request(`${SITE}/whop/experiences/exp_1?dev_user=user_a`), { ...env, DEV_MODE: "true" }, "/whop/experiences/exp_1");
    const body = await r.text();
    expect(body).toContain("Open workspace");
    expect(body).toMatch(/\/app\/auth\/link\?t=/);
  });
});

describe("team", () => {
  async function ownerSession() {
    await buy("user_a", "alex@acme.io", "plan_PRO");
    const { cookie, ws, path } = await claim(mail("You're in")[0].body_text);
    return { cookie, csrf: csrfOf(ws.body), path };
  }
  async function join(email: string) {
    const inv = mail("invited you").find((m) => m.to_email === email)!;
    const t = urlIn(inv.body_text, "/app/invite");
    expect((await call(`/app/invite?t=${encodeURIComponent(t)}`)).status).toBe(200);
    const r = await call("/app/invite", { form: { t } });
    return { r, t, cookie: sessionOf(r) };
  }

  it("invite → join: a portal account is created for a new address, signed in, and lands in the workspace", async () => {
    const { cookie, csrf, path } = await ownerSession();
    const inv = await call(`${path}api/team/invite`, { cookie, form: { csrf, email: "Jo@Acme.io" } });
    expect(inv.location).toBe(`${path}?ok=1#team`);
    const [m] = mail("invited you");
    expect(m.to_email).toBe("jo@acme.io");
    expect(m.subject).toContain("Acme");
    const { r, t, cookie: jo } = await join("jo@acme.io");
    expect(r.location).toContain(path);
    expect(q("SELECT whop_user_id, plan FROM members WHERE email = 'jo@acme.io'")[0]).toEqual({ whop_user_id: null, plan: "free" });
    expect((await call("/app/invite", { form: { t } })).location).toContain("err="); // single use
    const page = await call(path, { cookie: jo });
    expect(page.status).toBe(200);
    expect(page.body).toContain("2 of 3 seats used");
    // member role: no billing, API key, branding or referral; can't manage the team
    expect(page.body).not.toContain("x-api-key");
    expect(page.body).not.toContain("Share and earn");
    expect(page.body).not.toContain("Upgrade to");
    expect(page.body).toContain("handled by the workspace owner");
    expect(page.body).not.toContain("Send invite");
  });

  it("teammates work on the workspace's data; owner-only actions are refused", async () => {
    const { cookie, csrf, path } = await ownerSession();
    await call(`${path}api/team/invite`, { cookie, form: { csrf, email: "jo@acme.io" } });
    const { cookie: jo } = await join("jo@acme.io");
    const joCsrf = csrfOf((await call(path, { cookie: jo })).body);
    expect((await call(`${path}api/monitors`, { cookie: jo, form: { csrf: joCsrf, url: "acme.io", module: "saas" } })).location).toBe(`${path}?ok=1`);
    expect(q("SELECT member_id FROM monitors")[0].member_id).toBe(memberId("alex@acme.io")); // owner's account = the tenant
    expect(errOf((await call(`${path}api/referral`, { cookie: jo, form: { csrf: joCsrf, code: "x" } })).location)).toContain("Only the workspace owner");
    expect(errOf((await call(`${path}api/team/invite`, { cookie: jo, form: { csrf: joCsrf, email: "x@y.io" } })).location)).toContain("Only the workspace owner");
    // a token from another session never works
    expect(errOf((await call(`${path}api/monitors`, { cookie: jo, form: { csrf, url: "b.io" } })).location)).toContain("form expired");
  });

  it("seats by plan: Pro holds 3 including pending invites; withdrawing frees a seat", async () => {
    const { cookie, csrf, path } = await ownerSession();
    await call(`${path}api/team/invite`, { cookie, form: { csrf, email: "a@acme.io" } });
    await call(`${path}api/team/invite`, { cookie, form: { csrf, email: "b@acme.io" } });
    expect(errOf((await call(`${path}api/team/invite`, { cookie, form: { csrf, email: "c@acme.io" } })).location)).toContain("all taken");
    const id = q("SELECT id FROM workspace_invites WHERE email = 'b@acme.io'")[0].id;
    await call(`${path}api/team/revoke`, { cookie, form: { csrf, id: String(id) } });
    expect((await call(`${path}api/team/invite`, { cookie, form: { csrf, email: "c@acme.io" } })).location).toContain("ok=1");
    // a withdrawn invite link is dead
    expect(q("SELECT COUNT(*) AS n FROM workspace_invites WHERE email = 'b@acme.io'")[0].n).toBe(0);
  });

  it("removed or departed teammates lose access at once; tenants can't see each other", async () => {
    const { cookie, csrf, path } = await ownerSession();
    await call(`${path}api/team/invite`, { cookie, form: { csrf, email: "jo@acme.io" } });
    const { cookie: jo } = await join("jo@acme.io");
    await call(`${path}api/team/remove`, { cookie, form: { csrf, id: String(memberId("jo@acme.io")) } });
    expect(errOf((await call(path, { cookie: jo })).location)).toContain("not a member");
    // another tenant
    await buy("user_b", "bo@other.io", "plan_AG");
    const other = q("SELECT slug FROM workspaces WHERE name = 'Other'")[0].slug;
    expect(errOf((await call(`/app/w/${other}/`, { cookie })).location)).toContain("not a member");
    expect(errOf((await call(`/app/w/${other}/api/monitors`, { cookie, form: { csrf, url: "x.io" } })).location)).toContain("not a member");
  });

  it("plan ends: teammates see a paused page, the owner keeps access, no new invites", async () => {
    const { cookie, csrf, path } = await ownerSession();
    await call(`${path}api/team/invite`, { cookie, form: { csrf, email: "jo@acme.io" } });
    const { cookie: jo } = await join("jo@acme.io");
    await buy("user_a", "alex@acme.io", "plan_PRO", "mem_user_a_plan_PRO", "membership.deactivated");
    expect((await call(path, { cookie: jo })).status).toBe(403);
    const own = await call(path, { cookie });
    expect(own.status).toBe(200);
    expect(own.body).toContain("Your plan has ended");
    expect(errOf((await call(`${path}api/team/invite`, { cookie, form: { csrf, email: "z@acme.io" } })).location)).toContain("plan has ended");
  });

  it("data deletion removes a teammate's seat and pending invites", async () => {
    const { cookie, csrf, path } = await ownerSession();
    await call(`${path}api/team/invite`, { cookie, form: { csrf, email: "jo@acme.io" } });
    await join("jo@acme.io");
    await call(`${path}api/team/invite`, { cookie, form: { csrf, email: "pending@acme.io" } });
    await deleteDataFor(env, "jo@acme.io");
    await deleteDataFor(env, "pending@acme.io");
    expect(q("SELECT COUNT(*) AS n FROM workspace_members")[0].n).toBe(1);
    expect(q("SELECT COUNT(*) AS n FROM workspace_invites")[0].n).toBe(0);
  });
});

describe("cockpit: clients and Fix Sprints", () => {
  const admin = (path: string, body?: unknown) => adminApi(new Request(`http://localhost:8787/admin/api/${path}`, body ? {
    method: "POST", headers: { "content-type": "application/json", "x-requested-with": "tightbucket-cockpit", origin: "http://localhost:8787" }, body: JSON.stringify(body),
  } : {}), { ...env, DEV_MODE: "true" }, ctx).then((r) => r.json() as any);

  it("lists workspaces; a sprint status change emails the client and shows in their workspace; resend sends a fresh link", async () => {
    await buy("user_s", "sam@shop.io", "plan_SPRINT", "mem_s1");
    const [w] = await admin("clients");
    expect(w).toMatchObject({ name: "Shop", sprint_status: "intake", owner_email: "sam@shop.io", seats_used: 1 });
    expect((await admin(`clients/${w.id}`, { sprintStatus: "in_progress", sprintNotes: "Hero image compressed. Before: https://tightbucket.pages.dev/r/abc" })).changed).toBe(true);
    const [upd] = mail("Fix Sprint update");
    expect(upd.body_text).toContain("In progress");
    expect((await admin(`clients/${w.id}`, { sprintNotes: "typo fix" })).changed).toBe(false);
    expect(mail("Fix Sprint update")).toHaveLength(1);
    await admin(`clients/${w.id}`, { resend: true });
    const [ready] = mail("Your TightBucket workspace");
    const { ws: page } = await claim(ready.body_text);
    expect(page.body).toContain("typo fix");
    expect(page.body).toMatch(/class="now">In progress/);
  });
});

describe("helpers", () => {
  it("names, slugs and seat limits", async () => {
    expect(defaultName("a@northwind-traders.com", null)).toBe("Northwind Traders");
    expect(defaultName("a@gmail.com", "Rudo Moyo")).toBe("Rudo's workspace");
    expect(defaultName(null, null)).toBe("My workspace");
    expect(slugify("Rudo's workspace")).toBe("rudo-s-workspace");
    const ws = { sprint_status: null, sprint_updated_at: null };
    expect(seatLimit({ id: 1, plan: "agency", status: "active" }, ws)).toBe(10);
    expect(seatLimit({ id: 1, plan: "pro", status: "inactive" }, ws)).toBe(1);
    expect(seatLimit({ id: 1, plan: "free", status: "active" }, { sprint_status: "intake", sprint_updated_at: null })).toBe(3);
    const old = new Date(Date.now() - 40 * 86400_000).toISOString().replace("T", " ").slice(0, 19);
    expect(seatLimit({ id: 1, plan: "free", status: "active" }, { sprint_status: "delivered", sprint_updated_at: old })).toBe(1);
  });
  it("ensureWorkspace is race-safe", async () => {
    q("INSERT INTO members (id, whop_user_id, email, plan, status) VALUES (7, 'u7', 'x@y.io', 'pro', 'active')");
    const [a, b] = await Promise.all([ensureWorkspace(env, 7), ensureWorkspace(env, 7)]);
    expect(a.ws.id).toBe(b.ws.id);
    expect(q("SELECT COUNT(*) AS n FROM workspaces")[0].n).toBe(1);
  });
});
