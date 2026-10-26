// Report + Worker-page behaviour (loaded on white-label pages too, so no brand-specific code here).
(() => {
  // Disable submit buttons after first submit (prevents double audits/compares).
  document.querySelectorAll("form[data-once]").forEach((f) => f.addEventListener("submit", () => { const b = f.querySelector("button[type=submit]"); if (b) { b.disabled = true; b.textContent = "Working…"; } }));
  // ?print=1 → open the print dialog once the page has rendered.
  if (document.querySelector('meta[name="tb-print"]')) addEventListener("load", () => setTimeout(() => print(), 300));
  // Confirm destructive actions (Whop app: remove monitor, rotate key).
  document.querySelectorAll("form[data-confirm]").forEach((f) => f.addEventListener("submit", (e) => { if (!confirm(f.dataset.confirm)) e.preventDefault(); }));
})();
