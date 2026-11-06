// The LinkedIn lane is manual work driven from the cockpit, and the owner treats the queue as a RESERVE to draw
// from at their own pace — it is meant to keep growing so there is always something to send. Owner decision,
// 5 Nov 2026: do not cap it. These tests pin that intent and the two invariants that make an uncapped queue safe:
// the same company is never queued twice, and a company already contacted by hand is never picked up again.
import { beforeEach, describe, expect, it } from "vitest";
import { makeD1 } from "./helpers/d1";
import { buildDailyQueue, outreachDeck, markDeckSent } from "../src/outreach";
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

async function seedProspects(n: number) {
  const findings = await packFindings([{ checkId: "ecom.returns", title: "Returns window stated", pass: false, severity: "high", metric: "no returns window on the product page", evidence: "checked /products", fix: "state the returns window next to the price", weight: 8 } as any]);
  for (let i = 0; i < n; i++) {
    q("INSERT INTO companies (domain, name, status, audience) VALUES (?, ?, 'new', 'ecom')", `shop${i}.com`, `Shop ${i}`);
    const cid = q("SELECT id FROM companies WHERE domain = ?", `shop${i}.com`)[0].id;
    q(`INSERT INTO audits (slug, company_id, domain, url, module, score, findings_z, created_at)
       VALUES (?, ?, ?, ?, 'ecom', 42, ?, datetime('now'))`, `shop${i}-com-abc`, cid, `shop${i}.com`, `https://shop${i}.com`, findings);
  }
}

const queued = () => q("SELECT COUNT(*) n FROM touches WHERE channel = 'linkedin' AND status = 'queued'")[0].n;

describe("LinkedIn reserve keeps growing (owner's decision: no cap)", () => {
  it("grows past the old 25 cap across successive days", async () => {
    await seedProspects(60);
    await buildDailyQueue(env, WEDNESDAY);
    const day1 = queued();
    expect(day1).toBeGreaterThan(0);
    await buildDailyQueue(env, WEDNESDAY);
    const day2 = queued();
    expect(day2, "a second run must add more, not stop at a cap").toBeGreaterThan(day1);
    expect(day2).toBe(day1 * 2);
  });

  it("never queues the same company twice, however often it runs", async () => {
    await seedProspects(20);
    for (let i = 0; i < 6; i++) await buildDailyQueue(env, WEDNESDAY);
    const dupes = q("SELECT company_id, COUNT(*) n FROM touches WHERE channel = 'linkedin' GROUP BY company_id HAVING n > 1");
    expect(dupes).toEqual([]);
    expect(queued()).toBeLessThanOrEqual(20);
  });
});

describe("the copy deck", () => {
  it("composes a ready-to-send message for each prospect, worst score first", async () => {
    await seedProspects(3);
    const deck = await outreachDeck(env, 10);
    expect(deck.length).toBe(3);
    for (const item of deck) {
      expect(item.email || item.linkedin.body).toBeTruthy();
      expect(item.linkedin.body, "no unresolved template tokens except the optional name").not.toContain("{domain}");
      expect(item.linkedin.body).not.toContain("{leak}");
      expect(item.reportUrl).toContain("/r/");
      expect(item.score).toBe(42);
      expect(item.findings.length).toBeGreaterThan(0);
      expect(item.findings[0].title).toBe("Returns window stated");
      expect(item.findings[0].metric).toBe("no returns window on the product page");
    }
  });

  it("fills the email when an address is on file, and leaves it null when not", async () => {
    await seedProspects(2);
    const [a, b] = q("SELECT id FROM companies ORDER BY id");
    q("INSERT INTO contacts (company_id, kind, name, email, email_source, verified) VALUES (?, 'buyer', 'Dana Reed', 'dana@shop0.com', 'manual', 1)", a.id);
    const deck = await outreachDeck(env, 10);
    const withMail = deck.find((x) => x.domain === "shop0.com")!;
    expect(withMail.email).toMatchObject({ to: "dana@shop0.com" });
    expect(withMail.email!.body).toContain("Dana");
    const without = deck.find((x) => x.domain === "shop1.com")!;
    expect(without.email).toBeNull();
    expect(b.id).toBeTruthy();
  });

  it("marking a deck item sent keeps the prospect out of both the deck and the automatic lane", async () => {
    await seedProspects(3);
    const deck = await outreachDeck(env, 10);
    const target = deck[0];
    expect(await markDeckSent(env, target.companyId, "email", null)).toBe(true);

    const after = await outreachDeck(env, 10);
    expect(after.map((x) => x.companyId)).not.toContain(target.companyId);
    expect(q("SELECT status FROM companies WHERE id = ?", target.companyId)[0].status).toBe("contacted");

    await buildDailyQueue(env, WEDNESDAY);
    const touched = q("SELECT COUNT(*) n FROM touches WHERE company_id = ?", target.companyId)[0].n;
    expect(touched, "the machine must not re-contact someone the owner already wrote to").toBe(1);
  });

  it("skipping retires the company for good", async () => {
    await seedProspects(2);
    const deck = await outreachDeck(env, 10);
    await markDeckSent(env, deck[0].companyId, "skip", null);
    expect(q("SELECT status FROM companies WHERE id = ?", deck[0].companyId)[0].status).toBe("retired");
    const after = await outreachDeck(env, 10);
    expect(after.length).toBe(1);
  });
});
