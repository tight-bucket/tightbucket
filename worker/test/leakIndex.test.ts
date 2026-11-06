// Build step 7: the monthly Shopify Leak Index. Pure maths first (only proven checks, per-check denominators, DMARC
// split, group floors, month-on-month deltas), then the public pages through the worker over the real migrations.
import { beforeEach, describe, expect, it } from "vitest";
import { makeD1 } from "./helpers/d1";
import worker from "../src/index";
import { computeLeakIndex, leakIndexCsv, MIN_GROUP, type IndexStore } from "../src/growth/leakIndex";

const SITE = "https://0x.tightbucket.workers.dev";
const ctx = { waitUntil: () => {} } as any;
const PREC = {
  date: "2026-11-06", proven: ["email.dmarc", "ecom.returns", "seo.title_meta"],
  checks: { "email.dmarc": { full: { judged: 226, precision: 1 } }, "ecom.returns": { full: { judged: 84, precision: 1 } }, "seo.title_meta": { full: { judged: 158, precision: 0.99 } } },
};
const f = (checkId: string, pass: boolean, severity = "med", metric = "") => ({ checkId, pass, severity, metric });
const W = { from: "2026-11-01 02:40:00", to: "2026-11-06 14:00:00" };

/** n stores: DMARC per `dm`, returns judged only on every other store, an unproven check failing everywhere. */
function stores(n: number, country = "US", niche = "apparel"): IndexStore[] {
  return Array.from({ length: n }, (_, i) => ({
    country, niche, score: 50 + (i % 50), hasInbox: i % 4 === 0,
    findings: [
      i % 4 === 0 ? f("email.dmarc", false, "high", "no DMARC record") : i % 4 === 1 ? f("email.dmarc", false, "low", "p=none (monitoring only, not enforcing)")
        : i % 4 === 2 ? f("email.dmarc", true, "high", "p=reject (enforcing)") : f("email.dmarc", false, "high", "2 DMARC records (receivers ignore them all)"),
      ...(i % 2 === 0 ? [f("ecom.returns", i % 10 !== 0, "med")] : []),       // judged on half; null elsewhere
      f("seo.title_meta", i % 5 !== 0, "low", "no meta description"),
      f("ecom.shipping_clarity", false, "high"),                              // below the bar: never published
    ],
  }));
}

describe("computeLeakIndex", () => {
  it("publishes proven checks only, each over the stores where it was judged", () => {
    const d = computeLeakIndex(stores(100), { period: "2026-11", checksVersion: "2026.11.1", window: W, precision: PREC });
    expect(d.sample).toBe(100);
    expect(d.checks.map((c) => c.id).sort()).toEqual(["ecom.returns", "email.dmarc", "seo.title_meta"]);
    expect(d.checks.find((c) => c.id === "ecom.shipping_clarity")).toBeUndefined();
    const ret = d.checks.find((c) => c.id === "ecom.returns")!;
    expect([ret.judged, ret.failed, ret.failPct]).toEqual([50, 10, 20]);          // not 10 of 100
    const dm = d.checks.find((c) => c.id === "email.dmarc")!;
    expect([dm.judged, dm.failed, dm.failPct]).toEqual([100, 75, 75]);
    expect(d.checks[0].id).toBe("email.dmarc");                                    // highest fail rate first
    expect(d.dmarc).toEqual({ judged: 100, noRecord: 25, monitorOnly: 25, broken: 25, enforcing: 25 });
    expect(d.inboxPct).toBe(25);
    expect(d.precisionDate).toBe("2026-11-06");
  });

  it("the index counts medium/high proven leaks only; an unproven high leak does not count", () => {
    const d = computeLeakIndex(stores(100), { period: "2026-11", checksVersion: "v", window: W, precision: PREC });
    // high: no record (25) + duplicate records (25); med: returns failing on i%10==0 (all already i%4==0 or 2): 50 + i%20==10 ones
    const expected = stores(100).filter((s) => s.findings.some((x) => PREC.proven.includes(x.checkId) && !x.pass && x.severity !== "low")).length;
    expect(d.indexCount).toBe(expected);
    expect(d.index).toBe(Math.round((100 * expected) / 100));
    expect(d.indexCount).toBeLessThan(100);                                        // shipping_clarity fails everywhere but is unproven
    expect(d.anyLeakPct).toBeGreaterThanOrEqual(d.index);
  });

  it("groups need MIN_GROUP stores, skip the 'other' niche and name the top leak after DMARC", () => {
    const d = computeLeakIndex([...stores(MIN_GROUP, "DE", "home"), ...stores(MIN_GROUP - 1, "FR", "other")],
      { period: "2026-11", checksVersion: "v", window: W, precision: PREC, countryName: (c) => (c === "DE" ? "Germany" : c) });
    expect(d.byCountry.map((g) => g.name)).toEqual(["Germany"]);
    expect(d.byNiche.map((g) => g.key)).toEqual(["home"]);
    expect(d.byCountry[0].topLeak).not.toBe("email.dmarc");
    expect(d.countries).toBe(2);
  });

  it("carries the previous edition for month-on-month changes", () => {
    const prev = computeLeakIndex(stores(100), { period: "2026-11", checksVersion: "v", window: W, precision: PREC });
    const d = computeLeakIndex(stores(120), { period: "2026-12", checksVersion: "v", window: W, precision: PREC, prev });
    expect(d.prev).toMatchObject({ period: "2026-11", sample: 100, index: prev.index });
    expect(d.prev!.checks["email.dmarc"]).toBe(75);
  });

  it("the CSV re-derives every published percentage", () => {
    const d = computeLeakIndex(stores(100), { period: "2026-11", checksVersion: "v", window: W, precision: PREC });
    const csv = leakIndexCsv(d).trim().split("\n");
    expect(csv[0]).toBe("section,key,label,stores_judged,stores_failing,fail_pct,check_precision");
    const ret = csv.find((l) => l.startsWith("check,ecom.returns"))!.split(",");
    expect(ret.slice(-4)).toEqual(["50", "10", "20", "1"]);
    expect(csv.some((l) => l.startsWith("dmarc,no_record,") && l.endsWith(",100,25,25,"))).toBe(true);
  });
});

describe("/leak-index pages", () => {
  let env: any, q: (sql: string, ...b: unknown[]) => any[];
  const get = (path: string) => worker.fetch(new Request(SITE + path), env, ctx);
  beforeEach(async () => {
    const db = await makeD1(); q = db.q;
    env = { DB: db.DB, SITE_URL: SITE, APP_SECRET: "x".repeat(32), DEV_MODE: "false" };
  });
  const store = (period: string, n: number, prev: any = null) => {
    const d = computeLeakIndex(stores(n), { period, checksVersion: "2026.11.1", window: W, precision: PREC, prev });
    q("INSERT INTO leak_index (period, stats_json) VALUES (?, ?)", period, JSON.stringify(d));
    return d;
  };

  it("before the first edition: a holding page (noindex), and the API says so", async () => {
    const r = await get("/leak-index");
    expect(r.status).toBe(200);
    expect(await r.text()).toContain('name="robots" content="noindex"');
    expect((await get("/api/leak-index")).status).toBe(404);
    expect((await get("/leak-index/2026-11")).status).toBe(404);
  });

  it("renders the latest edition with counts, Dataset markup, downloads and the other editions", async () => {
    const oct = store("2026-10", 80); store("2026-11", 100, oct);
    const r = await get("/leak-index");
    expect(r.status).toBe(200);
    const h = await r.text();
    expect(h).toContain("Shopify Leak Index, November 2026");
    expect(h).toContain(`<link rel="canonical" href="${SITE}/leak-index/2026-11">`);
    expect(h).toContain("10 of 50");                                           // returns: count beside the rate
    expect(h).toContain('"@type":"Dataset"');
    expect(h).toContain('href="/leak-index/2026-11.csv"');
    expect(h).toContain('href="/leak-index/2026-10">October 2026</a>');
    expect(h).toContain("Changes are against the October 2026 edition (80 stores)");
    expect(h).toMatch(/\((?:[+\u2212]\d+ pts|no change)\)/);                 // each rate carries its change
    expect(h).not.toMatch(/[\u2013\u2014]/);                                   // house style: no en/em dashes
    const old = await (await get("/leak-index/2026-10")).text();
    expect(old).toContain("Shopify Leak Index, October 2026");
    expect(old).toContain("Edition ·");
  });

  it("serves CSV and JSON per edition and the latest over the API; rejects bad periods", async () => {
    store("2026-11", 100);
    const csv = await get("/leak-index/2026-11.csv");
    expect(csv.headers.get("content-type")).toContain("text/csv");
    expect(await csv.text()).toContain("check,email.dmarc");
    const j = await (await get("/leak-index/2026-11.json")).json() as any;
    expect(j.sample).toBe(100);
    const api = await (await get("/api/leak-index")).json() as any;
    expect(api).toMatchObject({ ok: true, url: `${SITE}/leak-index/2026-11` });
    expect(api.edition.index).toBe(j.index);
    for (const bad of ["/leak-index/2026-13", "/leak-index/nov", "/leak-index/2026-11.xml"]) expect((await get(bad)).status).toBe(404);
  });

  it("editions are in the pages sitemap", async () => {
    store("2026-11", 100);
    expect(await (await get("/p/sitemap.xml")).text()).toContain(`<loc>${SITE}/leak-index/2026-11</loc>`);
  });
});
