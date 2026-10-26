// TightBucket Chrome extension popup. Talks only to https://tightbucket.com (host_permissions); no page access beyond the tab URL.
const API = "https://tightbucket.com";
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
    chrome.storage.sync.set({ modules: { ...modules, [host]: m } });
    $("go").disabled = true; $("go").textContent = "Checking… (about 20s)"; $("out").textContent = "";
    try {
      const res = await fetch(apiKey ? `${API}/api/v1/audits` : `${API}/api/audit`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(apiKey ? { "x-api-key": apiKey } : {}) },
        body: JSON.stringify({ url: new URL(url).origin, module: m, source: "chrome" }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || `Check failed (${res.status})`);
      const [label, color] = band(d.score);
      const leaks = (d.findings || []).filter((f) => !f.pass).slice(0, 3);
      $("out").innerHTML = `<div class="score"><b>${d.score}</b><span class="muted">/100</span><span class="band" style="background:${color}">${label}</span></div>
        <ul>${leaks.map((f) => `<li><span class="x">✗</span><b>${esc(f.title)}</b> <span class="muted">${esc(f.metric)}</span></li>`).join("") || "<li>No major leaks found.</li>"}</ul>
        <a class="cta" href="${esc(d.url)}?utm_source=chrome" target="_blank">Full report with fixes →</a>`;
    } catch (e) {
      $("out").innerHTML = `<p class="err">${esc(e.message)}</p>`;
    } finally {
      $("go").disabled = false; $("go").textContent = "Check this site";
    }
  });
})();
