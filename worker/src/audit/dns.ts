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
