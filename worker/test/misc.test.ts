import { describe, expect, it } from "vitest";
import { priorityScore } from "../src/score";
import { ruleIntent } from "../src/mail/triage";
import { parseFeed } from "../src/sources/rss";
import { classifyJobs } from "../src/sources/ats";
import { gradeEmailAuth } from "../src/tools/dmarc";
import { COLD, FOLLOWUPS, LINKEDIN_MSG } from "../src/outreach";
import { ONBOARDING, TRANSACTIONAL } from "../src/mail/templates";
import { fill, normalizeUrl } from "../src/lib/util";
import { variantFor } from "../src/experiments";
import { badgeSvg } from "../src/growth/badge";
import { parseJsonLoose } from "../src/llm";

describe("priorityScore", () => {
  it("rewards fresh strong signals, big leaks and reachability", () => {
    const base = { icpFit: 1, signals: [], auditScore: null, hasEmail: false };
    expect(priorityScore(base)).toBe(0);
    const fresh = priorityScore({ ...base, signals: [{ type: "hiring_sales", strength: 0.8, ageDays: 0 }] });
    const stale = priorityScore({ ...base, signals: [{ type: "hiring_sales", strength: 0.8, ageDays: 90 }] });
    expect(fresh).toBeGreaterThan(stale);
    expect(priorityScore({ ...base, auditScore: 30 })).toBeGreaterThan(priorityScore({ ...base, auditScore: 90 }));
    expect(priorityScore({ ...base, hasEmail: true })).toBe(0.2);
  });
});

describe("ruleIntent", () => {
  it.each([
    ["Re: report", "please remove me from your list", "unsubscribe"],
    ["Re: x", "Can you send me the link?", "link_request"],
    ["Re: x", "how much does the agency plan cost", "pricing"],
    ["Re: x", "I'm not the right person, try Sam", "wrong_person"],
    ["Re: x", "maybe later, next quarter", "not_now"],
    ["Re: x", "Interesting, tell me more", null],
  ])("%s / %s → %s", (s, b, want) => expect(ruleIntent(s, b)).toBe(want));
});

describe("sources", () => {
  it("parses RSS and Atom", () => {
    const rss = `<rss><channel><item><title>Slow store &amp; help</title><link>https://reddit.com/r/x/1</link><pubDate>Mon</pubDate><description><![CDATA[<p>hi</p>]]></description></item></channel></rss>`;
    expect(parseFeed(rss)[0]).toMatchObject({ title: "Slow store & help", link: "https://reddit.com/r/x/1" });
    const atom = `<feed><entry><title>T</title><link href="https://a.com/1"/><updated>2026</updated><content>c</content></entry></feed>`;
    expect(parseFeed(atom)[0]).toMatchObject({ title: "T", link: "https://a.com/1" });
  });
  it("classifies hiring signals from job titles", () => {
    const hits = classifyJobs([{ title: "Senior Account Executive", url: "u1" }, { title: "Customer Success Manager", url: "u2" }, { title: "Backend Engineer", url: "u3" }]);
    expect(hits.map((h) => h.type)).toEqual(["hiring_sales", "hiring_cs"]);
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
    ...Object.values(COLD).flatMap((t) => [t.subject, t.text]), ...FOLLOWUPS, ...Object.values(LINKEDIN_MSG),
    ...Object.values(TRANSACTIONAL).flatMap((t) => [t.subject, t.text]), ...Object.values(ONBOARDING).flat().flatMap((s) => [s.tpl.subject, s.tpl.text]),
  ];
  it("every placeholder is fillable (no leftovers)", () => {
    for (const t of all) expect(fill(t, vars)).not.toMatch(/\{\w+\}/);
  });
  it("LinkedIn messages fit the 300-char limit with realistic vars", () => {
    for (const t of Object.values(LINKEDIN_MSG)) expect(fill(t, { ...vars, reportUrl: "https://tightbucket.com/r/acme-com-abc123?utm_source=outreach" }).length).toBeLessThanOrEqual(300);
  });
  it("variants are stable per seed", () => {
    expect(variantFor("cold_email_v1", 42)).toBe(variantFor("cold_email_v1", 42));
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
