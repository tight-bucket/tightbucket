// The LinkedIn lane is manual work (a search URL + a message to paste), so the queue must stay a size one person
// can actually clear. It used to grow by up to 15 every weekday with nothing ageing rows out: production reached
// 72 queued while the daily digest kept reporting "46 touches due" — a backlog that could never be worked down.
import { beforeEach, describe, expect, it } from "vitest";
import { makeD1 } from "./helpers/d1";
import { buildDailyQueue } from "../src/outreach";
import { setSetting } from "../src/lib/db";
import { packFindings } from "../src/audit/store";

let env: any, q: (sql: string, ...b: unknown[]) => any[];
const WEDNESDAY = new Date("2026-11-04T09:00:00Z");

beforeEach(async () => {
  const d = await makeD1();
  q = d.q;
  env = {
    DB: d.DB, SITE_URL: "https://tightbucket.com", OWNER_NAME: "Courage", OWNER_EMAIL: "c@tightbucket.com",
    APP_SECRET: "x".repeat(32), DEV_MODE: "false", EMAIL_DAILY_CAP: "400", EMAIL_CAP_COLD: "40", EMAIL_CAP_NURTURE: "300",
  };
});

/** n prospected companies, each with a fresh low-scoring audit that has one failing finding. */
async function seedProspects(n: number) {
  const findings = await packFindings([{ checkId: "saas.pricing_public", title: "Public pricing page", pass: false, severity: "high", metric: "no pricing link", evidence: "none", fix: "publish a price", weight: 8 } as any]);
  for (let i = 0; i < n; i++) {
    q("INSERT INTO companies (domain, name, status, audience) VALUES (?, ?, 'new', NULL)", `shop${i}.com`, `Shop ${i}`);
    const cid = q("SELECT id FROM companies WHERE domain = ?", `shop${i}.com`)[0].id;
    q(`INSERT INTO audits (slug, company_id, domain, url, module, score, findings_z, created_at)
       VALUES (?, ?, ?, ?, 'ecom', 42, ?, datetime('now'))`, `shop${i}-com-abc`, cid, `shop${i}.com`, `https://shop${i}.com`, findings);
  }
}

const queued = () => q("SELECT COUNT(*) n FROM touches WHERE channel = 'linkedin' AND status = 'queued'")[0].n;

describe("LinkedIn backlog stays workable", () => {
  it("fills an empty backlog up to the daily cap", async () => {
    await seedProspects(30);
    await buildDailyQueue(env, WEDNESDAY);
    // cold email is blocked in this env (no postal address), so every prospect should land in the LinkedIn lane
    expect(queued()).toBe(15); // default linkedin_daily_cap
  });

  it("queues nothing when the backlog is already at its cap", async () => {
    await seedProspects(30);
    for (let i = 0; i < 25; i++) q("INSERT INTO touches (company_id, channel, step, status, queued_for) VALUES (1, 'linkedin', 1, 'queued', date('now'))");
    expect(queued()).toBe(25);
    await buildDailyQueue(env, WEDNESDAY);
    expect(queued(), "a full backlog must not grow further").toBe(25);
  });

  it("tops up only the remaining room under the cap", async () => {
    await seedProspects(30);
    for (let i = 0; i < 20; i++) q("INSERT INTO touches (company_id, channel, step, status, queued_for) VALUES (1, 'linkedin', 1, 'queued', date('now'))");
    await buildDailyQueue(env, WEDNESDAY);
    expect(queued()).toBe(25); // 20 already queued + 5 of the 25 remaining... capped at the 25 backlog cap
  });

  it("respects a raised cap set from the cockpit", async () => {
    await seedProspects(30);
    await setSetting(env, "linkedin_backlog_cap", "40");
    await buildDailyQueue(env, WEDNESDAY);
    expect(queued()).toBe(15); // daily cap still binds first
    await buildDailyQueue(env, WEDNESDAY);
    expect(queued()).toBe(30); // 15 + 15, all prospects, still under the 40 backlog cap
  });
});
