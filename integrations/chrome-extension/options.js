const key = document.getElementById("key");
chrome.storage.sync.get(["apiKey"]).then(({ apiKey = "" }) => { key.value = apiKey; });
document.getElementById("save").addEventListener("click", async () => {
  await chrome.storage.sync.set({ apiKey: key.value.trim() });
  document.getElementById("ok").textContent = "Saved";
});
