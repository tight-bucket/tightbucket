// CSV tools (churn-risk scorer, lead-list prioritiser). Files are parsed in the browser and never uploaded.

export function parseCsv(text) {
  text = String(text ?? "").replace(/^\uFEFF/, ""); // Excel's UTF-8 BOM would otherwise corrupt the first header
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
  const head = rows[0].map((h, i) => h.trim().toLowerCase().replace(/\s+/g, "_") || `column_${i + 1}`);
  return rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? "").trim()])));
}

export function toCsv(rows) {
  if (!rows.length) return "";
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const esc = (v) => {
    let s = String(v ?? "");
    // Spreadsheet formula injection: a cell like =HYPERLINK(...) from an untrusted export would execute in Excel/Sheets.
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n");
}

const num = (v, d = null) => { const n = parseFloat(String(v ?? "").replace(/[^0-9.-]/g, "")); return Number.isFinite(n) ? n : d; };

/** Churn risk 0–100 from common, easy-to-export columns. Missing columns are skipped (weights renormalised). */
export function churnRisk(row) {
  const parts = [];
  const days = num(row.last_login_days ?? row.days_since_login);
  if (days !== null) parts.push([Math.min(1, Math.max(0, days) / 30), 0.35, days > 14 ? `inactive ${days}d` : null]);
  const used = num(row.seats_used), paid = num(row.seats_paid);
  if (used !== null && paid && paid > 0) parts.push([1 - Math.min(1, Math.max(0, used) / paid), 0.2, used / paid < 0.5 ? `${used}/${paid} seats used` : null]);
  const tickets = num(row.tickets_30d ?? row.support_tickets);
  if (tickets !== null) parts.push([Math.min(1, Math.max(0, tickets) / 6), 0.15, tickets >= 4 ? `${tickets} tickets/30d` : null]);
  const nps = num(row.nps ?? row.csat);
  if (nps !== null) parts.push([nps >= 0 && nps <= 10 ? 1 - nps / 10 : 0.5, 0.2, nps <= 6 ? `NPS ${nps}` : null]);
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
  const signal = (row.hiring ?? row.funded ?? row.signal ?? "").toString().trim().toLowerCase();
  const NO = ["", "no", "n", "false", "0", "none", "null", "n/a", "na", "-", "unknown"];
  max += 10; if (!NO.includes(signal)) score += 10; // "yes"/"true"/"1" or any free-text signal ("Series A", "hiring SDRs")
  return Math.round((100 * score) / max);
}

function download(name, text) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["\uFEFF", text], { type: "text/csv;charset=utf-8" })); // BOM: Excel opens UTF-8 correctly
  a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
const escHtml = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const MAX_BYTES = 10 * 1024 * 1024;
/** Computed columns first, and they win over any same-named column in the upload. */
const withFirst = (computed, row) => { const o = { ...computed }; for (const [k, v] of Object.entries(row)) if (!(k in computed)) o[k] = v; return o; };

if (typeof document !== "undefined") {
  const wire = (formId, fn, outName) => {
    const form = document.getElementById(formId);
    if (!form) return;
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const el = document.getElementById("result");
      if (!el) return;
      try {
        const file = form.file?.files?.[0];
        if (file && file.size > MAX_BYTES) { el.innerHTML = "<p>That file is over 10 MB. Export fewer columns or split it, then try again.</p>"; return; }
        const text = file ? await file.text() : form.paste?.value || "";
        const total = parseCsv(text);
        const out = fn(total, form).slice(0, 5000);
        if (!out.length) { el.innerHTML = "<p>No rows found. Check that the first line is a header row.</p>"; return; }
        const cols = Object.keys(out[0]).slice(0, 7);
        el.innerHTML = `<p><b>${out.length}</b> rows scored${total.length > out.length ? ` (first 5,000 of ${total.length})` : ""}. <button type="button" class="btn" id="dl">Download CSV</button></p>
          <div class="table-wrap"><table><tr>${cols.map((c) => `<th>${escHtml(c)}</th>`).join("")}</tr>${out.slice(0, 50).map((r) => `<tr>${cols.map((c) => `<td>${escHtml(r[c])}</td>`).join("")}</tr>`).join("")}</table></div>`;
        document.getElementById("dl").onclick = () => download(outName, toCsv(out));
      } catch {
        el.innerHTML = "<p>We couldn't read that file. Save it as CSV (UTF-8) and try again.</p>";
      }
    });
  };
  wire("churn-form", (rows) => rows.map((r) => { const c = churnRisk(r); return withFirst({ churn_risk: c.risk ?? "", reasons: c.reasons.join("; ") }, r); }).sort((a, b) => (Number(b.churn_risk) || 0) - (Number(a.churn_risk) || 0)), "churn-risk.csv");
  wire("leads-form", (rows, f) => {
    const opts = { minEmployees: num(f.min?.value, 10), maxEmployees: num(f.max?.value, 500), keywords: String(f.keywords?.value || "").split(",").map((s) => s.trim()).filter(Boolean) };
    return rows.map((r) => withFirst({ priority: leadScore(r, opts) }, r)).sort((a, b) => b.priority - a.priority);
  }, "prioritised-leads.csv");
}
