// @ts-nocheck: Node-side test (reads wrangler.toml from disk); the tsconfig carries Workers types only, by design.
// Guards against config drift between worker/wrangler.toml (production truth) and the code.
// Every Whop plan the site links to must appear in WHOP_PLAN_MAP, otherwise a paying customer
// silently falls through to the "free" branch of the webhook. This exact bug shipped: the Fix
// Sprint ($300+) plan had a checkout URL in wrangler.toml but no entry in WHOP_PLAN_MAP, so a
// sprint buyer was granted `free` and pushed into the free nurture sequence.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { handleEvent } from "../src/webhooks/whop";
import { makeD1 } from "./helpers/d1";

const TOML = readFileSync(join(__dirname, "..", "wrangler.toml"), "utf8");
const tomlVar = (k: string) => TOML.match(new RegExp(`^${k}\\s*=\\s*'([^']*)'`, "m"))?.[1]
  ?? TOML.match(new RegExp(`^${k}\\s*=\\s*"([^"]*)"`, "m"))?.[1];

/** plan_xxx ids referenced by any checkout URL in production config. */
const checkoutPlanIds = () => [...TOML.matchAll(/WHOP_(?:FREE_URL|CHECKOUT_[A-Z_]+)\s*=\s*"[^"]*\/checkout\/(plan_[A-Za-z0-9]+)"/g)]
  .map((m) => m[1]);

describe("production config drift", () => {
  it("WHOP_PLAN_MAP covers every plan id the site sells", () => {
    const map = JSON.parse(tomlVar("WHOP_PLAN_MAP") || "{}");
    const sold = checkoutPlanIds();
    expect(sold.length).toBeGreaterThan(0);
    const unmapped = sold.filter((id) => !Object.prototype.hasOwnProperty.call(map, id));
    expect(unmapped, `checkout plans missing from WHOP_PLAN_MAP: ${unmapped.join(", ")}`).toEqual([]);
  });

  it("every WHOP_PLAN_MAP value is a plan the entitlement code understands", () => {
    const map = JSON.parse(tomlVar("WHOP_PLAN_MAP") || "{}");
    for (const [id, plan] of Object.entries(map)) {
      expect(["free", "leads", "leads_pro", "pro", "agency", "sprint"], `${id} maps to unknown plan "${plan}"`).toContain(plan);
    }
  });

  it("only Leads and Leads Pro are on sale; the retired plans stay mapped for anyone still on them", () => {
    const map = JSON.parse(tomlVar("WHOP_PLAN_MAP") || "{}");
    expect(checkoutPlanIds().map((id) => map[id]).sort()).toEqual(["free", "leads", "leads_pro"]);
    expect(Object.values(map).sort()).toEqual(["agency", "free", "leads", "leads_pro", "pro", "sprint"]);
  });

  it("a Leads buyer gets the Leads plan, a workspace and a welcome that explains Leads", async () => {
    const map = JSON.parse(tomlVar("WHOP_PLAN_MAP") || "{}");
    for (const plan of ["leads", "leads_pro"]) {
      const d = await makeD1();
      const id = Object.keys(map).find((k) => map[k] === plan);
      const env: any = {
        DB: d.DB, WHOP_PLAN_MAP: tomlVar("WHOP_PLAN_MAP"), SITE_URL: "https://tightbucket.pages.dev",
        OWNER_NAME: "Sam", OWNER_EMAIL: "sam@tightbucket.com", APP_SECRET: "x".repeat(32), DEV_MODE: "false", EMAIL_DAILY_CAP: "400",
      };
      await handleEvent(env, { type: "membership.activated", data: { id: `mem_${plan}`, status: "active", user: { id: "u1", email: "a@b.com", name: "A" }, plan: { id } } });
      expect(d.q("SELECT plan, status FROM members WHERE whop_user_id = 'u1'")[0]).toMatchObject({ plan, status: "active" });
      const mail = d.q("SELECT subject, body_text FROM outbox WHERE to_email = 'a@b.com'");
      expect(mail.length, `${plan}: one welcome email`).toBe(1);
      expect(mail[0].subject).toContain(plan === "leads" ? "Leads" : "Leads Pro");
      expect(mail[0].body_text).toContain(plan === "leads" ? "100 evidence leads a month" : "300 evidence leads a month");
      expect(mail[0].body_text).toContain("open Leads in your workspace");
      if (plan === "leads_pro") expect(mail[0].body_text).toContain("Warm requests");
      else expect(mail[0].body_text).not.toContain("Warm requests");
    }
  });

  it("the retired Sprint plan still gets sprint treatment (never a subscription)", async () => {
    const d = await makeD1();
    const map0 = JSON.parse(tomlVar("WHOP_PLAN_MAP") || "{}");
    const sprintId = Object.keys(map0).find((id) => map0[id] === "sprint");
    expect(sprintId, "no sprint plan in WHOP_PLAN_MAP").toBeTruthy();
    const env: any = {
      DB: d.DB, WHOP_PLAN_MAP: tomlVar("WHOP_PLAN_MAP"), SITE_URL: "https://tightbucket.pages.dev",
      OWNER_NAME: "Sam", OWNER_EMAIL: "sam@tightbucket.com", APP_SECRET: "x".repeat(32),
      DEV_MODE: "false", EMAIL_DAILY_CAP: "400",
    };
    await handleEvent(env, { type: "membership.activated", data: { id: "mem_sprint", user: { id: "u1", email: "a@b.com", name: "A" }, plan: { id: sprintId } } });
    // A one-time service purchase must never grant a subscription plan or start free onboarding.
    const row = d.q("SELECT plan, status FROM members WHERE whop_user_id = 'u1'")[0];
    expect(row).toMatchObject({ plan: "free" });
    const memberships = d.q("SELECT plan FROM memberships WHERE whop_membership_id = 'mem_sprint'");
    expect(memberships, "a sprint must not be recorded as a live subscription membership").toEqual([]);
  });
});

describe("LinkedIn posting targets the current, versioned API", () => {
  it("posts to /rest/posts with Linkedin-Version and the flat body", async () => {
    const { postToLinkedIn } = await import("../src/social/linkedin");
    const { encryptString } = await import("../src/lib/crypto");
    const d = await makeD1();
    const env: any = { DB: d.DB, APP_SECRET: "x".repeat(32), SITE_URL: "https://tightbucket.pages.dev", LINKEDIN_API_VERSION: "202509" };
    await d.DB.prepare("INSERT INTO settings (key, value) VALUES ('linkedin_token', ?)").bind(await encryptString(env.APP_SECRET, "tok")).run();
    await d.DB.prepare("INSERT INTO settings (key, value) VALUES ('linkedin_sub', 'abc123')").run();

    let seen: { url: string; init: any } | null = null;
    const orig = globalThis.fetch;
    globalThis.fetch = (async (url: any, init: any) => { seen = { url: String(url), init }; return new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:1" } }); }) as any;
    try {
      const ref = await postToLinkedIn(env, "hello world");
      expect(ref).toBe("urn:li:share:1");
    } finally { globalThis.fetch = orig; }

    expect(seen!.url).toBe("https://api.linkedin.com/rest/posts");
    expect(seen!.init.headers["Linkedin-Version"]).toBe("202509");
    expect(seen!.init.headers["X-Restli-Protocol-Version"]).toBe("2.0.0");
    const body = JSON.parse(seen!.init.body);
    expect(body).toMatchObject({ author: "urn:li:person:abc123", commentary: "hello world", visibility: "PUBLIC", lifecycleState: "PUBLISHED" });
    expect(body.specificContent, "retired ugcPosts body shape must be gone").toBeUndefined();
  });
});

describe("routes reachable in production", () => {
  // The static-assets layer answers every path NOT listed in run_worker_first with its own 404 page, so a worker route
  // outside the list works in tests and is dead in production. This shipped once: /fix/confirm (step 5).
  it("every worker route path is covered by assets.run_worker_first", () => {
    const list = JSON.parse((TOML.match(/^run_worker_first\s*=\s*(\[.*\])$/m) || [])[1] || "[]") as string[];
    const covered = (p: string) => list.some((g) => (g.endsWith("/*") ? p.startsWith(g.slice(0, -1)) : p === g));
    const src = readFileSync(join(__dirname, "..", "src", "index.ts"), "utf8");
    const paths = [...src.matchAll(/^\s*\.(?:get|post)\("([^"]+)"/gm)].map((m) => m[1]);
    expect(paths.length).toBeGreaterThan(10);
    expect(paths.filter((p) => !covered(p))).toEqual([]);
  });
});
