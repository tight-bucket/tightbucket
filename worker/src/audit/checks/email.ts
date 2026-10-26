import type { Check } from "../types";

/** Email authentication checks (relevant to anyone who sends sales/marketing email). */
export const emailChecks: Check[] = [
  {
    id: "email.dmarc", title: "DMARC policy", modules: ["sales", "agency", "saas", "ecom"], weight: 10, severity: "high",
    run: ({ dns, domain }) => {
      if (!dns) return null;
      const p = dns.dmarcPolicy;
      return {
        pass: p === "quarantine" || p === "reject",
        severity: p ? "med" : "high",
        metric: dns.dmarc ? `p=${p ?? "?"}` : "no DMARC record",
        evidence: `DNS TXT _dmarc.${domain}${dns.dmarc ? `: ${dns.dmarc.slice(0, 120)}` : " not found"}`,
        fix: p === "none"
          ? "You're monitoring but not enforcing. After checking reports, move to p=quarantine, then p=reject."
          : "Publish a DMARC record (start with v=DMARC1; p=none; rua=mailto:you@yourdomain) then tighten to quarantine. Gmail/Yahoo require DMARC for bulk senders.",
      };
    },
  },
  {
    id: "email.spf", title: "SPF record", modules: ["sales", "agency", "saas", "ecom"], weight: 6, severity: "med",
    run: ({ dns, domain }) => {
      if (!dns) return null;
      const lookups = dns.spf ? (dns.spf.match(/\b(include:|a\b|mx\b|ptr\b|exists:|redirect=)/gi) ?? []).length : 0;
      return {
        pass: !!dns.spf && lookups <= 10,
        metric: dns.spf ? `present (${lookups} lookups)` : "missing",
        evidence: dns.spf ? `${domain} TXT: ${dns.spf.slice(0, 140)}` : `No v=spf1 TXT on ${domain}`,
        fix: dns.spf ? "Keep SPF under 10 DNS lookups — flatten or remove unused includes." : "Add an SPF TXT record listing every service that sends as your domain.",
      };
    },
  },
  {
    id: "email.dkim", title: "DKIM signing (common selectors)", modules: ["sales", "agency"], weight: 4, severity: "med",
    run: ({ dns }) => {
      if (!dns || dns.dkimSelectors.length === 0) return null; // can't prove absence: selectors are arbitrary
      return { pass: true, metric: `selectors: ${dns.dkimSelectors.join(", ")}`, evidence: "Found DKIM keys on common selectors.", fix: "" };
    },
  },
];
