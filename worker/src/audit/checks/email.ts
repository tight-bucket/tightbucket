import type { Check } from "../types";

/** Email authentication checks (relevant to anyone who sends sales/marketing email). */
export const emailChecks: Check[] = [
  {
    id: "email.dmarc", title: "DMARC policy", modules: ["sales", "agency", "saas", "ecom"], weight: 10, severity: "high",
    // Three different situations, three different claims (2026-11-06). Only "no record" puts mail at risk today:
    // Gmail/Yahoo (Feb 2024) and Microsoft (May 2025) require a DMARC record, p=none included, from bulk senders.
    // p=none is compliant; it just doesn't stop anyone spoofing the domain. Saying "missing" for it would be false.
    run: ({ dns, domain: host }) => {
      if (!dns || dns.failed?.includes("dmarc")) return null; // a failed lookup is not a missing record
      const domain = dns.mailDomain ?? host;
      const p = dns.dmarcPolicy;
      const ev = `DNS TXT _dmarc.${domain}${dns.dmarc ? `: ${dns.dmarc.slice(0, 120)}` : " not found"}`;
      if ((dns.dmarcRecords ?? 0) > 1) return {
        pass: false, severity: "high", metric: `${dns.dmarcRecords} DMARC records (receivers ignore them all)`,
        evidence: `DNS TXT _dmarc.${domain} returns ${dns.dmarcRecords} v=DMARC1 records. With more than one, receivers apply no DMARC policy (RFC 7489, 6.6.3).`,
        fix: "Delete all but one DMARC record at your DNS host. Keep the strictest one you are ready for (e.g. p=quarantine) and merge any rua= address into it.",
      };
      if (!dns.dmarc) return {
        pass: false, severity: "high", metric: "no DMARC record", evidence: ev,
        fix: "Publish a DMARC record (start with v=DMARC1; p=none; rua=mailto:you@yourdomain), then tighten to quarantine. Gmail, Yahoo and Microsoft require one from bulk senders; without it, campaign mail can be rejected.",
      };
      if (p === "quarantine" || p === "reject") return { pass: true, metric: `p=${p} (enforcing)`, evidence: ev, fix: "" };
      if (p === "none") return {
        pass: false, severity: "low", metric: "p=none (monitoring only, not enforcing)", evidence: ev,
        fix: "Your record meets the Gmail/Yahoo/Microsoft sender rules but doesn't stop anyone sending mail as your domain. After a few weeks of reports, move to p=quarantine, then p=reject.",
      };
      return {
        pass: false, severity: "med", metric: "DMARC record without a valid p= policy", evidence: ev,
        fix: "Your DMARC record has no valid p= tag, so receivers may ignore it. Rewrite it as v=DMARC1; p=none; rua=mailto:you@yourdomain and tighten from there.",
      };
    },
  },
  {
    id: "email.spf", title: "SPF record", modules: ["sales", "agency", "saas", "ecom"], weight: 6, severity: "med",
    run: ({ dns, domain: host }) => {
      if (!dns || dns.failed?.includes("spf")) return null;
      const domain = dns.mailDomain ?? host;
      if ((dns.spfRecords ?? 0) > 1) return {
        pass: false, severity: "high", metric: `${dns.spfRecords} SPF records (invalid)`,
        evidence: `${domain} publishes ${dns.spfRecords} v=spf1 TXT records. More than one makes SPF fail with a permanent error (RFC 7208, 4.5).`,
        fix: "Merge them into one v=spf1 record that lists every service sending as your domain, then delete the extras.",
      };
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
