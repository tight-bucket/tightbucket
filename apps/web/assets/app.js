// Site-wide behaviour: instant audit forms, tool calls, referral capture, share logging.
(() => {
  const qs = new URLSearchParams(location.search);
  if (qs.get("ref")) try { localStorage.setItem("ref", qs.get("ref")); } catch {}
  const ref = (() => { try { return localStorage.getItem("ref"); } catch { return null; } })();
  if (ref) document.querySelectorAll("[data-ref]").forEach((el) => { el.textContent = ref; el.closest("[hidden]")?.removeAttribute("hidden"); });

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const STEPS = ["Fetching your page…", "Running Google PageSpeed (mobile)…", "Checking DNS & email authentication…", "Reading forms, pricing and CTAs…", "Scoring and writing your report…"];

  document.querySelectorAll("form.audit-form").forEach((form) => {
    if (qs.get("rescan")) { form.url.value = qs.get("rescan"); if (qs.get("m") && form.module) form.module.value = qs.get("m"); }
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = form.querySelector("button"), status = form.querySelector(".status");
      btn.disabled = true;
      let i = 0; status.textContent = STEPS[0];
      const timer = setInterval(() => { i = Math.min(i + 1, STEPS.length - 1); status.textContent = STEPS[i]; }, 4500);
      try {
        const r = await fetch("/api/audit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: form.url.value, module: form.module.value, hp: form.hp?.value || "" }) });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || "Audit failed");
        location.href = `/r/${d.slug}`;
      } catch (err) {
        status.innerHTML = `<span class="err">${esc(err.message)}</span>`;
        btn.disabled = false;
      } finally { clearInterval(timer); }
    });
  });

  const dmarc = document.getElementById("dmarc-form");
  if (dmarc) dmarc.addEventListener("submit", async (e) => {
    e.preventDefault();
    const out = document.getElementById("result");
    out.textContent = "Checking DNS…";
    const r = await fetch(`/api/tools/dmarc?domain=${encodeURIComponent(dmarc.domain.value)}`);
    const d = await r.json();
    if (!r.ok) { out.innerHTML = `<span class="err">${esc(d.error)}</span>`; return; }
    out.innerHTML = `<div class="result"><div class="big ${d.grade <= "B" ? "good" : d.grade === "C" ? "warn" : "bad"}">Grade ${d.grade}</div>
      <ul class="checks">${d.items.map((x) => `<li class="${x.ok ? "ok" : "no"}">${x.ok ? "✓" : "✗"} <b>${x.k}</b> <span class="muted">${esc(x.detail)}</span>${x.ok ? "" : `<br><small>${esc(x.fix)}</small>`}</li>`).join("")}</ul>
      <p>Want the full pipeline check (demo form, booking, proof)? <a href="/pipeline-audit?rescan=${encodeURIComponent(d.domain)}&m=sales">Run the free Pipeline Leak audit →</a></p></div>`;
  });

  const speed = document.getElementById("speed-form");
  if (speed) speed.addEventListener("submit", async (e) => {
    e.preventDefault();
    const out = document.getElementById("result");
    out.textContent = "Running Google PageSpeed + app scan (≈20s)…";
    const r = await fetch(`/api/tools/speed?url=${encodeURIComponent(speed.url.value)}`);
    const d = await r.json();
    if (!r.ok) { out.innerHTML = `<span class="err">${esc(d.error)}</span>`; return; }
    const p = d.psi?.performance;
    out.innerHTML = `<div class="result"><div class="big ${p >= 50 ? "good" : p >= 30 ? "warn" : "bad"}">${p ?? "–"}/100 mobile</div>
      <p>LCP ${d.psi?.lcpMs ? (d.psi.lcpMs / 1000).toFixed(1) + "s" : "–"} · Platform: ${esc(d.platform || "unknown")} · ${d.thirdPartyScriptCount} third-party scripts</p>
      <p><b>Apps detected (${d.apps.length}):</b> ${d.apps.map(esc).join(", ") || "none"}</p>
      <ul>${d.tips.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
      ${d.psi?.reportUrl ? `<p><a href="${esc(d.psi.reportUrl)}" target="_blank" rel="noopener">Full Google report</a> · ` : "<p>"}<a href="/store-audit?rescan=${encodeURIComponent(speed.url.value)}&m=ecom">Full Store Leak audit →</a></p></div>`;
  });

  document.addEventListener("click", (e) => {
    const a = e.target.closest("a[href*='linkedin.com/sharing'], a[href*='x.com/intent']");
    if (!a) return;
    const slug = location.pathname.startsWith("/r/") ? location.pathname.split("/")[2] : null;
    if (slug) navigator.sendBeacon?.("/api/share", new Blob([JSON.stringify({ slug, channel: a.href.includes("linkedin") ? "linkedin" : "x" })], { type: "application/json" }));
  });
})();
