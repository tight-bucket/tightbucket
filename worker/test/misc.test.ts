import { describe, expect, it } from "vitest";
import { parseFeed } from "../src/sources/rss";
import { gradeEmailAuth } from "../src/tools/dmarc";
import { ONBOARDING, TRANSACTIONAL } from "../src/mail/templates";
import { fill, normalizeUrl } from "../src/lib/util";
import { badgeSvg } from "../src/growth/badge";
import { parseJsonLoose } from "../src/llm";

describe("sources", () => {
  it("parses RSS and Atom", () => {
    const rss = `<rss><channel><item><title>Slow store &amp; help</title><link>https://reddit.com/r/x/1</link><pubDate>Mon</pubDate><description><![CDATA[<p>hi</p>]]></description></item></channel></rss>`;
    expect(parseFeed(rss)[0]).toMatchObject({ title: "Slow store & help", link: "https://reddit.com/r/x/1" });
    const atom = `<feed><entry><title>T</title><link href="https://a.com/1"/><updated>2026</updated><content>c</content></entry></feed>`;
    expect(parseFeed(atom)[0]).toMatchObject({ title: "T", link: "https://a.com/1" });
  });
});

describe("tools", () => {
  it("grades email auth A–F", () => {
    expect(gradeEmailAuth({ spf: "v=spf1 -all", dmarc: "v=DMARC1; p=reject", dmarcPolicy: "reject", dkimSelectors: ["google"], mx: ["mx."] }).grade).toBe("A");
    expect(gradeEmailAuth({ spf: null, dmarc: null, dmarcPolicy: null, dkimSelectors: [], mx: [] }).grade).toBe("F");
  });
  it("badge is valid-looking SVG with escaped brand", () => {
    expect(badgeSvg("A<B", 91)).toContain("A&lt;B");
    expect(badgeSvg("X", 91)).toContain("91/100");
  });
});

describe("templates", () => {
  const vars = { cost: "visitors who were ready to buy", domain: "acme.com", leak: "slow mobile", leakShort: "slow mobile", metric: "34/100", fix: "compress", reportUrl: "https://s/r/x", score: 40, label: "x", owner: "T", firstName: "Sam",
    prev: 50, direction: "down", changes: "c", name: "Sam", brand: "B", plan: "Pro", perks: "p", appUrl: "a", summary: "s", topFix: "t", proUrl: "p", agencyUrl: "a", site: "https://s" };
  const all = [
    ...Object.values(TRANSACTIONAL).flatMap((t) => [t.subject, t.text]), ...Object.values(ONBOARDING).flat().flatMap((s) => [s.tpl.subject, s.tpl.text]),
  ];
  it("every placeholder is fillable (no leftovers)", () => {
    for (const t of all) expect(fill(t, vars)).not.toMatch(/\{\w+\}/);
  });
});

describe("util", () => {
  it("normalizeUrl adds https and blocks internal hosts", () => {
    expect(normalizeUrl("acme.com/x").toString()).toBe("https://acme.com/x");
    for (const bad of ["localhost", "http://127.0.0.1", "http://10.0.0.1/", "intranet", "ftp://a.com", "http://[::1]/"]) expect(() => normalizeUrl(bad)).toThrow();
  });
  it("parseJsonLoose handles fenced JSON", () => {
    expect(parseJsonLoose<{ a: number }>("Here:\n```json\n{\"a\":1}\n```")).toEqual({ a: 1 });
    expect(parseJsonLoose("nope")).toBeNull();
  });
});
