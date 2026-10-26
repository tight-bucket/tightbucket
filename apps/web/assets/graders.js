// Browser-side graders: run 100% in the visitor's browser (free to operate, private by default).
// Pure functions are exported for unit tests; DOM wiring runs only in the browser.

const SPAM_WORDS = ["free money", "guarantee", "act now", "risk-free", "100%", "no obligation", "click here", "limited time", "urgent", "winner", "$$$", "cash", "buy now", "amazing", "best price", "once in a lifetime", "increase sales", "double your"];
const CTA_HEAVY = /\b(30|45|60)[- ]?min(ute)?s?\b|\bcall\b.*\b(tomorrow|this week)\b|\bbook (a|some) time\b|\bcalendar\b|\bcalendly\b/i;
const CTA_LIGHT = /\b(worth (a|it)|interested\?|open to|want me to send|mind if i|make sense\?|useful\?|should i send)\b/i;

export function gradeColdEmail(subject, body) {
  subject = String(subject ?? "").trim();
  const text = String(body ?? "").trim();
  const words = text.split(/\s+/).filter(Boolean);
  const sentences = text.split(/[.!?]+\s/).filter((s) => s.trim().length > 0);
  const lower = `${subject || ""} ${text}`.toLowerCase();
  const you = (lower.match(/\byou(r|rs)?\b/g) || []).length;
  const we = (lower.match(/\b(i|we|our|us|my)\b/g) || []).length;
  const links = (text.match(/https?:\/\//g) || []).length;
  const questions = (text.match(/\?/g) || []).length;
  const spam = SPAM_WORDS.filter((w) => lower.includes(w));
  const placeholders = (text.match(/\{\{?\s*\w+\s*\}?\}|\[(first ?name|company)\]/gi) || []).length;
  const avgSentence = sentences.length ? words.length / sentences.length : words.length;
  const checks = [
    { id: "length", label: "Length 50–125 words", pass: words.length >= 50 && words.length <= 125, detail: `${words.length} words` },
    { id: "subject", label: "Subject 1–6 words, no caps-shouting", pass: !!subject && subject.split(/\s+/).length <= 6 && subject !== subject.toUpperCase(), detail: subject ? `${subject.split(/\s+/).length} words` : "missing" },
    { id: "you_focus", label: "More 'you' than 'I/we'", pass: you >= we, detail: `you:${you} vs I/we:${we}` },
    { id: "spam", label: "No spam-trigger phrases", pass: spam.length === 0, detail: spam.join(", ") || "none" },
    { id: "links", label: "At most 1 link", pass: links <= 1, detail: `${links} links` },
    { id: "cta", label: "One low-friction ask", pass: questions >= 1 && questions <= 2 && !CTA_HEAVY.test(text), detail: CTA_HEAVY.test(text) ? "asks for a meeting up front" : CTA_LIGHT.test(text) ? "light ask ✓" : `${questions} questions` },
    { id: "readability", label: "Short sentences (≤20 words avg)", pass: avgSentence <= 20, detail: `${avgSentence.toFixed(0)} words/sentence` },
    { id: "placeholders", label: "No unfilled merge tags", pass: placeholders === 0, detail: placeholders ? `${placeholders} found` : "none" },
  ];
  return { score: Math.round((100 * checks.filter((c) => c.pass).length) / checks.length), checks };
}

export function gradePricingPage(text) {
  text = String(text ?? "");
  const t = text.toLowerCase();
  const prices = new Set((text.match(/[$€£]\s?\d[\d,]*(\.\d+)?/g) || []).map((p) => p.replace(/\s/g, "")));
  const plans = (t.match(/\/\s?(mo|month|user|seat)\b|per (month|user|seat)/g) || []).length;
  const checks = [
    { id: "prices", label: "Prices are public", pass: prices.size > 0, detail: prices.size ? [...prices].slice(0, 5).join(", ") : "no prices found" },
    { id: "plans", label: "2–4 plans (no choice overload)", pass: plans >= 2 && plans <= 4, detail: `${plans} priced plans` },
    { id: "highlight", label: "One plan highlighted", pass: /most popular|recommended|best value|popular/.test(t), detail: "" },
    { id: "annual", label: "Annual option with discount", pass: /annual|yearly|billed annually|save \d+%/.test(t), detail: "" },
    { id: "trial", label: "Free trial / free plan / no card", pass: /free trial|free plan|free forever|no credit card|start free/.test(t), detail: "" },
    { id: "audience", label: "Says who each plan is for", pass: /\bfor (teams|individuals|startups|small|growing|agencies|enterprises|freelancers)\b|best for/.test(t), detail: "" },
    { id: "faq", label: "Pricing FAQ / objection handling", pass: /faq|frequently asked|can i cancel|refund|money.?back/.test(t), detail: "" },
    { id: "enterprise", label: "Enterprise / custom path", pass: /enterprise|custom|contact (sales|us)/.test(t), detail: "" },
  ];
  return { score: Math.round((100 * checks.filter((c) => c.pass).length) / checks.length), checks };
}

export const DEMO_FIELDS = ["First name", "Last name", "Work email", "Company", "Job title", "Phone", "Company size", "Country", "Industry", "Budget", "Timeline", "How did you hear about us", "Message"];
const ENRICHABLE = new Set(["Company size", "Industry", "Country", "Job title", "Company"]);

export function gradeDemoForm({ fields = [], instantBooking = false, responsePromise = false, proofNearForm = false, phoneRequired = false }) {
  const n = fields.length;
  const enrichable = fields.filter((f) => ENRICHABLE.has(f));
  const checks = [
    { id: "count", label: "5 fields or fewer", pass: n <= 5, detail: `${n} fields` },
    { id: "enrich", label: "No fields you could auto-enrich", pass: enrichable.length <= 1, detail: enrichable.join(", ") || "none" },
    { id: "phone", label: "Phone optional", pass: !phoneRequired, detail: phoneRequired ? "required" : "optional/absent" },
    { id: "booking", label: "Instant calendar booking after submit", pass: !!instantBooking, detail: "" },
    { id: "promise", label: "Response-time promise", pass: !!responsePromise, detail: "" },
    { id: "proof", label: "Customer proof beside the form", pass: !!proofNearForm, detail: "" },
  ];
  const remove = fields.filter((f) => ENRICHABLE.has(f) || ["Budget", "Timeline", "How did you hear about us"].includes(f));
  return { score: Math.round((100 * checks.filter((c) => c.pass).length) / checks.length), checks, suggestRemove: remove };
}

// ---------------- DOM wiring ----------------
function renderResult(el, r) {
  el.innerHTML = `<div class="result"><div class="big ${r.score >= 75 ? "good" : r.score >= 50 ? "warn" : "bad"}">${r.score}/100</div>
  <ul class="checks">${r.checks.map((c) => `<li class="${c.pass ? "ok" : "no"}">${c.pass ? "✓" : "✗"} <b>${escapeHtml(c.label)}</b>${c.detail ? ` <span class="muted">— ${escapeHtml(c.detail)}</span>` : ""}</li>`).join("")}</ul>
  ${r.suggestRemove?.length ? `<p><b>Consider removing:</b> ${r.suggestRemove.map(escapeHtml).join(", ")}</p>` : ""}</div>`;
}
const escapeHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

async function aiSuggest(kind, text, out) {
  if (!out) return;
  out.textContent = "Thinking…";
  try {
    const r = await fetch("/api/tools/rewrite", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind, text }) });
    const d = await r.json().catch(() => null);
    out.textContent = (r.ok && d?.suggestion) || d?.error || (r.status === 429 ? "Daily limit reached. Try again tomorrow." : "AI suggestions unavailable right now.");
  } catch { out.textContent = "AI suggestions unavailable right now."; }
}

if (typeof document !== "undefined") {
  const cold = document.getElementById("cold-email-form");
  if (cold) cold.addEventListener("submit", (e) => {
    e.preventDefault();
    renderResult(document.getElementById("result"), gradeColdEmail(cold.subject.value, cold.body.value));
    const box = document.getElementById("ai-box"); if (box) box.hidden = false;
  });
  const pricing = document.getElementById("pricing-form");
  if (pricing) pricing.addEventListener("submit", (e) => {
    e.preventDefault();
    renderResult(document.getElementById("result"), gradePricingPage(pricing.text.value));
    const box = document.getElementById("ai-box"); if (box) box.hidden = false;
  });
  const demo = document.getElementById("demo-form");
  if (demo) {
    const box = document.getElementById("demo-fields");
    box.innerHTML = DEMO_FIELDS.map((f) => `<label class="chk"><input type="checkbox" name="field" value="${f}"> ${f}</label>`).join("");
    demo.addEventListener("submit", (e) => {
      e.preventDefault();
      const fields = [...demo.querySelectorAll("input[name=field]:checked")].map((i) => i.value);
      renderResult(document.getElementById("result"), gradeDemoForm({ fields, instantBooking: demo.booking.checked, responsePromise: demo.promise.checked, proofNearForm: demo.proof.checked, phoneRequired: demo.phone.checked }));
    });
  }
  const ai = document.getElementById("ai-btn");
  if (ai) ai.addEventListener("click", async () => {
    if (ai.disabled) return;
    const kind = ai.dataset.kind;
    const text = kind === "cold_email" ? (cold ? `Subject: ${cold.subject.value}\n\n${cold.body.value}` : "") : pricing?.text.value || "";
    ai.disabled = true; // each click spends one of the visitor's daily AI suggestions
    try { await aiSuggest(kind, text, document.getElementById("ai-out")); } finally { ai.disabled = false; }
  });
}
