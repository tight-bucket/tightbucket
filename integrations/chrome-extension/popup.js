// TightBucket Chrome extension popup. Talks only to https://tightbucket.pages.dev (host_permissions); no page access beyond the tab URL.
const API = "https://tightbucket.pages.dev";
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const band = (n) => (n >= 90 ? ["Watertight", "#15803D"] : n >= 75 ? ["Tight", "#0F766E"] : n >= 50 ? ["Leaky", "#B45309"] : ["Pouring out", "#B91C1C"]);
const guessModule = (host) => (/shop|store|myshopify/.test(host) ? "ecom" : /agency|studio|digital|creative/.test(host) ? "agency" : "saas");

(async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = tab?.url || "";
  if (!/^https?:\/\//.test(url)) { $("go").disabled = true; $("out").innerHTML = '<p class="err">Open a website first, then click TightBucket.</p>'; return; }
  const host = new URL(url).hostname.replace(/^www\./, "");
  $("host").textContent = host;
  const { modules = {}, apiKey = "" } = await chrome.storage.sync.get(["modules", "apiKey"]);
  $("module").value = modules[host] || guessModule(host);

  $("go").addEventListener("click", async () => {
    const m = $("module").value;
    // storage.sync allows 8 KB per item: keep the most recent 100 hosts so the save never starts failing.
    const next = Object.fromEntries(Object.entries({ ...modules, [host]: m }).filter(([h]) => h !== host).slice(-99).concat([[host, m]]));
    Object.assign(modules, { [host]: m });
    chrome.storage.sync.set({ modules: next }).catch(() => { /* preference only */ });
    $("go").disabled = true; $("go").textContent = "Checking… (about 20s)"; $("out").textContent = "";
    try {
      let res;
      try {
        res = await fetch(apiKey ? `${API}/api/v1/audits` : `${API}/api/audit`, {
          method: "POST",
          headers: { "content-type": "application/json", ...(apiKey ? { "x-api-key": apiKey } : {}) },
          body: JSON.stringify({ url: new URL(url).origin, module: m, source: "chrome" }),
        });
      } catch { throw new Error("Couldn't reach TightBucket. Check your connection and try again."); }
      const d = await res.json().catch(() => ({}));
      if (apiKey && (res.status === 401 || res.status === 403)) throw new Error("Your API key was rejected. Update or clear it in the extension's Options.");
      if (!res.ok) throw new Error(d.error || `Check failed (${res.status})`);
      if (typeof d.score !== "number") throw new Error("Unexpected response. Please try again.");
      const [label, color] = band(d.score);
      const leaks = (Array.isArray(d.findings) ? d.findings : []).filter((f) => !f.pass).slice(0, 3);
      let report = null; // only ever link to our own site
      try { const u = new URL(d.url || (d.slug ? `${API}/r/${d.slug}` : "")); if (u.origin === API) { u.searchParams.set("utm_source", "chrome"); report = u.href; } } catch { report = null; }
      $("out").innerHTML = `<div class="score"><b>${Math.round(d.score)}</b><span class="muted">/100</span><span class="band" style="background:${color}">${label}</span></div>
        <ul>${leaks.map((f) => `<li><span class="x">✗</span><b>${esc(f.title)}</b> <span class="muted">${esc(f.metric)}</span></li>`).join("") || "<li>No major leaks found.</li>"}</ul>
        ${report ? `<a class="cta" href="${esc(report)}" target="_blank" rel="noopener">Full report with fixes →</a>` : ""}`;
    } catch (e) {
      $("out").innerHTML = `<p class="err">${esc(e.message)}</p>`;
    } finally {
      $("go").disabled = false; $("go").textContent = "Check this site";
    }
  });
})();
