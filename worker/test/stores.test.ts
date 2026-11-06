import { describe, expect, it } from "vitest";
import { ctx, page } from "./fixtures";
import { evaluate } from "../src/audit/registry";
import { SLICES, builderCredit, fnv1a, genericInbox, mergeLists, nicheOf, normHost, sliceForDate, sliceOf, storeRow } from "../src/stores/harvest";
import { parseRobots, robotsAllows } from "../src/stores/robots";

describe("host lists", () => {
  it("normalises hosts and drops junk", () => {
    expect(normHost("https://www.Shop.Example.com/")).toBe("shop.example.com");
    expect(normHost("WWW.acme.co.uk")).toBe("acme.co.uk");
    expect(normHost("localhost")).toBeNull();
    expect(normHost("rank")).toBeNull();
  });
  it("merges Tranco and CrUX, keeping the best rank and both sources", () => {
    const m = mergeLists(["1,google.com", "5000,acme.com\r", "7000,www.acme.com"], ["origin,rank", "https://www.acme.com,1000", "https://shop.brand.com,50000"]);
    expect(m.get("acme.com")).toEqual({ host: "acme.com", rank: 1000, source: "both" });
    expect(m.get("shop.brand.com")).toEqual({ host: "shop.brand.com", rank: 50000, source: "crux" });
    expect(m.get("google.com")?.source).toBe("tranco");
  });
  it("slices are stable and cover every host exactly once over a cycle", () => {
    expect(fnv1a("acme.com")).toBe(fnv1a("acme.com"));
    const hosts = Array.from({ length: 2800 }, (_, i) => `store${i}.com`);
    const counts = new Array(SLICES).fill(0);
    for (const h of hosts) counts[sliceOf(h)]++;
    expect(counts.reduce((a, b) => a + b, 0)).toBe(2800);
    expect(Math.min(...counts)).toBeGreaterThan(50); // roughly even
    expect(sliceForDate(new Date("2026-11-07T06:00:00Z"))).toBe(sliceForDate(new Date("2026-11-07T23:00:00Z")));
    expect(sliceForDate(new Date("2026-11-08T06:00:00Z"))).toBe((sliceForDate(new Date("2026-11-07T06:00:00Z")) + 1) % SLICES);
  });
});

describe("store facts", () => {
  it("labels a niche from the store's own words, other when unsure", () => {
    expect(nicheOf("Luna Skincare | Clean serums and skincare for sensitive skin")).toBe("beauty");
    expect(nicheOf("Bark & Co | Dog beds, collars and treats for your dog")).toBe("pets");
    expect(nicheOf("Home | Welcome")).toBe("other");
    expect(nicheOf("P.J. Salvage | Pajamas, PJ Sets, Sleepwear & Loungewear")).toBe("apparel");
    expect(nicheOf("Frek | Buy Live Plants, Succulents & Cactus Online")).toBe("garden & plants");
  });
  it("needs a clear lead: one stray word in the body text is not a niche", () => {
    expect(nicheOf("Acme", "free shipping on all orders. coffee mugs and books")).toBe("other");
    expect(nicheOf("Acme", "headphones speakers audio headphones")).toBe("electronics");
  });
  it("an adult store is never 'kids & baby' because of the word toys", () => {
    expect(nicheOf("Topped Toys | Platinum Silicone Butt Plugs, Dildos, & Sex Toys")).toBe("adult");
    expect(nicheOf("Hot Octopuss Sex Toys for Men, Women & Couples")).toBe("adult");
    expect(nicheOf("Little Ones | Wooden toys for babies and toddlers")).toBe("kids & baby");
  });
  it("finds a builder credit, not chat widgets, apps, themes or the store itself", () => {
    const raw = (s: string) => `<footer>${s}</footer>`.toLowerCase();
    expect(builderCredit(raw(`Website by <a href="https://studio-north.co.uk/">Studio North</a>`), "acme.com")).toBe("studio-north.co.uk");
    expect(builderCredit(raw(`Designed by <span><a href="https://www.pixelcraft.io">Pixelcraft</a></span>`), "acme.com")).toBe("pixelcraft.io");
    expect(builderCredit(raw(`Powered by <a href="https://www.tidio.com">Tidio</a>`), "acme.com")).toBeNull();
    expect(builderCredit(raw(`Theme by <a href="https://outofthesandbox.com">Out of the Sandbox</a>`), "acme.com")).toBeNull();
    expect(builderCredit(raw(`Made with <a href="https://www.shopify.com">Shopify</a>`), "acme.com")).toBeNull();
    expect(builderCredit(raw(`Designed by <a href="https://acme.co.uk">us</a>`), "acme.com")).toBeNull();
    expect(builderCredit(raw(`Theme by <a href="https://colorlib.com/">Colorlib</a>`), "acme.com")).toBeNull();
    expect(builderCredit(raw(`Built with <a href="https://generatepress.com">GeneratePress</a>`), "acme.com")).toBeNull();
    expect(builderCredit(raw(`Designed by <a href="https://www.blazethemes.com/">BlazeThemes</a>`), "acme.com")).toBeNull();
  });
  it("keeps only a generic inbox on the store's own domain", () => {
    const f = (email: string) => ({ email, quality: 1, url: "https://acme.com/pages/contact" });
    expect(genericInbox([f("jane.doe@acme.com"), f("hello@acme.com")], "acme.com")?.email).toBe("hello@acme.com");
    expect(genericInbox([f("info@gmail.com")], "acme.com")).toBeNull();
    expect(genericInbox([f("jane@acme.com"), f("founder@acme.com")], "acme.com")).toBeNull();
    expect(genericInbox([f("customer.care@acme.com")], "www.acme.com")?.email).toBe("customer.care@acme.com");
  });
});

describe("the stores row", () => {
  const home = `<!doctype html><html lang="en"><head><title>Luna Skincare</title><meta name="description" content="Clean skincare serums"></head>
<body><p>Welcome to our shop. We make all of our goods by hand and you can find the right one for your home with us.</p>
<a href="/products/serum">Serum</a><footer>Website by <a href="https://studio-north.co.uk/">Studio North</a> · hello@luna.com</footer></body></html>`;
  const product = `<!doctype html><html lang="en"><head><title>Serum</title></head><body><p>Our best serum. Free shipping on orders over $50.</p>
<form action="/cart/add"><button>Add to cart</button></form></body></html>`;
  it("records failing check ids, niche, meta, inbox and credit", () => {
    const c = ctx("ecom", home, { sub: { product: page(product, "https://luna.com/products/serum") } });
    c.domain = "luna.com";
    const r = evaluate(c);
    const row = storeRow(c, r, { name: "Luna", country: "us", currency: "usd", published_products_count: 12 }, [{ email: "hello@luna.com", quality: 1, url: "https://luna.com/" }]);
    expect(row.status).toBe("ok");
    expect(row.about).toBe("Luna Skincare | Clean skincare serums");
    expect(row).toMatchObject({ name: "Luna", country: "US", currency: "USD", products: 12, niche: "beauty", contactEmail: "hello@luna.com", credit: "studio-north.co.uk" });
    const failing = r.findings.filter((f) => !f.pass).map((f) => f.checkId);
    expect(row.fails).toBe(failing.length ? `,${failing.join(",")},` : "");
    expect(row.fails).not.toContain("ecom.shipping_clarity");
    const hard = r.findings.filter((f) => !f.pass && f.severity !== "low").map((f) => f.checkId);
    expect(row.hardFails).toBe(hard.length ? `,${hard.join(",")},` : "");
    for (const f of r.findings.filter((x) => !x.pass && x.severity === "low")) expect(row.hardFails).not.toContain(`,${f.checkId},`);
  });
  it("a password page is closed: no findings, no score", () => {
    const c = ctx("ecom", home);
    c.page.finalUrl = "https://luna.com/password";
    const row = storeRow(c, evaluate(c), null, []);
    expect(row).toMatchObject({ status: "closed", score: null, fails: "", hardFails: "", credit: null });
  });
});

describe("robots.txt", () => {
  const shopify = `User-agent: *\nDisallow: /admin\nDisallow: /cart\nDisallow: /checkout\nDisallow: /*?*oseid=*\nDisallow: /collections/*sort_by*\n\nUser-agent: Pinterest\nCrawl-delay: 1`;
  it("lets us read a normal Shopify storefront", () => {
    const r = parseRobots(shopify, "TightBucketBot");
    for (const p of ["/", "/products/serum", "/pages/contact", "/meta.json"]) expect(robotsAllows(r, p)).toBe(true);
    expect(robotsAllows(r, "/cart")).toBe(false);
    expect(robotsAllows(r, "/collections/all?sort_by=price")).toBe(false);
  });
  it("a group naming us wins over *, and Disallow: / blocks everything", () => {
    const r = parseRobots(`User-agent: *\nAllow: /\n\nUser-agent: TightBucketBot\nDisallow: /`, "TightBucketBot");
    expect(robotsAllows(r, "/")).toBe(false);
    expect(robotsAllows(parseRobots(`User-agent: *\nDisallow: /`, "TightBucketBot"), "/products/x")).toBe(false);
  });
  it("longest rule wins, Allow wins ties, $ anchors", () => {
    const r = parseRobots(`User-agent: *\nDisallow: /pages\nAllow: /pages/contact\nDisallow: /*.json$`, "TightBucketBot");
    expect(robotsAllows(r, "/pages/about")).toBe(false);
    expect(robotsAllows(r, "/pages/contact")).toBe(true);
    expect(robotsAllows(r, "/meta.json")).toBe(false);
    expect(robotsAllows(r, "/meta.json?x=1")).toBe(true);
  });
  it("an empty file allows everything; agents sharing a group are grouped", () => {
    expect(robotsAllows(parseRobots("", "TightBucketBot"), "/")).toBe(true);
    const r = parseRobots(`User-agent: AhrefsBot\nUser-agent: TightBucketBot\nDisallow: /\n`, "TightBucketBot");
    expect(robotsAllows(r, "/")).toBe(false);
  });
});

describe("opt-outs reach harvested stores", () => {
  it("a bot opt-out deletes the store (and its subdomains); a deletion request clears the inbox", async () => {
    const { makeD1 } = await import("./helpers/d1");
    const { addBotOptout, deleteDataFor } = await import("../src/lib/privacy");
    const d = await makeD1();
    const env = { DB: d.DB, SITE_URL: "https://0x.tightbucket.workers.dev" } as any;
    d.q("INSERT INTO stores (domain, contact_email) VALUES ('acme.com', 'hello@acme.com'), ('shop.acme.com', NULL), ('luna.com', 'info@luna.com')");
    await addBotOptout(env, "acme.com", "test");
    expect(d.q("SELECT domain FROM stores").map((r: any) => r.domain)).toEqual(["luna.com"]);
    await deleteDataFor(env, "INFO@luna.com");
    expect(d.q("SELECT contact_email, contact_url FROM stores")[0]).toEqual({ contact_email: null, contact_url: null });
  });
});
