import { afterEach, describe, expect, it, vi } from "vitest";
import { ctx, page } from "./fixtures";
import { evaluate } from "../src/audit/registry";
import { decodeEntities, extractFacts } from "../src/audit/extract";
import { factsFromHtml, fetchPage } from "../src/audit/fetchPage";
import { persistAudit, templateSummary } from "../src/audit/runner";
import { renderReport } from "../src/render/report";
import { makeD1 } from "./helpers/d1";
import { dohStrict, emailAuth } from "../src/audit/dns";
import { leadFinding, phraseFor } from "../src/leakPhrase";
import { COLD, COLD_P, LINKEDIN_MSG } from "../src/outreach";
import type { DnsFacts, Finding } from "../src/audit/types";

/** Precision work 2026-11-06: every rule here came from a false claim found on real stores (scripts/precision). */

const EN = (body: string, head = "") => `<!doctype html><html lang="en"><head><title>Acme Goods - handmade things</title>${head}</head><body>
<p>Welcome to our shop. We make all of our goods by hand and you can find the right one for your home with us.</p>${body}</body></html>`;
const PRODUCT_URL = "https://acme.com/products/mug";
const store = (productHtml: string, home = EN("<a href='/products/mug'>Mug</a>"), dns: DnsFacts | null = null) =>
  evaluate(ctx("ecom", home, { sub: { product: page(productHtml, PRODUCT_URL) }, dns }));
const find = (r: ReturnType<typeof evaluate>, id: string) => r.findings.find((f) => f.checkId === id);

describe("truncated pages never produce absence claims", () => {
  const big = EN(`<p>Product</p>${"<div>filler</div>".repeat(40_000)}<button>Add to cart</button>`);
  it("marks a page past the cap as truncated and not fully seen", () => {
    const p = factsFromHtml(big, { url: PRODUCT_URL, finalUrl: PRODUCT_URL, status: 200, headers: {}, bytes: big.length, complete: true });
    expect(p.truncated).toBe(true);
    expect(p.seenAll).toBe(false);
    const small = factsFromHtml(EN("<p>hi</p>"), { url: PRODUCT_URL, finalUrl: PRODUCT_URL, status: 200, headers: {}, bytes: 100, complete: true });
    expect(small.seenAll).toBe(true);
  });
  it("says nothing about add-to-cart, shipping or returns when the product page was cut off", () => {
    const p = factsFromHtml(big, { url: PRODUCT_URL, finalUrl: PRODUCT_URL, status: 200, headers: {}, bytes: big.length, complete: true });
    const r = evaluate(ctx("ecom", EN(""), { sub: { product: p } }));
    for (const id of ["ecom.atc_cta", "ecom.shipping_clarity", "ecom.returns", "ecom.reviews", "ecom.payment_trust", "ecom.product_schema"]) {
      expect(find(r, id), id).toBeUndefined();
    }
  });
  it("the harvest can read the whole page and then finds the button", () => {
    const p = factsFromHtml(big, { url: PRODUCT_URL, finalUrl: PRODUCT_URL, status: 200, headers: {}, bytes: big.length, complete: true, maxBytes: 3_000_000, rawBytes: 3_000_000 });
    expect(p.truncated).toBe(false);
    const r = evaluate(ctx("ecom", EN(""), { sub: { product: p } }));
    expect(find(r, "ecom.atc_cta")?.pass).toBe(true);
  });
  it("skips the alt-text share on a truncated page", () => {
    const html = EN(`<img src="a.jpg"><img src="b.jpg"><img src="c.jpg">${"x".repeat(500_000)}`);
    const p = factsFromHtml(html, { url: "https://acme.com/", finalUrl: "https://acme.com/", status: 200, headers: {}, bytes: html.length, complete: true });
    expect(find(evaluate({ ...ctx("ecom", ""), page: p }), "img.alt")).toBeUndefined();
  });
});

describe("add-to-cart", () => {
  it("passes on the cart form even when the button text is an icon or translated", () => {
    const r = store(EN(`<form action="/cart/add" method="post"><button type="submit"><svg></svg></button></form>`));
    expect(find(r, "ecom.atc_cta")).toMatchObject({ pass: true, metric: "add-to-cart form" });
  });
  it("fails only on a fully read English page with no button and no cart form", () => {
    expect(find(store(EN("<p>A lovely mug for your coffee.</p>")), "ecom.atc_cta")?.pass).toBe(false);
  });
  it("says nothing on a sold-out page", () => {
    expect(find(store(EN("<p>This mug is sold out.</p>")), "ecom.atc_cta")).toBeUndefined();
  });
});

describe("language", () => {
  it("drops English-wording failures on a non-English store", () => {
    const fr = `<html lang="fr"><head><title>Boutique</title></head><body><p>Livraison offerte dès 50 €. Retour gratuit sous 30 jours.</p></body></html>`;
    const r = store(fr, fr);
    expect(find(r, "ecom.shipping_clarity")).toBeUndefined();
    expect(find(r, "ecom.returns")).toBeUndefined();
  });
  it("treats lang=en with mostly non-English text as non-English", () => {
    const fake = `<html lang="en"><head><title>Tienda</title></head><body><p>${"Envío gratis en pedidos superiores a cincuenta euros para toda la península. ".repeat(10)}</p></body></html>`;
    expect(find(store(fake, fake), "ecom.shipping_clarity")).toBeUndefined();
  });
});

describe("returns", () => {
  it("a footer Returns link is not a returns window, and the evidence says so", () => {
    const f = find(store(EN(`<a href="/pages/returns">Returns</a>`)), "ecom.returns");
    expect(f?.pass).toBe(false);
    expect(f?.metric).toBe("no returns window or money-back guarantee stated");
    expect(f?.evidence).toContain('"Returns" link');
  });
  it("passes on a stated window", () => {
    expect(find(store(EN("<p>Free 30-day returns on every order.</p>")), "ecom.returns")?.pass).toBe(true);
  });
  it("says nothing when a Guarantee link might hold the promise", () => {
    expect(find(store(EN(`<a href="/pages/guarantee">Our Guarantee</a>`)), "ecom.returns")).toBeUndefined();
  });
  it("passes on 'returned within 14 days of purchase'", () => {
    expect(find(store(EN("<p>Returns are accepted only if the item is unopened and returned within 14 days of purchase.</p>")), "ecom.returns")?.pass).toBe(true);
  });
  it("counts lazy images that only have a srcset", () => {
    expect(page(EN(`<img data-srcset="/a.jpg 1x, /a2.jpg 2x" alt="A">`)).images[0].src).toBe("/a.jpg");
  });
  it("a product warranty is not a returns window", () => {
    expect(find(store(EN("<p>Every machine has a 1 year warranty.</p>")), "ecom.returns")?.pass).toBe(false);
  });
});

describe("reviews and structured data", () => {
  it("recognises the legacy Shopify Product Reviews app", () => {
    expect(find(store(EN(`<div class="spr-badge" data-rating="4.5"></div>`)), "ecom.reviews")?.pass).toBe(true);
  });
  it("counts Product microdata as Product structured data", () => {
    const r = store(EN(`<div itemscope itemtype="https://schema.org/Product"><span itemprop="name">Mug</span></div>`));
    expect(find(r, "ecom.product_schema")).toMatchObject({ pass: true, metric: "Product microdata" });
  });
  it("reports broken Product JSON-LD as invalid, not missing", () => {
    const r = store(EN("", `<script type="application/ld+json">{"@type":"Product","name":"Mug
with a raw line break"}</script>`));
    expect(find(r, "ecom.product_schema")).toMatchObject({ pass: false, metric: "Product JSON-LD present but not valid JSON" });
  });
  it("counts homepage microdata as structured data", () => {
    const r = evaluate(ctx("ecom", EN(`<div itemscope itemtype="http://schema.org/Organization"></div>`)));
    expect(find(r, "seo.structured_data")?.pass).toBe(true);
  });
});

describe("shipping wording found on real stores", () => {
  for (const line of ["Enjoy free U.S. standard shipping on all orders of $99+", "Ships nationwide in 1-2 days", "Enjoy free same-day delivery on orders over $1,500",
    "Delivery is free for orders P2,499 and up", "Rs. 150 delivery (free if paid online)"]) {
    it(line, () => expect(find(store(EN(`<p>${line}</p><form action="/cart/add"></form>`)), "ecom.shipping_clarity")?.pass).toBe(true));
  }
  it("text past the kept length counts as unread", () => {
    const long = EN(`<p>${"Our story is long and we like to tell it. ".repeat(1200)}</p>`);
    expect(page(long).textCapped).toBe(true);
    expect(find(store(long), "ecom.shipping_clarity")).toBeUndefined();
  });
});

describe("head tags", () => {
  it("accepts og:image:url as og:image", () => {
    expect(page(EN("", `<meta property="og:image:url" content="https://acme.com/a.jpg">`)).ogImage).toBe(true);
  });
  it("reports two meta descriptions as such, measuring the first", () => {
    const f = find(evaluate(ctx("ecom", EN("", `<meta name="description" content="${"a".repeat(80)}"><meta name="description" content="${"b".repeat(250)}">`))), "seo.title_meta");
    expect(f).toMatchObject({ pass: false, metric: "2 meta description tags" });
  });
  it("says nothing about a missing og:image or viewport on a truncated page", () => {
    const html = EN("x".repeat(500_000));
    const p = factsFromHtml(html, { url: "https://acme.com/", finalUrl: "https://acme.com/", status: 200, headers: {}, bytes: html.length, complete: true });
    const r = evaluate({ ...ctx("ecom", ""), page: p });
    expect(find(r, "social.og_image")).toBeUndefined();
    expect(find(r, "mobile.viewport")).toBeUndefined();
  });
});

describe("titles", () => {
  it("decodes named entities before counting characters", () => {
    expect(decodeEntities("Musical instruments &ndash; Lark &amp; Co")).toBe("Musical instruments \u2013 Lark & Co");
    const p = extractFacts(`<title>${"a".repeat(60)} &ndash; Lark</title>`, { url: "u", finalUrl: "u", status: 200, headers: {}, bytes: 1, truncated: false });
    expect(p.title.length).toBe(67);
  });
  it("does not flag a description a few characters over the usual guide", () => {
    const r = evaluate(ctx("ecom", EN("", `<meta name="description" content="${"d".repeat(165)}">`)));
    expect(find(r, "seo.title_meta")?.pass).toBe(true);
  });
});

describe("DMARC and SPF", () => {
  const base: DnsFacts = { spf: "v=spf1 include:_spf.google.com ~all", dmarc: null, dmarcPolicy: null, dkimSelectors: [], mx: ["mx.acme.com"] };
  const dmarc = (d: Partial<DnsFacts>) => find(evaluate(ctx("ecom", EN(""), { dns: { ...base, ...d } })), "email.dmarc");
  it("no record: high, and the fix names the sender rules", () => {
    expect(dmarc({})).toMatchObject({ pass: false, severity: "high", metric: "no DMARC record" });
  });
  it("p=none is monitoring only, low severity, never called missing", () => {
    const f = dmarc({ dmarc: "v=DMARC1; p=none", dmarcPolicy: "none" });
    expect(f).toMatchObject({ pass: false, severity: "low", metric: "p=none (monitoring only, not enforcing)" });
    expect(f?.fix).not.toMatch(/publish a dmarc record/i);
  });
  it("a record without a valid policy is its own finding", () => {
    expect(dmarc({ dmarc: "v=DMARC1; rua=mailto:x@acme.com", dmarcPolicy: null })).toMatchObject({ severity: "med", metric: "DMARC record without a valid p= policy" });
  });
  it("two records: receivers ignore them all", () => {
    expect(dmarc({ dmarc: "v=DMARC1; p=none", dmarcPolicy: "none", dmarcRecords: 2 })).toMatchObject({ pass: false, severity: "high", metric: "2 DMARC records (receivers ignore them all)" });
  });
  it("a failed lookup says nothing", () => {
    expect(dmarc({ failed: ["dmarc"] })).toBeUndefined();
  });
  it("two SPF records are invalid", () => {
    const f = find(evaluate(ctx("ecom", EN(""), { dns: { ...base, spfRecords: 2 } })), "email.spf");
    expect(f).toMatchObject({ pass: false, severity: "high", metric: "2 SPF records (invalid)" });
  });
});

describe("DNS lookups", () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = (status: number, answers: { type: number; data: string }[] = []) =>
    new Response(JSON.stringify({ Status: status, Answer: answers }), { headers: { "content-type": "application/dns-json" } });
  it("SERVFAIL and network errors are unknown, NXDOMAIN is a real empty answer", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(2)));
    expect(await dohStrict("_dmarc.acme.com", "TXT")).toBeNull();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("down"); }));
    expect(await dohStrict("_dmarc.acme.com", "TXT")).toBeNull();
    vi.stubGlobal("fetch", vi.fn(async () => answer(3)));
    expect(await dohStrict("_dmarc.acme.com", "TXT")).toEqual([]);
  });
  it("emailAuth marks failed lookups and counts duplicate records", async () => {
    vi.stubGlobal("fetch", vi.fn(async (u: string) => {
      if (u.includes("_dmarc")) return answer(0, [{ type: 16, data: '"v=DMARC1; p=none;"' }, { type: 16, data: '"v=DMARC1;p=quarantine"' }]);
      if (u.includes("type=MX")) return answer(2);
      return answer(0, [{ type: 16, data: '"v=spf1 -all"' }]);
    }));
    const d = await emailAuth("acme.com");
    expect(d.dmarcRecords).toBe(2);
    expect(d.failed).toEqual(["mx"]);
  });
});

describe("first-touch phrasing", () => {
  const f = (o: Partial<Finding>): Finding => ({ checkId: "x", title: "X", pass: false, metric: "", evidence: "", fix: "", severity: "high", weight: 1, ...o });
  it("never leads with a low-severity or unproven finding", () => {
    const proven = new Set(["email.dmarc", "ecom.reviews"]);
    expect(leadFinding([f({ checkId: "email.dmarc", severity: "low", metric: "p=none (monitoring only, not enforcing)" })], proven)).toBeNull();
    expect(leadFinding([f({ checkId: "saas.sso", severity: "high" })], proven)).toBeNull();
    const lead = leadFinding([f({ severity: "low" }), f({ checkId: "saas.sso" }), f({ checkId: "ecom.reviews", severity: "high" })], proven);
    expect(lead?.checkId).toBe("ecom.reviews");
  });
  it("names the problem, not the check title, and uses a cost that is true for it", () => {
    const p = phraseFor(f({ checkId: "email.dmarc", metric: "no DMARC record" }), "visitors who were ready to buy");
    expect(p.leak).toBe("no DMARC record on the domain");
    expect(p.metricText).toBe("");
    expect(p.cost).toBe("customers your emails never reach");
    expect(phraseFor(f({ checkId: "ecom.shipping_clarity" }), "c").leak).toMatch(/^no clear shipping cost/);
  });
  it("templates carry no raw metric slot any more", () => {
    for (const t of [...Object.values(COLD), ...Object.values(COLD_P)]) expect(t.text).not.toContain("({metric})");
    for (const t of Object.values(LINKEDIN_MSG)) expect(t).not.toContain("({metric})");
  });
});

describe("reading a page", () => {
  afterEach(() => vi.unstubAllGlobals());
  const stream = (chunks: number, size: number) => {
    const html = "<html><body>" + "x".repeat(size) + "</body></html>";
    return () => new Response(new ReadableStream({
      start(c) { for (let i = 0; i < chunks; i++) c.enqueue(new TextEncoder().encode(html)); c.close(); },
    }), { status: 200, headers: { "content-type": "text/html" } });
  };
  it("stops at the Worker cap and marks the page as not read in full", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => stream(3, 200_000)()));
    const p = await fetchPage({ SITE_URL: "https://0x.tightbucket.workers.dev" } as any, "https://acme-goods.com/");
    expect(p.truncated).toBe(true);
    expect(p.seenAll).toBe(false);
  });
  it("the harvest can raise the cap and read the whole page", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => stream(3, 200_000)()));
    const p = await fetchPage({ SITE_URL: "https://0x.tightbucket.workers.dev" } as any, "https://acme-goods.com/", { maxBytes: 4_000_000, rawBytes: 4_000_000, textChars: 4_000_000 });
    expect(p.truncated).toBe(false);
  });
});

describe("outbound signals", () => {
  const audit = (dns: Record<string, unknown>) => ({ module: "ecom", url: "https://acme.io/", domain: "acme.io", score: 60, findings: [], checksVersion: "t", facts: { dns } }) as any;
  const run = async (dns: Record<string, unknown>) => {
    const d = await makeD1();
    await persistAudit({ DB: d.DB, SITE_URL: "https://0x.tightbucket.workers.dev" } as any, audit(dns), { url: "acme.io", module: "ecom", source: "auto", summary: "s" } as any);
    return d.q("SELECT type FROM signals").map((r: any) => r.type);
  };
  it("no_dmarc only for a missing record seen by a lookup that worked", async () => {
    expect(await run({ dmarc: false, dmarcPolicy: null })).toContain("no_dmarc");
    expect(await run({ dmarc: true, dmarcPolicy: "none" })).not.toContain("no_dmarc");
    expect(await run({ dmarc: false, dmarcPolicy: null, failed: ["dmarc"] })).not.toContain("no_dmarc");
  });
});

describe("a clean score over a partial read", () => {
  const big = EN(`<div>${"<span>stock</span>".repeat(30_000)}</div>`);
  const partial = () => {
    const r = evaluate(ctx("ecom", big, { sub: { product: page(EN(`${"<i>x</i>".repeat(60_000)}`), PRODUCT_URL) } }));
    return { ...r, findings: r.findings.filter((f) => f.pass) };
  };
  it("lists the checks that said nothing", () => {
    const r = partial();
    expect((r.facts.unchecked as string[]).length).toBeGreaterThan(2);
    expect(r.facts.readInFull).toBe(false);
  });
  it("the summary and the report say what couldn't run, and never call it Watertight", () => {
    const r = partial();
    expect(templateSummary(r)).toMatch(/couldn't run/);
    const html = renderReport({ SITE_URL: "https://0x.tightbucket.workers.dev" } as any,
      { ...r, id: 1, slug: "acme-com-abc123", summary: templateSummary(r), createdAt: "2026-11-06 10:00:00", memberId: null, source: "instant" } as any);
    expect(html).toContain("we couldn't run");
    expect(html).toContain("not checked");
    expect(html).not.toContain("Watertight");
  });
});
