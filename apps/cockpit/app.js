// Cockpit SPA (vanilla JS). Owner signs in with a password (+ authenticator code if enabled; session cookie, HttpOnly);
// Cloudflare Access also works. The Worker checks the session on every API call.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const api = async (path, body) => {
  // redirect:"manual": when the Cloudflare Access session expires, Access answers with a redirect to its login page.
  // Following it cross-origin would fail with an opaque "Failed to fetch"; catch it and say what to do instead.
  const init = { redirect: "manual", credentials: "same-origin" };
  const r = await fetch(`/admin/api/${path}`, body ? { ...init, method: "POST", headers: { "content-type": "application/json", "x-requested-with": "tightbucket-cockpit" }, body: JSON.stringify(body) } : init);
  if (r.type === "opaqueredirect" || r.status === 0) throw new Error("Your sign-in expired. Reload the page to sign in again.");
  const d = await r.json().catch(() => null);
  if (r.status === 401 && path !== "login") { showLogin(d && d.error, !!(d && d.totp)); throw Object.assign(new Error("Sign in required"), { silent: true }); }
  if (!r.ok) throw new Error((d && d.error) || `${r.status} ${r.statusText || "error"}`);
  if (d === null) throw new Error("Unexpected response from the server. Reload and try again.");
  return d;
};
let toastTimer;
const toast = (m) => { const t = $("#toast"); t.textContent = m; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 2500); };
const copy = async (text) => {
  try { await navigator.clipboard.writeText(text); toast("Copied"); }
  catch { toast("Copy blocked by the browser. Select the text and copy it by hand."); }
};
window.cockpit = { api, copy, toast };

// ---------- owner sign-in ----------
let signedIn = false;
let deckItems = {};
function showLogin(reason, totp = false) {
  signedIn = false;
  document.body.classList.add("locked");
  $("#who").hidden = true;
  $("#view").innerHTML = `<form class="card login" id="login" autocomplete="on">
    <h1>Sign in</h1><p class="muted small">Owner only. ${totp ? "Use your password and the 6-digit code from your authenticator app." : "Use your owner password."}</p>
    <label>Password<input type="password" name="password" autocomplete="current-password" required minlength="12" autofocus></label>
    ${totp ? `<label>Authenticator code<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" maxlength="7" placeholder="123 456" required></label>` : ""}
    <button class="primary" type="submit">Sign in</button>
    <p class="small stop" id="loginErr" role="alert" ${reason && !/Sign in required/.test(reason) ? "" : "hidden"}>${esc(reason)}</p>
    <p class="muted small">${totp ? "Lost your authenticator? Re-run <code>node scripts/owner-login.mjs --set</code>, which rotates both factors" : "Forgot the password? Re-run <code>node scripts/owner-login.mjs --no-totp --set</code>"} (see docs/OWNER-MANUAL.md).</p></form>`;
}
document.addEventListener("submit", async (ev) => {
  if (ev.target.id !== "login") return;
  ev.preventDefault();
  const f = new FormData(ev.target), btn = ev.target.querySelector("button"), err = $("#loginErr");
  btn.disabled = true; err.hidden = true;
  try {
    await api("login", { password: f.get("password"), code: String(f.get("code") ?? "").replace(/\s/g, "") });
    await boot();
  } catch (e) { err.textContent = e.message; err.hidden = false; const c = ev.target.code || ev.target.password; c.value = ""; c.focus(); }
  finally { btn.disabled = false; }
});
async function boot() {
  try {
    const me = await api("me");
    signedIn = true;
    document.body.classList.remove("locked");
    $("#who").innerHTML = `<span class="muted small">${esc(me.name || me.email)}${me.method === "dev" ? " · dev" : ""}</span>${me.method === "owner-login" ? `<button data-action="logout">Sign out</button>` : ""}`;
    $("#who").hidden = false;
    route();
  } catch (e) { if (!e.silent) $("#view").innerHTML = `<div class="card stop">${esc(e.message)}</div>`; }
}
// Re-check the session when the tab comes back after a while (cookie lifetime 12 h; /me renews it).
let lastSeen = Date.now();
document.addEventListener("visibilitychange", () => { if (!document.hidden && signedIn && Date.now() - lastSeen > 10 * 60_000) boot(); lastSeen = Date.now(); });

const SPRINT = [["", "No sprint"], ["intake", "Intake"], ["scheduled", "Scheduled"], ["in_progress", "In progress"], ["delivered", "Delivered"]];
const views = {
  async clients() {
    const rows = await api("clients");
    if (!rows.length) return `<div class="card"><b>Clients</b><p class="muted small">No workspaces yet. Each Pro, Agency or Fix Sprint purchase creates one automatically and emails the buyer a sign-in link.</p></div>`;
    return `<div class="card"><b>Clients</b> <span class="small muted">(one workspace per buyer, created and handed over at purchase; running sprints first. Changing a sprint's status emails the client.)</span></div>
      ${rows.map((w) => `<div class="card"><div class="row" style="justify-content:space-between"><div><b>${esc(w.name)}</b> <span class="tag">${esc(w.plan)}${w.comped ? " · comped" : ""}${w.status !== "active" ? ` · ${esc(w.status)}` : ""}</span>
        <div class="small muted">${esc(w.owner_name || "")} ${esc(w.owner_email || "(Whop sign-in only)")} · seats ${w.seats_used}${w.invites_pending ? ` + ${w.invites_pending} invited` : ""} · created ${esc((w.created_at || "").slice(0, 10))} · ${w.handed_over_at ? `sign-in email sent ${esc(w.handed_over_at.slice(0, 10))}` : "no sign-in email yet (opened from Whop or /app/)"}</div></div>
        <button data-action="resendWs" data-id="${w.id}">Resend sign-in link</button></div>
        <div class="row"><label class="small" style="width:auto">Fix Sprint <select id="ss${w.id}">${SPRINT.map(([v, l]) => `<option value="${v}"${(w.sprint_status || "") === v ? " selected" : ""}>${l}</option>`).join("")}</select></label></div>
        <textarea id="sn${w.id}" rows="3" placeholder="Notes the client sees in their workspace (links are clickable)">${esc(w.sprint_notes || "")}</textarea>
        <button class="primary" data-action="saveSprint" data-id="${w.id}">Save sprint</button></div>`).join("")}`;
  },
  async mesh() {
    const d = await api("press");
    const ov = d.overrides || {};
    const lr = d.lastRun || {};
    const ctl = d.controls.specs.map((c) => `<label class="small" style="width:auto">${esc(c.label || c.key)}
      <input id="pc_${esc(c.key)}" type="number" min="${c.min ?? ""}" max="${c.max ?? ""}" value="${esc(d.controls.values[c.key])}" style="width:6em"></label>
      <button data-action="pressCtl" data-arg="${esc(c.key)}">Save</button>`).join("<br>");
    // armed = rails whose credentials the last press run found (older runs did not report it)
    const armed = Array.isArray(lr.armed) ? lr.armed : null;
    const state = (o, rail) => o.parked ? `<span class="tag">parked</span>`
      : armed === null ? `<span class="tag wait" title="The next press run reports which accounts exist">on (status after next run)</span>`
      : armed.includes(rail) ? `<span class="tag ok">active</span>`
      : `<span class="tag wait" title="No credentials for this rail at the last run. Add its keys: docs/MESH-SETUP.md">on (waiting for account)</span>`;
    const rails = d.rails.map((r) => { const o = ov[r.rail] || {}; return `<tr><td>${esc(r.rail)}</td><td>${r.per_day}</td><td>${state(o, r.rail)}</td>
      <td><input id="pd_${esc(r.rail)}" type="number" min="0" max="10" placeholder="–" value="${o.per_day ?? ""}" style="width:4em"> <button data-action="pressPerDay" data-arg="${esc(r.rail)}">Set</button></td>
      <td>${o.parked ? `<button data-action="pressPark" data-arg="${esc(r.rail)}" data-id="0">Resume</button>` : `<button data-action="pressPark" data-arg="${esc(r.rail)}" data-id="1">Park</button>`}</td></tr>`; }).join("");
    return `<div class="card"><b>Distribution mesh</b> <span class="small muted">(the press: GitHub Actions 4×/day, Buffer A/B/C + direct rails, company + seller sets. A rail posts only once its keys exist; setup checklist in docs/MESH-SETUP.md)</span>
      <p class="small">${d.configured ? "Press link: <b>on</b> (TB_PRESS_TOKEN set)" : "<b>Press link off:</b> set the TB_PRESS_TOKEN secret on the Worker and in GitHub."}
      ${lr.at ? ` · last run ${esc(String(lr.at).slice(0, 16).replace("T", " "))} UTC, ${esc(lr.value)} author calls` : " · no run reported yet"}</p></div>
      <div class="card"><b>Controls</b><p class="small muted">Autopilot 0 pauses every run (nothing authored or posted). Ceilings cap AI calls per run.</p>${ctl}</div>
      <div class="card"><b>Rail keys</b> <span class="small muted">(encrypted, write-only: values are never shown again. GitHub secrets with the same name take priority.)</span>
        <p class="small">${d.keys.length ? d.keys.map((k) => `<span class="tag">${esc(k.name)}</span>`).join(" ") : "None stored here yet."}</p>
        <div class="row"><input id="pk_name" placeholder="TB_BUFFER_TOKEN_A_CO" style="width:16em"><input id="pk_val" type="password" autocomplete="off" placeholder="value (empty = delete)" style="width:18em">
        <button class="primary" data-action="pressKey">Save key</button></div></div>
      <div class="card"><b>Rails</b><p class="small muted"><b>active</b> = the last press run found this rail's account · <b>on (waiting for account)</b> = switched on, nothing posts until its keys exist</p><table><tr><th>Rail</th><th>Per day</th><th>State</th><th>Override</th><th></th></tr>${rails}</table></div>`;
  },
  async today() {
    const d = await api("today");
    const k = d.kpi || {};
    const due = d.touches.filter((t) => t.status !== "sent").length;
    return `<div class="kpis">
      ${[["Audits 24h", k.audits24h], ["Instant 7d", k.instant7d], ["Members 7d", k.members7d], ["Paying", k.paying], ["Revenue 30d", "$" + ((k.revenue30d_cents || 0) / 100).toFixed(0)], ["Shares 7d", k.shares7d], ["Compares 7d", k.compares7d]]
        .map(([l, v]) => `<div class="card kpi"><span class="muted small">${l}</span><b>${esc(v ?? 0)}</b></div>`).join("")}</div>
      ${d.coldBlocked ? `<div class="card stop"><b>Cold email is on hold:</b> ${esc(d.coldBlocked)}. <a href="#health">Fix in Health →</a></div>` : ""}
      <div class="card"><b>Your ~25 minutes</b><ol>
        <li><a href="#inbox">${d.inbox.length} replies/drafts</a> to review (≈8 min)</li>
        <li><a href="#outreach">${due} LinkedIn actions</a> (≈10 min)</li>
        <li><a href="#community">${d.community.length} community threads</a>: answer 2 or 3 genuinely (≈5 min)</li>
        <li><a href="#content">${d.content.length} content drafts</a>: approve or schedule (≈2 min)</li></ol></div>
      <div class="card"><b>Gates</b>${gatesTable(d.gates)}</div>`;
  },

  async outreach() {
    const d = await api("today");
    return `<p class="muted small">Connect WITHOUT a note (free accounts get ~3 notes/month). After they accept, send the message. Never automate LinkedIn.</p>` +
      d.touches.map((t) => `<div class="card"><div class="row"><span class="tag">${esc(t.status)}</span><b>${esc(t.company || t.domain)}</b>
        <span class="muted small">${esc(t.module)} · score ${esc(t.score)} · variant ${esc(t.variant)}</span></div>
        <div class="row small" style="margin:6px 0"><a class="btn" target="_blank" href="${esc(t.searchUrl)}">Find person ↗</a><a class="btn" target="_blank" href="${esc(t.reportUrl)}">Report ↗</a></div>
        <pre>${esc(t.body)}</pre>
        <div class="row"><input placeholder="First name (fills {firstName})" id="fn${t.id}" style="max-width:220px"><input placeholder="LinkedIn profile URL" id="li${t.id}" style="max-width:320px">
        <button data-action="copyMsg" data-id="${t.id}">Copy message</button></div>
        <span id="t${t.id}" hidden>${esc(t.body)}</span>
        <div class="row" style="margin-top:6px">${["sent", "accepted", "replied", "positive", "skipped"].map((s) => `<button data-action="touch" data-id="${t.id}" data-arg="${s}">${s}</button>`).join("")}</div></div>`).join("") || `<div class="card">Nothing queued. The daily cron builds the queue at 04:00 UTC. <button data-action="buildQueue">Build now</button></div>`;
  },

  // The copy deck. Everything here is already written: pick a prospect, copy, paste, send, tap "Sent".
  async deck() {
    const u = new URLSearchParams(location.hash.split("?")[1] || "");
    const qs = [u.get("module") ? `module=${u.get("module")}` : "", u.get("email") === "1" ? "email=1" : ""].filter(Boolean).join("&");
    const d = await api(`deck${qs ? `?${qs}` : ""}`);
    deckItems = Object.fromEntries(d.items.map((i) => [i.companyId, i]));
    const s = d.summary || {};
    const filters = `<div class="row" style="gap:6px;flex-wrap:wrap">
      <a class="btn${!u.get("email") ? "" : " alt"}" href="#deck">All ${s.deck || 0}</a>
      <a class="btn${u.get("email") === "1" ? "" : " alt"}" href="#deck?email=1">Has an email address</a>
      ${["ecom", "saas", "sales", "agency"].map((m) => `<a class="btn alt" href="#deck?module=${m}">${m}</a>`).join("")}</div>`;
    const head = `<div class="card"><div class="row" style="justify-content:space-between;flex-wrap:wrap">
      <div><b>Copy deck</b> <span class="small muted">${d.items.length} ready to send · ${s.reserve || 0} in the LinkedIn reserve</span>
      <div class="small muted">Copy, paste, send from your own inbox or LinkedIn, then tap Sent. Nothing here is sent or queued by the machine, and tapping Sent stops the automatic lane from ever contacting them.</div>
      <div class="small" style="margin-top:6px;color:#B45309">Findings are measured from the page HTML, so a "not found" on a storefront that renders its buy button in JavaScript can be a false alarm. Open the report and confirm the first finding before you send it.</div></div></div>${filters}</div>`;
    if (!d.items.length) return head + `<div class="card">No prospects ready. The cron audits new companies daily; <button data-action="buildQueue">build the queue now</button> to pull audits forward.</div>`;
    return head + d.items.map((i) => {
      const rows = (i.findings && i.findings.length ? i.findings : i.leak ? [i.leak] : []);
      const leak = rows.length ? `<div class="small" style="margin:4px 0">${rows.map((f, n) => `${n ? '<div class="muted" style="margin-top:4px">' : "<b>"}${esc(f.title)} — ${esc(f.metric)}</div><div class="small muted">Fix: ${esc(f.fix)}</div>`).join("")}</div>${i.otherFindings ? `<div class="small muted">+${i.otherFindings} more in the report</div>` : ""}` : "";
      const mail = i.email ? `<div class="row" style="margin-top:8px;flex-wrap:wrap"><b class="small">Email</b>
          <span class="small muted">to ${esc(i.contact.name || i.contact.email)} ${esc(i.contact.email)}</span></div>
        <pre>${esc(i.email.subject)}\n\n${esc(i.email.body)}</pre>
        <div class="row" style="flex-wrap:wrap"><button class="primary" data-action="deckCopy" data-id="${i.companyId}" data-arg="email">Copy email (subject + body)</button>
        <button data-action="deckCopy" data-id="${i.companyId}" data-arg="body">Copy body only</button>
        <a class="btn alt" target="_blank" href="mailto:${esc(i.email.to)}?subject=${encodeURIComponent(i.email.subject)}&body=${encodeURIComponent(i.email.body)}">Open in mail app</a></div>`
        : `<div class="small muted" style="margin-top:8px">No address on file — use LinkedIn, or add a contact on the Seeds tab.</div>`;
      return `<div class="card"><div class="row" style="justify-content:space-between;flex-wrap:wrap">
          <div><span class="tag">${esc(i.score)}/100</span> <b>${esc(i.company)}</b> <span class="muted small">${esc(i.domain)} · ${esc(i.module)}</span></div>
          <a class="btn alt" target="_blank" href="${esc(i.reportUrl)}">Report ↗</a></div>
        ${leak}${mail}
        <div class="row" style="margin-top:8px;flex-wrap:wrap"><b class="small">LinkedIn</b>
          <a class="btn" target="_blank" href="${esc(i.linkedin.searchUrl)}">Find the person ↗</a>
          <button data-action="deckCopy" data-id="${i.companyId}" data-arg="linkedin">Copy message</button></div>
        <pre>${esc(i.linkedin.body)}</pre>
        <div class="row" style="margin-top:6px;flex-wrap:wrap">${i.email ? `<button class="primary" data-action="deckSent" data-id="${i.companyId}" data-arg="email">Sent by email</button>` : ""}
          <button class="primary" data-action="deckSent" data-id="${i.companyId}" data-arg="linkedin">Sent on LinkedIn</button>
          <button data-action="deckSent" data-id="${i.companyId}" data-arg="skip">Skip</button></div></div>`;
    }).join("");
  },

  async inbox() {
    const rows = await api("inbox");
    return rows.map((t) => {
      const lane = t.mailbox || "gmail";
      return `<div class="card"><div class="row"><span class="tag">${esc(t.intent)}</span><span class="tag">via ${esc(lane)}</span><b>${esc(t.from_email)}</b><span class="muted small">${esc(t.subject)}</span></div>
      <p class="small">${esc(t.snippet)}</p>
      ${t.draft_id ? `<p class="small ok">Draft saved in Gmail. Review and send there, or edit here:</p>` : lane !== "gmail" ? `<p class="small muted">Your reply leaves from the ${esc(lane)} mailbox, in the same thread.</p>` : ""}
      <textarea id="r${t.id}">${esc(t.suggested_reply || "")}</textarea>
      <div class="row" style="margin-top:6px"><button class="primary" data-action="reply" data-id="${t.id}">Send reply</button>${lane === "gmail" ? `<button data-action="mark" data-id="${t.id}" data-arg="sent">Sent in Gmail</button>` : `<button data-action="mark" data-id="${t.id}" data-arg="sent">Answered elsewhere</button>`}<button data-action="mark" data-id="${t.id}" data-arg="skipped">Skip</button>
      ${lane === "gmail" && t.gmail_thread_id ? `<a class="btn" target="_blank" href="https://mail.google.com/mail/u/0/#inbox/${esc(t.gmail_thread_id)}">Open in Gmail ↗</a>` : ""}</div></div>`;
    }).join("") || `<div class="card">Inbox zero.</div>`;
  },

  async community() {
    const d = await api("today");
    return `<p class="muted small">Answer genuinely. Link only if someone asks for a tool and the community allows it.</p>` + d.community.map((c) => `<div class="card"><div class="row"><span class="tag">${esc(c.source)} · ${esc(c.module)}</span><a target="_blank" href="${esc(c.url)}">${esc(c.title)}</a></div>
      ${c.suggested_answer ? `<pre>${esc(c.suggested_answer)}</pre><button data-action="copyPrev">Copy draft</button>` : ""}
      <button data-action="comm" data-id="${c.id}" data-arg="answered">Answered</button><button data-action="comm" data-id="${c.id}" data-arg="skipped">Skip</button></div>`).join("") || `<div class="card">No new threads.</div>`;
  },

  async content() {
    const rows = await api("content");
    return `<div class="card"><b>New post</b><select id="nc"><option>linkedin</option><option>x</option><option>newsletter</option></select><textarea id="nb"></textarea><button class="primary" data-action="newPost">Save draft</button></div>` +
      rows.map((c) => `<div class="card"><div class="row"><span class="tag">${esc(c.channel)} · ${esc(c.status)}</span><span class="muted small">${esc(c.scheduled_for || "")} ${esc(c.error || "")}</span></div>
      <textarea id="c${c.id}">${esc(c.body)}</textarea>
      <div class="row" style="margin-top:6px"><input type="datetime-local" id="s${c.id}" style="max-width:230px">
      <button data-action="sched" data-id="${c.id}">Schedule</button>${c.channel === "linkedin" ? `<button class="primary" data-action="postNow" data-id="${c.id}">Post now</button>` : `<button data-action="copyContent" data-id="${c.id}">Copy</button>`}
      <button data-action="setContent" data-id="${c.id}" data-arg="posted">Mark posted</button><button data-action="setContent" data-id="${c.id}" data-arg="draft">Unschedule</button></div></div>`).join("");
  },

  async gates() {
    const d = await api("gates");
    return `<div class="card">${gatesTable(d.gates)}</div><div class="card"><b>Variants (60d)</b><table><tr><th>Channel</th><th>Variant</th><th>Sent</th><th>Accepted</th><th>Replied</th><th>Positive</th></tr>
      ${d.variants.map((v) => `<tr><td>${esc(v.channel)}</td><td>${esc(v.variant)}</td><td>${v.sent}</td><td>${v.accepted}</td><td>${v.replied}</td><td>${v.positive}</td></tr>`).join("")}</table></div>`;
  },

  async seeds() {
    return `<div class="card"><b>ATS boards</b><p class="muted small">One per line: <code>provider,slug,domain,Company Name</code> (provider = greenhouse | lever | ashby)</p><textarea id="ats"></textarea><button class="primary" data-action="seed" data-arg="ats">Add boards</button></div>
      <div class="card"><b>Companies</b><p class="muted small"><code>domain,audience,Name</code> (audience = ecom | saas | sales | agency)</p><textarea id="companies"></textarea><button class="primary" data-action="seed" data-arg="companies">Add companies</button></div>
      <div class="card"><b>Manual audit</b><div class="row"><input id="au" placeholder="site.com" style="max-width:300px"><select id="am" style="max-width:160px"><option>ecom</option><option selected>saas</option><option>sales</option><option>agency</option></select><button class="primary" data-action="manualAudit">Run</button></div><p id="aout" class="small"></p></div>
      <div class="card"><b>Benchmark pages</b><div id="pages">…</div></div>`;
  },

  async privacy() {
    const d = await api("privacy");
    return `<p class="muted small">Promises on tightbucket.pages.dev/privacy and /bot: bot opt-outs within 2 business days, data deletion within 30 days. Most deletions happen self-serve via the link in every email; use this for requests that arrive by email.</p>
      <div class="card"><b>Bot opt-out</b><p class="small muted">Blocks the domain (and its subdomains) from all future audits and stops planned outreach.</p><div class="row"><input id="bo" placeholder="example.com" style="max-width:300px"><button class="primary" data-action="botOptout">Block domain</button></div>
      <table>${d.botOptouts.map((b) => `<tr><td>${esc(b.domain)}</td><td class="small muted">${esc(b.source)}</td><td class="small">${esc(b.created_at)}</td></tr>`).join("") || "<tr><td class='muted'>None yet.</td></tr>"}</table></div>
      <div class="card"><b>Delete someone's data</b><div class="row"><input id="de" type="email" placeholder="person@company.com" style="max-width:300px"><button class="primary" data-action="deleteData">Delete</button></div>
      <table>${d.deletions.map((x) => `<tr><td class="small">${esc(x.created_at)}</td><td class="small">${x.rows_deleted} records</td></tr>`).join("") || "<tr><td class='muted'>No deletions yet.</td></tr>"}</table></div>`;
  },

  async health() {
    const d = await api("health");
    const s = d.settings;
    const liDays = s.linkedin_expires ? Math.round((new Date(s.linkedin_expires) - Date.now()) / 86400000) : null;
    return `${d.devMode ? `<div class="card stop"><b>DEV_MODE is on.</b> It is forced off on tightbucket.pages.dev, but set DEV_MODE="false" anyway.</div>` : ""}
      <div class="card"><b>Gmail</b>: <span class="${s.google_status === "ok" ? "ok" : "stop"}">${esc(s.google_status || "not connected")}</span> ${esc(s.google_email || "")}
        <a class="btn" href="/admin/api/oauth/google/start">${s.google_status === "ok" ? "Reconnect" : "Connect"} Gmail</a>
        <p class="small">Sent 24h: ${d.email.sent24h}/${d.email.cap} · cold ${d.email.cold24h}</p></div>
      ${lanesCard(d.mail)}
      <div class="card"><b>LinkedIn posting</b>: ${liDays === null ? "not connected" : `<span class="${liDays > 7 ? "ok" : "warn"}">token expires in ${liDays} days</span>`} <a class="btn" href="/admin/api/oauth/linkedin/start">Connect</a></div>
      <div class="card"><b>Kill switches & settings</b>
        <div class="row">${["kill_email", "kill_cold"].map((k) => `<label class="row" style="width:auto"><input type="checkbox" style="width:auto" ${s[k] === "1" ? "checked" : ""} data-setting="${k}"> ${k}</label>`).join("")}</div>
        <label class="small">Postal address (required in marketing emails)<input value="${esc(s.postal_address || "")}" data-setting="postal_address"></label>
        <label class="small">LinkedIn tasks per day<input type="number" value="${esc(s.linkedin_daily_cap || 15)}" data-setting="linkedin_daily_cap"></label></div>
      <div class="card"><b>Cloudflare quota today</b> <span class="small muted">(target ≤ 20% of each free quota; resets 00:00 UTC)</span>
        <table>${(d.quota || []).map((q) => `<tr><td>${esc(q.label)}</td><td>${q.used.toLocaleString()} / ${q.budget.toLocaleString()}</td><td class="${q.pctOfQuota >= 20 ? "stop" : q.pctOfQuota >= 15 ? "warn" : "ok"}">${q.pctOfQuota}% of free</td><td class="small muted">${esc(q.measuredBy)}</td></tr>`).join("")}</table></div>
      <div class="card"><b>Cron</b>: frequent ${esc(s.last_cron_10 || "never")} · daily ${esc(s.last_cron_daily || "never")}</div>
      <div class="card"><b>Store harvest</b>: ${d.harvest && d.harvest.week ? `last store ${esc(d.harvest.last)} UTC · ${esc(d.harvest.day || 0)} audited in 24 h · ${esc(d.harvest.week)} in 7 days (${esc(d.harvest.weekOk || 0)} ok, ${esc(d.harvest.weekInbox || 0)} with a published inbox)` : "no stores audited in the last 7 days (Actions: harvest)"}</div>
      <div class="card"><b>Outbox</b> <span class="small muted">(pending / failed)</span><table>${d.outbox.map((o) => `<tr><td>${esc(o.class)}</td><td>${esc(o.status)}</td><td>${o.n}</td></tr>`).join("")}</table></div>
      <div class="card"><b>Jobs</b><table>${d.jobs.map((o) => `<tr><td>${esc(o.type)}</td><td>${esc(o.status)}</td><td>${o.n}</td></tr>`).join("")}</table></div>
      <div class="card"><b>Recent webhooks</b><table>${d.webhooks.map((w) => `<tr><td>${esc(w.type)}</td><td class="small">${esc(w.received_at)}</td><td class="${w.error ? "stop" : "ok"}">${esc(w.error || (w.processed_at ? "ok" : "pending"))}</td></tr>`).join("")}</table></div>
      <div class="card"><b>Errors</b><table>${d.errors.map((e) => `<tr><td class="small">${esc(e.at)}</td><td>${esc(e.scope)}</td><td class="small">${esc(e.message)}</td></tr>`).join("")}</table></div>`;
  },
};

function lanesCard(mail) {
  if (!mail) return "";
  const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "–");
  const rows = mail.lanes.map((l) => {
    const h = l.health || { sent7d: 0, bounced7d: 0, negative7d: 0, positive7d: 0 };
    const st = l.status === "ok" ? (l.cooldownUntil && new Date(l.cooldownUntil) > new Date() ? `<span class="warn">cooling down</span>` : `<span class="ok">ok</span>`) : `<span class="stop">${esc(l.status)}</span>`;
    const place = l.placement && l.placement.toGmail ? `→Gmail: <span class="${l.placement.toGmail === "inbox" ? "ok" : "stop"}">${esc(l.placement.toGmail)}</span>` : "";
    const btns = l.kind === "smtp" ? `${l.status === "ok" ? `<button data-action="lane" data-id="${esc(l.id)}" data-arg="pause">Pause</button>` : `<button class="primary" data-action="lane" data-id="${esc(l.id)}" data-arg="resume">Resume</button>`}<button data-action="lane" data-id="${esc(l.id)}" data-arg="test">Test</button>` : "";
    return `<tr><td><b>${esc(l.id)}</b><div class="small muted">${esc(l.address || "")}${l.noLinks ? " · link-free" : ""}</div>${l.reason ? `<div class="small stop">${esc(l.reason)}</div>` : ""}</td>
      <td>${st}</td><td>${l.cold24h}/${l.coldCap}<div class="small muted">${l.pendingCold} queued</div></td><td>${l.sent24h}${l.hourly ? `<div class="small muted">${l.sent1h}/${l.hourly} this hour</div>` : ""}</td>
      <td class="small">${h.sent7d} sent · bounce ${pct(h.bounced7d, h.sent7d)} · opt-out ${pct(h.negative7d, h.sent7d)} · positive ${pct(h.positive7d, h.sent7d)} ${place}</td><td>${btns}</td></tr>`;
  }).join("");
  return `<div class="card"><b>Sending lanes</b> <span class="small muted">(cold today / cap · all sent 24h · 7-day reputation; lanes auto-pause on bounces, opt-outs, spam placement or a provider lock)</span>
    ${mail.coldBlocked ? `<p class="stop small">Cold email is on hold: ${esc(mail.coldBlocked)}</p>` : ""}
    <table><tr><th>Lane</th><th>Status</th><th>Cold</th><th>Sent</th><th>Reputation</th><th></th></tr>${rows}</table>
    ${mail.configured ? "" : `<p class="small muted">No extra mailboxes yet. Add one with MAILBOXES in wrangler.toml + two secrets (docs/RUNBOOKS.md → Mailboxes).</p>`}</div>`;
}

function gatesTable(gates) {
  return `<table>${gates.map((g) => `<tr><td>${esc(g.label)}</td><td>${g.value ?? "–"}${typeof g.value === "number" && !["errors", "li_token"].includes(g.id) ? "%" : ""}</td><td class="muted">${esc(g.threshold)}</td><td class="${g.status}">${esc(g.status)}</td><td class="small">${esc(g.action)}</td></tr>`).join("")}</table>`;
}

// Actions: CSP forbids inline handlers, so buttons carry data-action/data-id/data-arg and one listener dispatches.
const actions = {
  async logout() { await api("logout", {}); await api("me").catch(() => {}); toast("Signed out"); }, // the 401 from /me draws the right sign-in form
  deckCopy: async (id, part) => {
    const it = deckItems[id];
    if (!it) return toast("Reload the deck and try again");
    const text = part === "email" ? `${it.email.subject}\n\n${it.email.body}`
      : part === "linkedin" ? it.linkedin.body : it.email.body;
    copy(text);
  },
  deckSent: async (id, channel) => {
    const it = deckItems[id] || {};
    await api("deck/sent", { companyId: Number(id), channel, contactId: it.contact?.id ?? null });
    toast(channel === "skip" ? "Skipped" : "Recorded — removed from the automatic lane");
    route();
  },
  touch: async (id, status) => { await api(`touches/${id}`, { status, contactName: $(`#fn${id}`)?.value || undefined, linkedinUrl: $(`#li${id}`)?.value || undefined }); toast(status); route(); },
  buildQueue: async () => { const r = await api("queue/build", {}); toast(`Queued: ${r.linkedin ?? 0} LinkedIn, ${r.cold ?? 0} email, ${r.auditJobs ?? 0} audits`); route(); },
  reply: async (id) => { await api(`inbox/${id}`, { reply: $(`#r${id}`).value }); toast("Queued"); route(); },
  mark: async (id, status) => { await api(`inbox/${id}`, { status }); route(); },
  lane: async (id, action) => {
    if (action === "test") {
      const to = prompt(`Test ${id}: logs in over SMTP and IMAP. To also send one real test email, enter an address (or leave empty):`, "");
      if (to === null) return;
      const r = await api(`mailboxes/${id}`, { action, sendTo: to || undefined });
      alert(`SMTP: ${r.smtp}\nIMAP: ${r.imap}${r.inbox != null ? ` (${r.inbox} in INBOX)` : ""}${r.sent ? `\nSent: ${r.sent}` : ""}`);
      return;
    }
    if (action === "resume" && !confirm(`Resume ${id}? Check why it was paused first.`)) return;
    await api(`mailboxes/${id}`, { action }); toast(action === "pause" ? "Paused" : "Resumed"); route();
  },
  resendWs: async (id) => { if (!confirm("Email the owner a fresh one-time sign-in link to their workspace?")) return; await api(`clients/${id}`, { resend: true }); toast("Sent"); route(); },
  saveSprint: async (id) => { const r = await api(`clients/${id}`, { sprintStatus: $(`#ss${id}`).value || null, sprintNotes: $(`#sn${id}`).value }); toast(r.changed ? "Saved, client emailed" : "Saved"); route(); },
  pressCtl: async (_id, key) => { await api("press/control", { key, value: Number($(`#pc_${key}`).value) }); toast("Saved"); route(); },
  pressPerDay: async (_id, rail) => { const v = $(`#pd_${rail}`).value.trim(); await api("press/mesh", { rail, per_day: v === "" ? null : Number(v) }); toast("Saved"); route(); },
  pressPark: async (on, rail) => { await api("press/mesh", { rail, parked: on === "1" }); toast(on === "1" ? "Parked" : "Resumed"); route(); },
  pressKey: async () => { const name = $("#pk_name").value.trim(); const value = $("#pk_val").value;
    if (!name) return toast("Key name first"); if (!value && !confirm(`Delete ${name}?`)) return;
    const r = await api("press/key", { name, value }); toast(r.removed ? "Deleted" : "Stored"); route(); },
  comm: async (id, status) => { await api(`community/${id}`, { status }); route(); },
  newPost: async () => { await api("content", { channel: $("#nc").value, body: $("#nb").value }); route(); },
  sched: async (id) => { const v = $(`#s${id}`).value; if (!v) return toast("Pick a time"); await api(`content/${id}`, { body: $(`#c${id}`).value, scheduledFor: new Date(v).toISOString().replace("T", " ").slice(0, 19) }); toast("Scheduled"); route(); },
  postNow: async (id) => { if (!confirm("Post this to LinkedIn now?")) return; await api(`content/${id}`, { body: $(`#c${id}`).value, postNow: true }); toast("Posted"); route(); },
  setContent: async (id, status) => { await api(`content/${id}`, { status }); route(); },
  seed: async (_id, kind) => { const r = await api(`seeds/${kind}`, { lines: $(`#${kind}`).value }); toast(`Added ${r.added}`); },
  manualAudit: async () => {
    $("#aout").textContent = "Running…";
    let r;
    try { r = await api("audit", { url: $("#au").value, module: $("#am").value }); }
    catch (e) { $("#aout").textContent = ""; throw e; }
    $("#aout").innerHTML = `<a target="_blank" rel="noopener" href="${esc(r.url)}">${esc(r.url)}</a> · ${r.score}/100`; },
  pagePub: async (id, status) => { await api(`pages/${id}`, { status }); route(); },
  copyMsg: (id) => copy(($(`#t${id}`)?.textContent || "").replaceAll("{firstName}", ($(`#fn${id}`)?.value || "").trim() || "there")),
  copyPrev: (_id, _a, el) => copy(el.previousElementSibling?.textContent || ""),
  copyContent: (id) => copy($(`#c${id}`)?.value || ""),
  botOptout: async () => { const r = await api("privacy/bot-optout", { domain: $("#bo").value }); toast(`Blocked ${r.domain}`); route(); },
  deleteData: async () => { const e = $("#de").value.trim(); if (!e || !confirm(`Delete all data for ${e}? This can't be undone.`)) return; const r = await api("privacy/delete", { email: e }); toast(`Deleted ${r.rows} records${r.activeMember ? " (active paid member kept)" : ""}`); route(); },
};
document.addEventListener("click", async (ev) => {
  const el = ev.target.closest("[data-action]");
  if (!el || !actions[el.dataset.action]) return;
  ev.preventDefault();
  el.disabled = true;
  try { await actions[el.dataset.action](el.dataset.id, el.dataset.arg, el); } catch (e) { if (!e.silent) toast(e.message); } finally { el.disabled = false; }
});
document.addEventListener("change", async (ev) => {
  const el = ev.target.closest("[data-setting]");
  if (!el) return;
  const value = el.type === "checkbox" ? (el.checked ? "1" : "0") : el.value;
  try { await api("settings", { key: el.dataset.setting, value }); toast("Saved"); }
  catch (e) { toast(e.message); if (el.type === "checkbox") el.checked = !el.checked; } // don't show a state that wasn't saved
});

let routeSeq = 0;
async function route() {
  const seq = ++routeSeq; // fast tab switching: only the latest navigation may paint
  const hash = (location.hash || "#today").slice(1);
  const tab = Object.hasOwn(views, hash) ? hash : "today";
  document.querySelectorAll("#tabs a").forEach((a) => a.classList.toggle("on", a.getAttribute("href") === `#${tab}`));
  try {
    const html = await views[tab]();
    if (seq !== routeSeq) return;
    $("#view").innerHTML = html;
    if (tab === "seeds") {
      const pages = await api("pages");
      if (seq !== routeSeq) return;
      $("#pages").innerHTML = pages.map((p) => `<div class="row"><span class="tag">${esc(p.status)}</span><a target="_blank" href="/p/${esc(p.slug)}">${esc(p.title)}</a><button data-action="pagePub" data-id="${p.id}" data-arg="${p.status === "published" ? "draft" : "published"}">${p.status === "published" ? "Unpublish" : "Publish"}</button></div>`).join("") || "None yet (drafted monthly).";
    }
  } catch (e) { if (seq === routeSeq && !e.silent) $("#view").innerHTML = `<div class="card stop">${esc(e.message)}</div>`; }
}
addEventListener("hashchange", () => { if (signedIn) route(); });
boot();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/admin/sw.js", { scope: "/admin/" }).catch(() => { /* offline shell is optional */ });
