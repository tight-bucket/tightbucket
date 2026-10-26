import type { Check } from "../types";
import { findLink, findMatch, mainForm, pages, rawOf, textOf, vendorHit } from "./helpers";

const BOOKING = { "calendly.com": "Calendly", chilipiper: "Chili Piper", "meetings.hubspot.com": "HubSpot Meetings", "savvycal": "SavvyCal", "cal.com": "Cal.com", oncehub: "OnceHub", revenuehero: "RevenueHero", "default.com": "Default", "zcal.co": "zcal" };
const CHAT = { intercom: "Intercom", "js.driftt.com": "Drift", drift: "Drift", "crisp.chat": "Crisp", "tawk.to": "tawk.to", livechatinc: "LiveChat", "qualified.com": "Qualified", "zdassets.com": "Zendesk", "js.usemessages.com": "HubSpot Chat", "tidio": "Tidio" };

export const salesChecks: Check[] = [
  {
    id: "sales.demo_path", title: "Obvious 'Book a demo' path", modules: ["sales"], weight: 8, severity: "high",
    run: (ctx) => {
      const l = findLink([ctx.page], /(book|request|get|schedule|see)( a| your)? (demo|call)|talk to (sales|us|an expert)|contact sales/i);
      return { pass: !!l, metric: l ? `"${l.text}"` : "none found on homepage", evidence: "Homepage navigation and buttons.", fix: "Put a 'Book a demo' button in the top-right nav and the hero." };
    },
  },
  {
    id: "sales.demo_form_length", title: "Demo form length", modules: ["sales"], weight: 10, severity: "high",
    run: (ctx) => {
      const p = ctx.sub.demo ?? ctx.sub.contact;
      const f = mainForm(p);
      if (!p || !f) return null;
      const n = f.fields.length;
      return {
        pass: n <= 5, severity: n > 8 ? "high" : "med", metric: `${n} fields`,
        evidence: `${p.finalUrl}: ${f.fields.map((x) => x.name || x.type).slice(0, 12).join(", ")}`,
        fix: "Cut to name, work email, company (+1 qualifying question). Enrich the rest automatically — every extra field costs demo requests.",
      };
    },
  },
  {
    id: "sales.instant_booking", title: "Instant meeting booking after form", modules: ["sales"], weight: 8, severity: "high",
    run: (ctx) => {
      const found = vendorHit(rawOf(pages(ctx, ["demo", "contact"])), BOOKING);
      return { pass: found.length > 0, metric: found.length ? found.join(", ") : "not detected", evidence: "Looked for scheduler embeds on homepage + demo/contact page.", fix: "Route qualified form fills straight to a calendar (Calendly/Chili Piper/HubSpot Meetings). Speed-to-meeting beats speed-to-lead." };
    },
  },
  {
    id: "sales.live_chat", title: "Live chat / conversational capture", modules: ["sales"], weight: 4, severity: "low",
    run: (ctx) => {
      const found = vendorHit(rawOf(pages(ctx, ["demo", "contact"])), CHAT);
      return { pass: found.length > 0, metric: found.length ? found.join(", ") : "not detected", evidence: "Script markers for common chat tools.", fix: "Add chat on pricing/demo pages only, routed to a human during business hours." };
    },
  },
  {
    id: "sales.response_promise", title: "Response-time promise", modules: ["sales"], weight: 3, severity: "low",
    run: (ctx) => {
      const hit = findMatch(textOf(pages(ctx, ["demo", "contact"])), /within (\d+|one|two|24) (minutes?|hours?|business days?)|same[- ]day|instantly/);
      return { pass: !!hit, metric: hit ? "stated" : "not stated", evidence: hit ?? "No response-time expectation near the form.", fix: "Tell prospects exactly when they'll hear back ('We reply within 1 business hour')." };
    },
  },
  {
    id: "sales.proof_near_cta", title: "Customer proof on demo page", modules: ["sales"], weight: 4, severity: "med",
    run: (ctx) => {
      const p = ctx.sub.demo ?? ctx.sub.contact;
      if (!p) return null;
      const hit = findMatch(p.text.toLowerCase(), /trusted by|customers|case stud|testimonial|g2|capterra|\d+(,\d{3})*\+? (companies|teams|customers)/);
      return { pass: !!hit, metric: hit ? "present" : "missing", evidence: hit ?? `On ${p.finalUrl}`, fix: "Add logos + one short quote beside the demo form to reduce last-second drop-off." };
    },
  },
];
