const key = document.getElementById("key");
const ok = document.getElementById("ok");
chrome.storage.sync.get(["apiKey"]).then(({ apiKey = "" }) => { key.value = apiKey; });
document.getElementById("save").addEventListener("click", async () => {
  const v = key.value.trim();
  // Same format the server issues (tb_<id>_<24 chars>); empty = use the free audit.
  if (v && !/^tb_\d+_[A-Za-z0-9_-]{24}$/.test(v)) { ok.textContent = "That key doesn't look right. It starts with tb_."; return; }
  try { await chrome.storage.sync.set({ apiKey: v }); ok.textContent = v ? "Saved" : "Cleared. Using the free audit."; }
  catch { ok.textContent = "Couldn't save. Please try again."; }
});
