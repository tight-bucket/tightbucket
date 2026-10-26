// @ts-nocheck
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { verifyIdToken, exchangeToken, isFresh, signIdTokenForTest } from "../../integrations/shopify-app/src/session";
import { normalizeUrl } from "../src/lib/util";
import { fetchPage, safeTarget } from "../src/audit/fetchPage";
import { cspFor, assertSameOrigin, isProdHost, secure } from "../src/lib/security";
import { BRAND, band, markInner } from "../src/brand";
import { COLD, FOLLOWUPS, LINKEDIN_MSG } from "../src/outreach";
import { ONBOARDING, TRANSACTIONAL, REPLY_FALLBACK } from "../src/mail/templates";
import { badgeSvg } from "../src/growth/badge";

const env: any = { SITE_URL: "https://tightbucket.com", BRAND_NAME: undefined };
const KEY = "client_123", SECRET = "shpss_secret";
const now = Math.floor(Date.now() / 1000);
const claims = (o = {}) => ({ iss: "https://acme.myshopify.com/admin", dest: "https://acme.myshopify.com", aud: KEY, sub: "42", exp: now + 60, nbf: now - 5, iat: now - 5, jti: "j", sid: "s", ...o });

describe("Shopify session tokens", () => {
  it("accepts a valid ID token and returns the shop", async () => {
    const t = await signIdTokenForTest(claims(), SECRET);
    expect((await verifyIdToken(t, KEY, SECRET)).shop).toBe("acme.myshopify.com");
  });
  it("rejects wrong secret, expiry, audience, nbf and dest/iss mismatch", async () => {
    await expect(verifyIdToken(await signIdTokenForTest(claims(), "other"), KEY, SECRET)).rejects.toThrow(/signature/);
    await expect(verifyIdToken(await signIdTokenForTest(claims({ exp: now - 60 }), SECRET), KEY, SECRET)).rejects.toThrow(/expired/);
    await expect(verifyIdToken(await signIdTokenForTest(claims({ aud: "someone_else" }), SECRET), KEY, SECRET)).rejects.toThrow(/audience/);
    await expect(verifyIdToken(await signIdTokenForTest(claims({ nbf: now + 120 }), SECRET), KEY, SECRET)).rejects.toThrow(/not yet/);
    await expect(verifyIdToken(await signIdTokenForTest(claims({ iss: "https://evil.myshopify.com/admin" }), SECRET), KEY, SECRET)).rejects.toThrow(/mismatch/);
    await expect(verifyIdToken(await signIdTokenForTest(claims({ dest: "https://evil.com", iss: "https://evil.com/admin" }), SECRET), KEY, SECRET)).rejects.toThrow(/mismatch/);
  });
  it("rejects alg confusion and tampered payloads", async () => {
    const t = await signIdTokenForTest(claims(), SECRET);
    const [h, p, s] = t.split(".");
    const none = Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url");
    await expect(verifyIdToken(`${none}.${p}.`, KEY, SECRET)).rejects.toThrow();
    const evil = Buffer.from(JSON.stringify(claims({ dest: "https://other.myshopify.com", iss: "https://other.myshopify.com/admin" }))).toString("base64url");
    await expect(verifyIdToken(`${h}.${evil}.${s}`, KEY, SECRET)).rejects.toThrow(/signature/);
  });
  it("token exchange requests an expiring offline token and records expiry", async () => {
    let sent: URLSearchParams | null = null;
    const fake = async (url: string, init: any) => { sent = init.body; expect(url).toBe("https://acme.myshopify.com/admin/oauth/access_token"); return new Response(JSON.stringify({ access_token: "shpat_x", scope: "read_themes", expires_in: 3600 }), { status: 200 }); };
    const t = await exchangeToken("acme.myshopify.com", "idtok", KEY, SECRET, fake as any);
    expect(sent!.get("expiring")).toBe("1");
    expect(sent!.get("requested_token_type")).toBe("urn:shopify:params:oauth:token-type:offline-access-token");
    expect(sent!.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:token-exchange");
    expect(t.accessToken).toBe("shpat_x");
    expect(isFresh(t.expiresAt)).toBe(true);
    expect(isFresh(new Date(Date.now() + 60_000).toISOString())).toBe(false); // inside the 5-minute safety window
  });
});

describe("SSRF guards", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("normalizeUrl rejects non-public targets", () => {
    for (const bad of ["localhost", "http://127.0.0.1", "http://0x7f.0.0.1", "http://[::1]", "http://example.com:8080", "http://u:p@example.com", "foo.internal", "router.lan", "intranet", "file:///etc/passwd", "gopher://x.com"]) {
      expect(() => normalizeUrl(bad), bad).toThrow();
    }
    expect(normalizeUrl("Example.com/path#x").toString()).toBe("https://example.com/path");
    expect(normalizeUrl("http://example.com:443/").hostname).toBe("example.com");
  });
  it("safeTarget blocks our own domain", () => {
    expect(() => safeTarget(env, "https://tightbucket.com/r/x")).toThrow();
    expect(() => safeTarget(env, "https://www.tightbucket.com")).toThrow();
    expect(safeTarget(env, "/next", "https://shop.com/a").toString()).toBe("https://shop.com/next");
  });
  it("re-validates every redirect hop and caps redirects", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1/admin" } })));
    await expect(fetchPage(env, "https://shop.com")).rejects.toThrow(/public website/);
    let n = 0;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 301, headers: { location: `https://shop.com/${++n}` } })));
    await expect(fetchPage(env, "https://shop.com")).rejects.toThrow(/Too many redirects/);
  });
  it("follows a legitimate redirect and reports the final URL", async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 301, headers: { location: "https://www.shop.com/" } }))
      .mockResolvedValueOnce(new Response("<html><head><title>Shop</title></head><body>hi</body></html>", { status: 200, headers: { "content-type": "text/html" } }));
    vi.stubGlobal("fetch", f);
    const facts = await fetchPage(env, "https://shop.com");
    expect(f.mock.calls[1][0]).toBe("https://www.shop.com/");
    expect(f.mock.calls[0][1].redirect).toBe("manual");
    expect(JSON.stringify(facts)).toContain("www.shop.com");
  });
});

describe("security headers & CSRF", () => {
  it("CSP: no inline scripts; only the Whop app may be framed (by Whop)", () => {
    expect(cspFor("/r/abc")).toContain("frame-ancestors 'none'");
    expect(cspFor("/r/abc")).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(cspFor("/whop/experiences/x")).toContain("https://*.whop.com");
  });
  it("secure() adds headers and DENY framing outside /whop", () => {
    const r = secure(new Response("<p>x</p>", { headers: { "content-type": "text/html" } }), "/r/x");
    expect(r.headers.get("x-frame-options")).toBe("DENY");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    const w = secure(new Response("<p>x</p>", { headers: { "content-type": "text/html" } }), "/whop/");
    expect(w.headers.get("x-frame-options")).toBeNull();
  });
  it("admin writes need same origin + the cockpit header", () => {
    const mk = (h: Record<string, string>) => new Request("https://tightbucket.com/admin/api/settings", { method: "POST", headers: h });
    expect(() => assertSameOrigin(mk({}), env)).toThrow();
    expect(() => assertSameOrigin(mk({ origin: "https://evil.com", "x-requested-with": "tightbucket-cockpit" }), env)).toThrow();
    expect(() => assertSameOrigin(mk({ origin: "https://tightbucket.com", "x-requested-with": "tightbucket-cockpit" }), env)).not.toThrow();
    expect(() => assertSameOrigin(new Request("https://tightbucket.com/admin/api/today"), env)).not.toThrow();
  });
  it("dev bypass host check recognises production hosts", () => {
    expect(isProdHost(new URL("https://tightbucket.com/admin"))).toBe(true);
    expect(isProdHost(new URL("https://x.workers.dev/"))).toBe(true);
    expect(isProdHost(new URL("http://localhost:8787/"))).toBe(false);
  });
});

describe("brand consistency", () => {
  const root = join(__dirname, "../..");
  it("brand/mark.svg is generated from the single mark template the Worker renders", () => {
    const svg = readFileSync(join(root, "brand/mark.svg"), "utf8");
    const geometry = markInner("light").replace(/id="[^"]+"|url\(#[^)]+\)/g, "");
    for (const d of geometry.match(/ d="[^"]+"/g)!) expect(svg).toContain(d.trim());
  });
  it("score bands follow brand.json", () => {
    expect(band(95).label).toBe("Watertight");
    expect(band(75).label).toBe("Tight");
    expect(band(50).label).toBe("Leaky");
    expect(band(10).label).toBe("Pouring out");
    expect(badgeSvg(BRAND.name, 92)).toContain("Watertight 92");
  });
  it("no trace of the old brand anywhere we ship", () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        if (["node_modules", ".wrangler", "dist", "release", ".git", "test"].includes(f)) continue;
        const p = join(dir, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|mjs|js|json|html|css|php|txt|md|toml|svg|sql|yml)$/.test(f) && !f.endsWith(".lock") && f !== "package-lock.json" && !/build-plan/.test(p)) {
          if (/leak ?score|proof[-_ ]engine|yourdomain\.com|leakscore/i.test(readFileSync(p, "utf8"))) hits.push(p.replace(root, ""));
        }
      }
    };
    for (const d of ["worker/src", "worker/migrations", "apps", "integrations", "brand", "scripts", "docs", "checks-oss", ".github"]) walk(join(root, d));
    for (const f of ["README.md", "package.json", "worker/package.json", "worker/wrangler.toml"]) if (/leak ?score|proof[-_ ]engine|yourdomain\.com|leakscore/i.test(readFileSync(join(root, f), "utf8"))) hits.push(f);
    expect(hits).toEqual([]);
  });
  it("customer-facing copy has no em dashes and is signed", () => {
    const all = [...Object.values(TRANSACTIONAL).flatMap((t) => [t.subject, t.text]), ...Object.values(ONBOARDING).flat().flatMap((s) => [s.tpl.subject, s.tpl.text]),
      ...Object.values(COLD).flatMap((t) => [t.subject, t.text]), ...FOLLOWUPS, ...Object.values(LINKEDIN_MSG), ...Object.values(REPLY_FALLBACK)];
    for (const s of all) expect(s, s.slice(0, 40)).not.toContain("—");
    for (const t of Object.values(TRANSACTIONAL)) expect(t.text).toContain("{sig}");
  });
});

import { normDomain } from "../src/lib/privacy";
import { normalizeUrl } from "../src/lib/util";
import { readJson } from "../src/lib/http";
import { cspFor } from "../src/lib/security";

describe("privacy + input hardening", () => {
  it("normDomain folds every way people write a domain to one key", () => {
    for (const d of ["example.com", "https://www.example.com/page?x=1", "HTTP://Example.com:443/", " www.EXAMPLE.com#top "]) expect(normDomain(d)).toBe("example.com");
    expect(normDomain("shop.example.co.uk/path")).toBe("shop.example.co.uk");
  });
  it("normalizeUrl refuses private, loopback, IP-literal and odd-port targets", () => {
    for (const bad of ["localhost", "http://127.0.0.1", "http://10.0.0.5", "http://169.254.169.254/latest", "http://[::1]/", "example.com:8080", "file:///etc/passwd"]) expect(() => normalizeUrl(bad), bad).toThrow();
    expect(normalizeUrl("Example.com/pricing").hostname).toBe("example.com");
  });
  it("readJson enforces the body limit and rejects junk", async () => {
    const big = new Request("https://x/", { method: "POST", body: JSON.stringify({ a: "x".repeat(300_000) }) });
    await expect(readJson(big)).rejects.toMatchObject({ status: 413 });
    await expect(readJson(new Request("https://x/", { method: "POST", body: "{nope" }))).rejects.toMatchObject({ status: 400 });
    expect(await readJson(new Request("https://x/", { method: "POST", body: '{"ok":1}' }))).toEqual({ ok: 1 });
  });
  it("CSP blocks framing everywhere except the Whop view", () => {
    expect(cspFor("/r/acme-com-abc123")).toContain("frame-ancestors 'none'");
    expect(cspFor("/whop/experiences/exp_1")).toMatch(/frame-ancestors 'self' https:\/\/whop\.com/);
    expect(cspFor("/")).not.toContain("unsafe-eval");
  });
});
