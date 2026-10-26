// CSV tools (churn-risk scorer, lead-list prioritiser). Files are parsed in the browser and never uploaded.

export function parseCsv(text) {
  const rows = [];
  let row = [], field = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((v) => v !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((v) => v !== "")) rows.push(row);
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, "_"));
  return rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? "").trim()])));
}

export function toCsv(rows) {
  if (!rows.length) return "";
  const cols = Object.keys(rows[0]);
  const esc = (v) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n");
}

const num = (v, d = null) => { const n = parseFloat(String(v ?? "").replace(/[^0-9.-]/g, "")); return Number.isFinite(n) ? n : d; };

/** Churn risk 0–100 from common, easy-to-export columns. Missing columns are skipped (weights renormalised). */
export function churnRisk(row) {
  const parts = [];
  const days = num(row.last_login_days ?? row.days_since_login);
  if (days !== null) parts.push([Math.min(1, days / 30), 0.35, days > 14 ? `inactive ${days}d` : null]);
  const used = num(row.seats_used), paid = num(row.seats_paid);
  if (used !== null && paid) parts.push([1 - Math.min(1, used / paid), 0.2, used / paid < 0.5 ? `${used}/${paid} seats used` : null]);
  const tickets = num(row.tickets_30d ?? row.support_tickets);
  if (tickets !== null) parts.push([Math.min(1, tickets / 6), 0.15, tickets >= 4 ? `${tickets} tickets/30d` : null]);
  const nps = num(row.nps ?? row.csat);
  if (nps !== null) parts.push([nps <= 10 ? 1 - nps / 10 : 0.5, 0.2, nps <= 6 ? `NPS ${nps}` : null]);
  const renewal = num(row.days_to_renewal);
  if (renewal !== null) parts.push([renewal <= 30 ? 1 : renewal <= 90 ? 0.5 : 0, 0.1, renewal <= 30 ? `renews in ${renewal}d` : null]);
  const w = parts.reduce((s, p) => s + p[1], 0);
  const risk = w ? Math.round((100 * parts.reduce((s, p) => s + p[0] * p[1], 0)) / w) : null;
  return { risk, reasons: parts.map((p) => p[2]).filter(Boolean) };
}

const TITLE_WEIGHTS = [[/\b(ceo|founder|owner|president)\b/i, 1], [/\b(vp|vice president|head of|director)\b/i, 0.85], [/\bmanager\b/i, 0.55], [/\b(intern|assistant|student)\b/i, 0.1]];

/** Lead priority 0–100: title seniority, company size fit, ICP keyword match, signal columns. */
export function leadScore(row, opts = {}) {
  const { minEmployees = 10, maxEmployees = 500, keywords = [] } = opts;
  let score = 0, max = 0;
  const title = row.title || row.job_title || "";
  max += 40; score += 40 * (TITLE_WEIGHTS.find(([re]) => re.test(title))?.[1] ?? 0.3);
  const emp = num(row.employees ?? row.company_size);
  if (emp !== null) { max += 25; score += emp >= minEmployees && emp <= maxEmployees ? 25 : emp < minEmployees ? 8 : 12; }
  if (keywords.length) {
    const blob = Object.values(row).join(" ").toLowerCase();
    max += 25; score += 25 * Math.min(1, keywords.filter((k) => blob.includes(k.toLowerCase())).length / Math.max(1, Math.min(3, keywords.length)));
  }
  const signal = (row.hiring ?? row.funded ?? row.signal ?? "").toString().toLowerCase();
  max += 10; if (["yes", "true", "1", "y"].includes(signal) || signal.length > 3) score += 10;
  return Math.round((100 * score) / max);
}

function download(name, text) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  a.download = name; a.click();
}

if (typeof document !== "undefined") {
  const wire = (formId, fn, outName) => {
    const form = document.getElementById(formId);
    if (!form) return;
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const file = form.file.files[0];
      const text = file ? await file.text() : form.paste.value;
      const rows = parseCsv(text);
      const out = fn(rows, form).slice(0, 5000);
      const el = document.getElementById("result");
      if (!out.length) { el.innerHTML = "<p>No rows found — check the header row.</p>"; return; }
      const cols = Object.keys(out[0]).slice(0, 7);
      el.innerHTML = `<p><b>${out.length}</b> rows scored. <button class="btn" id="dl">Download CSV</button></p>
        <div class="table-wrap"><table><tr>${cols.map((c) => `<th>${c}</th>`).join("")}</tr>${out.slice(0, 50).map((r) => `<tr>${cols.map((c) => `<td>${String(r[c] ?? "").replace(/</g, "&lt;")}</td>`).join("")}</tr>`).join("")}</table></div>`;
      document.getElementById("dl").onclick = () => download(outName, toCsv(out));
    });
  };
  wire("churn-form", (rows) => rows.map((r) => { const c = churnRisk(r); return { churn_risk: c.risk ?? "", reasons: c.reasons.join("; "), ...r }; }).sort((a, b) => (b.churn_risk || 0) - (a.churn_risk || 0)), "churn-risk.csv");
  wire("leads-form", (rows, f) => {
    const opts = { minEmployees: num(f.min.value, 10), maxEmployees: num(f.max.value, 500), keywords: f.keywords.value.split(",").map((s) => s.trim()).filter(Boolean) };
    return rows.map((r) => ({ priority: leadScore(r, opts), ...r })).sort((a, b) => b.priority - a.priority);
  }, "prioritised-leads.csv");
}
