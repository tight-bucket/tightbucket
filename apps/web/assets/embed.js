// Inside the widget iframe (/embed/KEY): report our height to the page that embeds us, and stop double submits.
(() => {
  const box = document.getElementById("tbw");
  const send = () => { try { parent.postMessage({ tbw: "h", h: Math.ceil(document.documentElement.scrollHeight) + 2 }, "*"); } catch { /* not framed */ } };
  if (box && "ResizeObserver" in window) new ResizeObserver(send).observe(box);
  addEventListener("load", send);
  send();
  for (const f of document.querySelectorAll("form[data-once]")) {
    f.addEventListener("submit", (e) => {
      const b = f.querySelector("button[type=submit]");
      if (!b) return;
      if (b.disabled) { e.preventDefault(); return; }
      b.disabled = true;
      b.textContent = "Checking... about 20 seconds";
    });
  }
  addEventListener("pageshow", (ev) => { if (ev.persisted) for (const b of document.querySelectorAll("button[disabled]")) { b.disabled = false; b.textContent = "Check my website"; } });
})();
