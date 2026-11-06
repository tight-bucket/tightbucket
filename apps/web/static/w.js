/* TightBucket audit widget loader (Leads Pro). Usage on the agency's own site:
   <div data-tightbucket-widget="KEY"></div><script async src="https://<site>/w.js"></script>
   Puts an iframe of <site>/embed/KEY in each div and keeps its height in step with the content.
   No cookies, no tracking: the iframe only says how tall it is. */
(function () {
  var s = document.currentScript;
  var origin = s && s.src ? new URL(s.src).origin : "";
  if (!origin) return;
  function mount(el) {
    if (el.getAttribute("data-tbw-ready")) return;
    var key = el.getAttribute("data-tightbucket-widget") || "";
    if (!/^[A-Za-z0-9_-]{8,40}$/.test(key)) return;
    el.setAttribute("data-tbw-ready", "1");
    var f = document.createElement("iframe");
    f.src = origin + "/embed/" + key + "?p=" + encodeURIComponent(location.origin + location.pathname);
    f.title = "Website check";
    f.setAttribute("scrolling", "no");
    f.style.cssText = "width:100%;max-width:640px;height:470px;border:0;display:block;background:transparent;color-scheme:light";
    el.appendChild(f);
    window.addEventListener("message", function (e) {
      if (e.origin !== origin || e.source !== f.contentWindow || !e.data || e.data.tbw !== "h") return;
      var h = Math.round(Number(e.data.h) || 0);
      if (h > 120 && h < 3000) f.style.height = h + "px";
    });
  }
  function run() {
    var els = document.querySelectorAll("[data-tightbucket-widget]");
    for (var i = 0; i < els.length; i++) mount(els[i]);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", run); else run();
})();
