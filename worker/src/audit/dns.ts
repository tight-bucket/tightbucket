import type { DnsFacts } from "./types";

/** DNS-over-HTTPS (Cloudflare public resolver JSON API). Public data, no auth. */
export async function doh(name: string, type: "TXT" | "MX" | "CNAME"): Promise<string[]> {
  try {
    const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`, {
      headers: { accept: "application/dns-json" },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return [];
    const data: any = await res.json();
    return (data.Answer ?? []).map((a: any) => String(a.data).replace(/^"|"$/g, "").replace(/"\s*"/g, ""));
  } catch {
    return [];
  }
}

const DKIM_SELECTORS = ["google", "selector1", "selector2", "k1"];

export async function emailAuth(domain: string): Promise<DnsFacts> {
  const [root, dmarcTxt, mx, ...dkim] = await Promise.all([
    doh(domain, "TXT"),
    doh(`_dmarc.${domain}`, "TXT"),
    doh(domain, "MX"),
    ...DKIM_SELECTORS.map((s) => doh(`${s}._domainkey.${domain}`, "TXT")),
  ]);
  const spf = root.find((t) => t.toLowerCase().startsWith("v=spf1")) ?? null;
  const dmarc = dmarcTxt.find((t) => t.toLowerCase().startsWith("v=dmarc1")) ?? null;
  const policy = dmarc?.match(/;\s*p\s*=\s*(none|quarantine|reject)/i)?.[1]?.toLowerCase() as DnsFacts["dmarcPolicy"] | undefined;
  return {
    spf,
    dmarc,
    dmarcPolicy: policy ?? null,
    dkimSelectors: DKIM_SELECTORS.filter((_, i) => dkim[i].some((t) => /v=dkim1|k=rsa|p=/i.test(t))),
    mx: mx.map((m) => m.split(" ").pop() ?? m).slice(0, 5),
  };
}
