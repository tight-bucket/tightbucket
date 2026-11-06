// Report + Worker-page behaviour (loaded on white-label pages too, so no brand-specific code here).
(() => {
  // One submit handler: confirm destructive actions first (remove monitor, sign out everywhere), then disable the
  // submit button of data-once forms (prevents double audits/compares). A cancelled confirm leaves the button alone.
  document.querySelectorAll("form[data-once], form[data-confirm]").forEach((f) => f.addEventListener("submit", (e) => {
    if (f.dataset.confirm && !confirm(f.dataset.confirm)) { e.preventDefault(); return; }
    if (!f.hasAttribute("data-once")) return;
    const b = f.querySelector("button[type=submit]");
    if (b) { b.dataset.label = b.dataset.label || b.textContent; b.disabled = true; b.textContent = "Working…"; }
  }));
  // Back/forward cache restores the page with buttons still disabled: re-enable them.
  addEventListener("pageshow", (e) => {
    if (!e.persisted) return;
    document.querySelectorAll("form[data-once] button[type=submit][disabled]").forEach((b) => { b.disabled = false; if (b.dataset.label) b.textContent = b.dataset.label; });
  });
  // [data-copy="id"] → copy that field's text (Leads openers).
  document.addEventListener("click", (ev) => {
    const b = ev.target.closest && ev.target.closest("[data-copy]");
    const t = b && document.getElementById(b.getAttribute("data-copy"));
    if (!t || !navigator.clipboard) return;
    navigator.clipboard.writeText(t.value || t.textContent || "").then(() => { b.textContent = "Copied"; setTimeout(() => { b.textContent = "Copy"; }, 1500); });
  });
  // ?print=1 → open the print dialog once the page has rendered.
  if (document.querySelector('meta[name="tb-print"]')) addEventListener("load", () => setTimeout(() => print(), 300));
})();
