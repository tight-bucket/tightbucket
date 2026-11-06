import type { DnsFacts } from "./types";

/** DNS-over-HTTPS (Cloudflare public resolver JSON API). Public data, no auth.
 *  Returns null when the lookup itself failed (network, timeout, SERVFAIL): "we don't know" must never be
 *  reported as "you have no record". NOERROR and NXDOMAIN are real answers and return a (possibly empty) list. */
export async function dohStrict(name: string, type: "TXT" | "MX" | "CNAME"): Promise<string[] | null> {
  try {
    const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`, {
      headers: { accept: "application/dns-json" },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const data: any = await res.json();
    if (data.Status !== 0 && data.Status !== 3) return null;
    // Only answers of the requested type: a CNAME hop in Answer is not a TXT record.
    const want = { TXT: 16, MX: 15, CNAME: 5 }[type];
    return (data.Answer ?? []).filter((a: any) => a.type === undefined || a.type === want)
      .map((a: any) => String(a.data).replace(/^"|"$/g, "").replace(/"\s*"/g, ""));
  } catch {
    return null;
  }
}

export async function doh(name: string, type: "TXT" | "MX" | "CNAME"): Promise<string[]> {
  return (await dohStrict(name, type)) ?? [];
}

/** Second-level labels under a two-letter country code that are public suffixes themselves (co.uk, com.au, co.jp). */
const CC_SLD = /^(co|com|net|org|gov|edu|ac|or|ne|go|gob|nic|ltd|plc|sch|mil|info|biz|gen|firm|ind)$/;
/** Hosts on shared platforms: each subdomain is a different owner, so the host itself is the mail domain. */
const SHARED = new Set(["myshopify.com", "github.io", "netlify.app", "vercel.app", "pages.dev", "workers.dev", "wixsite.com", "webflow.io", "squarespace.com", "blogspot.com", "herokuapp.com"]);
/** The organizational domain a store's mail is sent from (RFC 7489 3.2, without the full public suffix list):
 *  shop.dc.com -> dc.com, www.brand.co.uk -> brand.co.uk. A subdomain store's email is the brand's, and a subdomain
 *  without its own DMARC record inherits the organizational domain's policy, so checking the bare host reported
 *  "no DMARC record" for stores whose brand enforces DMARC (found in the Leads smoke test, 2026-11-06). */
export function orgDomain(host: string): string {
  const l = host.toLowerCase().replace(/\.$/, "").split(".").filter(Boolean);
  if (l.length <= 2) return l.join(".");
  const tld = l[l.length - 1], sld = l[l.length - 2];
  const org = tld.length === 2 && CC_SLD.test(sld) ? l.slice(-3).join(".") : l.slice(-2).join(".");
  return SHARED.has(org) || SHARED.has(l.slice(-2).join(".")) ? l.join(".") : org;
}

const DKIM_SELECTORS = ["google", "selector1", "selector2", "k1"];

export async function emailAuth(domain: string): Promise<DnsFacts> {
  const [root, dmarcTxt, mx, ...dkim] = await Promise.all([
    dohStrict(domain, "TXT"),
    dohStrict(`_dmarc.${domain}`, "TXT"),
    dohStrict(domain, "MX"),
    ...DKIM_SELECTORS.map((s) => doh(`${s}._domainkey.${domain}`, "TXT")),
  ]);
  const failed: NonNullable<DnsFacts["failed"]> = [];
  if (!root) failed.push("spf");
  if (!dmarcTxt) failed.push("dmarc");
  if (!mx) failed.push("mx");
  const spfAll = (root ?? []).filter((t) => t.toLowerCase().startsWith("v=spf1"));
  const dmarcAll = (dmarcTxt ?? []).filter((t) => t.toLowerCase().startsWith("v=dmarc1"));
  const spf = (root ?? []).find((t) => t.toLowerCase().startsWith("v=spf1")) ?? null;
  const dmarc = (dmarcTxt ?? []).find((t) => t.toLowerCase().startsWith("v=dmarc1")) ?? null;
  const policy = dmarc?.match(/;\s*p\s*=\s*(none|quarantine|reject)/i)?.[1]?.toLowerCase() as DnsFacts["dmarcPolicy"] | undefined;
  return {
    mailDomain: domain,
    ...(failed.length ? { failed } : {}),
    ...(dmarcAll.length > 1 ? { dmarcRecords: dmarcAll.length } : {}),
    ...(spfAll.length > 1 ? { spfRecords: spfAll.length } : {}),
    spf,
    dmarc,
    dmarcPolicy: policy ?? null,
    dkimSelectors: DKIM_SELECTORS.filter((_, i) => dkim[i].some((t) => /v=dkim1|k=rsa|p=/i.test(t))),
    mx: (mx ?? []).map((m) => m.split(" ").pop() ?? m).slice(0, 5),
  };
}
