import { emailAuth } from "../audit/dns";
import type { DnsFacts } from "../audit/types";

/** Free DMARC/SPF/DKIM checker (tool page /dmarc-checker). Pure grading → unit-testable. */
export function gradeEmailAuth(d: DnsFacts) {
  const items = [
    { k: "SPF", ok: !!d.spf, detail: d.spf ?? "No SPF record", fix: "Add a v=spf1 TXT record listing your senders, ending in ~all or -all." },
    { k: "DMARC", ok: d.dmarcPolicy === "quarantine" || d.dmarcPolicy === "reject", detail: d.dmarc ?? "No DMARC record", fix: d.dmarcPolicy === "none" ? "Move from p=none to p=quarantine once reports look clean." : "Publish _dmarc TXT: v=DMARC1; p=none; rua=mailto:dmarc@yourdomain → then tighten." },
    { k: "DKIM", ok: d.dkimSelectors.length > 0, detail: d.dkimSelectors.length ? `Found: ${d.dkimSelectors.join(", ")}` : "Not found on common selectors (google, selector1/2, k1) — may still exist under a custom selector", fix: "Enable DKIM signing in your email provider and publish the key." },
    { k: "MX", ok: d.mx.length > 0, detail: d.mx.join(", ") || "No MX", fix: "Add MX records so replies and DMARC reports can be received." },
  ];
  const score = items.filter((i) => i.ok).length;
  return { grade: ["F", "D", "C", "B", "A"][score], items };
}

export async function dmarcCheck(domain: string) {
  const d = await emailAuth(domain);
  return { domain, ...gradeEmailAuth(d), raw: d };
}
