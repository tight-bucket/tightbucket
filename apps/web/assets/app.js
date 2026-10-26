// Site-wide behaviour: instant audit forms, tool calls, referral capture, share logging.
(() => {
  const qs = new URLSearchParams(location.search);
  const refIn = (qs.get("ref") || "").trim();
  if (/^[A-Za-z0-9_-]{1,64}$/.test(refIn)) try { localStorage.setItem("ref", refIn); } catch {}
  const ref = (() => { try { return localStorage.getItem("ref"); } catch { return null; } })();
  if (ref) document.querySelectorAll("[data-ref]").forEach((el) => { el.textContent = ref; el.closest("[hidden]")?.removeAttribute("hidden"); });

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  // Always parse defensively: a Cloudflare 502/524 or a captive portal returns HTML, not JSON.
  const call = async (url, init) => {
    let r;
    try { r = await fetch(url, init); } catch { throw new Error("Network error. Check your connection and try again."); }
    const d = await r.json().catch(() => null);
    if (!r.ok) throw new Error((d && d.error) || (r.status === 429 ? "Too many checks right now. Try again in a minute." : `The server had a problem (${r.status}). Try again in a minute.`));
    if (!d) throw new Error("Unexpected response. Try again in a minute.");
    return d;
  };
  const arr = (v) => (Array.isArray(v) ? v : []);
  const STEPS = ["Fetching your page…", "Running Google PageSpeed (mobile)…", "Checking DNS & email authentication…", "Reading forms, pricing and CTAs…", "Scoring and writing your report…"];

  document.querySelectorAll("form.audit-form").forEach((form) => {
    const btn = form.querySelector("button"), status = form.querySelector(".status");
    if (!form.url || !btn) return;
    if (qs.get("rescan")) {
      form.url.value = qs.get("rescan").slice(0, 300);
      const m = qs.get("m");
      if (m && form.module && [...(form.module.options || [])].some((o) => o.value === m)) form.module.value = m;
    }
    // Back button after a successful audit restores this page from bfcache with the button still disabled.
    addEventListener("pageshow", (ev) => { if (ev.persisted) { btn.disabled = false; if (status) status.textContent = ""; } });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (btn.disabled) return;
      btn.disabled = true;
      const say = (t) => { if (status) status.textContent = t; };
      let i = 0; say(STEPS[0]);
      const timer = setInterval(() => { i = Math.min(i + 1, STEPS.length - 1); say(STEPS[i]); }, 4500);
      try {
        const d = await call("/api/audit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: form.url.value, module: form.module?.value || form.dataset.module || "", hp: form.hp?.value || "" }) });
        if (!d.slug) throw new Error("Audit failed. Try again.");
        location.href = `/r/${encodeURIComponent(d.slug)}`;
      } catch (err) {
        if (status) status.innerHTML = `<span class="err">${esc(err.message)}</span>`;
        btn.disabled = false;
      } finally { clearInterval(timer); }
    });
  });

  const dmarc = document.getElementById("dmarc-form");
  if (dmarc) dmarc.addEventListener("submit", async (e) => {
    e.preventDefault();
    const out = document.getElementById("result"), btn = dmarc.querySelector("button");
    if (btn?.disabled) return;
    if (btn) btn.disabled = true;
    out.textContent = "Checking DNS…";
    try {
      const d = await call(`/api/tools/dmarc?domain=${encodeURIComponent(dmarc.domain.value.trim())}`);
      const g = String(d.grade || "F");
      out.innerHTML = `<div class="result"><div class="big ${/^[AB]/.test(g) ? "good" : g.startsWith("C") ? "warn" : "bad"}">Grade ${esc(g)}</div>
        <ul class="checks">${arr(d.items).map((x) => `<li class="${x.ok ? "ok" : "no"}">${x.ok ? "✓" : "✗"} <b>${esc(x.k)}</b> <span class="muted">${esc(x.detail)}</span>${x.ok ? "" : `<br><small>${esc(x.fix)}</small>`}</li>`).join("")}</ul>
        <p>Want the full pipeline check (demo form, booking, proof)? <a href="/pipeline-audit?rescan=${encodeURIComponent(d.domain || "")}&m=sales">Run the free Pipeline Leak audit →</a></p></div>`;
    } catch (err) {
      out.innerHTML = `<span class="err">${esc(err.message)}</span>`;
    } finally { if (btn) btn.disabled = false; }
  });

  const speed = document.getElementById("speed-form");
  if (speed) speed.addEventListener("submit", async (e) => {
    e.preventDefault();
    const out = document.getElementById("result"), btn = speed.querySelector("button");
    if (btn?.disabled) return;
    if (btn) btn.disabled = true;
    out.textContent = "Running Google PageSpeed + app scan (≈20s)…";
    try {
      const d = await call(`/api/tools/speed?url=${encodeURIComponent(speed.url.value.trim())}`);
      const p = typeof d.psi?.performance === "number" ? d.psi.performance : null;
      const apps = arr(d.apps), tips = arr(d.tips);
      const psiLink = typeof d.psi?.reportUrl === "string" && d.psi.reportUrl.startsWith("https://") ? d.psi.reportUrl : null;
      out.innerHTML = `<div class="result"><div class="big ${p === null ? "warn" : p >= 50 ? "good" : p >= 30 ? "warn" : "bad"}">${p ?? "–"}/100 mobile</div>
        <p>LCP ${d.psi?.lcpMs ? (d.psi.lcpMs / 1000).toFixed(1) + "s" : "–"} · Platform: ${esc(d.platform || "unknown")} · ${Number(d.thirdPartyScriptCount) || 0} third-party scripts</p>
        <p><b>Apps detected (${apps.length}):</b> ${apps.map(esc).join(", ") || "none"}</p>
        <ul>${tips.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
        ${psiLink ? `<p><a href="${esc(psiLink)}" target="_blank" rel="noopener">Full Google report</a> · ` : "<p>"}<a href="/store-audit?rescan=${encodeURIComponent(speed.url.value.trim())}&m=ecom">Full Store Leak audit →</a></p></div>`;
    } catch (err) {
      out.innerHTML = `<span class="err">${esc(err.message)}</span>`;
    } finally { if (btn) btn.disabled = false; }
  });

  document.addEventListener("click", (e) => {
    const a = e.target.closest("a[href*='linkedin.com/sharing'], a[href*='x.com/intent']");
    if (!a) return;
    const slug = location.pathname.startsWith("/r/") ? location.pathname.split("/")[2] : null;
    if (slug) try { navigator.sendBeacon?.("/api/share", new Blob([JSON.stringify({ slug, channel: a.href.includes("linkedin") ? "linkedin" : "x" })], { type: "application/json" })); } catch { /* analytics only */ }
  });
})();
