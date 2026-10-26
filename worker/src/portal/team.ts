import { escapeHtml } from "../lib/util";
import { SPRINT_LABEL, SPRINT_STEPS, type Role, type TeamView, type Workspace, type WorkspaceRow } from "./workspaces";

/** HTML for the workspace parts of the portal dashboard (pure: data in, markup out). */

const h2 = (t: string, sub = "") => `<h2 style="margin:0 0 4px;font-size:20px">${t}</h2>${sub ? `<p class="small muted" style="margin:0 0 12px">${sub}</p>` : ""}`;
const day = (s: string | null) => escapeHtml((s || "").slice(0, 10));

export const TEAM_STYLE = `<style>
.tbw-row{display:flex;justify-content:space-between;gap:12px;align-items:center;flex-wrap:wrap;padding:10px 0;border-top:1px solid var(--line)}
.tbw-row:first-of-type{border-top:0}.tbw-row form{margin:0}.tbw-tag{display:inline-block;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;padding:3px 8px;border-radius:99px;background:var(--tint);color:var(--brand)}
.tbw-tag.pending{background:#FEF3C7;color:#92400E}.tbw-steps{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin:10px 0 14px;padding:0;list-style:none}
.tbw-steps li{font-size:13px;font-weight:700;text-align:center;padding:8px 4px;border-radius:8px;background:#F1F5F9;color:var(--muted)}
.tbw-steps li.done{background:var(--tint);color:var(--brand)}.tbw-steps li.now{background:var(--brand);color:#fff}
.tbw-notes{white-space:pre-wrap;margin:0;font-size:14px;background:#F8FAFC;border:1px solid var(--line);border-radius:10px;padding:12px}
.tbw-pick{display:grid;gap:10px}.tbw-pick a{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:14px 16px;border:1px solid var(--line);border-radius:12px;text-decoration:none;color:var(--ink);font-weight:700}
.tbw-pick a:hover{border-color:var(--brand)}
</style>`;

/** Plain-text notes with https links made clickable (everything escaped first). */
export function linkify(text: string): string {
  return escapeHtml(text).replace(/https:\/\/[^\s<>"']+[^\s<>"'.,;:!?)]/g, (u) => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`);
}

export function sprintCard(ws: Pick<Workspace, "sprint_status" | "sprint_notes" | "sprint_updated_at">): string {
  if (!ws.sprint_status) return "";
  const at = SPRINT_STEPS.indexOf(ws.sprint_status);
  return `<div class="card" id="sprint">${h2("Fix Sprint", `Status updated ${day(ws.sprint_updated_at)}. We email you whenever it moves on.`)}
<ol class="tbw-steps">${SPRINT_STEPS.map((s, i) => `<li class="${i < at ? "done" : i === at ? "now" : ""}">${SPRINT_LABEL[s]}</li>`).join("")}</ol>
${ws.sprint_notes ? `<p class="tbw-notes">${linkify(ws.sprint_notes)}</p>` : `<p class="small muted" style="margin:0">${ws.sprint_status === "intake" ? "Reply to the intake email with your site, access and any deadline, and we'll confirm the scope within 1 business day." : "Notes from the team will appear here."}</p>`}</div>`;
}

export function teamCard(o: { ws: WorkspaceRow; team: TeamView; viewerId: number; action: (a: string) => string; hidden: string }): string {
  const { ws, team, viewerId, action, hidden } = o;
  const owner = ws.role === "owner";
  const who = (email: string | null, name: string | null) => `<b>${escapeHtml(name || email || "Former member")}</b>${name && email ? ` <span class="small muted">${escapeHtml(email)}</span>` : ""}`;
  const members = team.members.map((m) => `<div class="tbw-row"><div>${who(m.email, m.name)} ${m.role === "owner" ? `<span class="tbw-tag">Owner</span>` : ""}${m.member_id === viewerId ? ` <span class="small muted">(you)</span>` : ""}<br><span class="small muted">joined ${day(m.created_at)}</span></div>
${owner && m.role !== "owner" ? `<form method="post" action="${action("team/remove")}" data-confirm="Remove ${escapeHtml(m.email || m.name || "this person")} from the workspace?">${hidden}<input type="hidden" name="id" value="${m.member_id}"><button class="btn alt sm" type="submit">Remove</button></form>` : ""}
${!owner && m.member_id === viewerId ? `<form method="post" action="${action("team/leave")}" data-confirm="Leave ${escapeHtml(ws.name)}? You'll need a new invite to come back.">${hidden}<button class="btn alt sm" type="submit">Leave</button></form>` : ""}</div>`).join("");
  const invites = team.invites.map((i) => `<div class="tbw-row"><div><b>${escapeHtml(i.email)}</b> <span class="tbw-tag pending">Invited</span><br><span class="small muted">sent ${day(i.created_at)}, valid 7 days</span></div>
${owner ? `<div class="row-gap"><form method="post" action="${action("team/invite")}">${hidden}<input type="hidden" name="email" value="${escapeHtml(i.email)}"><button class="btn alt sm" type="submit">Resend</button></form><form method="post" action="${action("team/revoke")}">${hidden}<input type="hidden" name="id" value="${i.id}"><button class="btn alt sm" type="submit">Withdraw</button></form></div>` : ""}</div>`).join("");
  const full = team.used >= team.limit;
  const inviteForm = owner && team.active
    ? full ? `<p class="small muted" style="margin:12px 0 0">All ${team.limit} seats are taken. Remove someone or withdraw an invite to add another person.</p>`
      : `<form method="post" action="${action("team/invite")}" class="row-gap" style="margin-top:12px" data-once>${hidden}<input type="email" name="email" placeholder="teammate@company.com" required maxlength="254" aria-label="Teammate's email" style="flex:2;min-width:200px"><button class="btn" type="submit">Send invite</button></form>`
    : "";
  const paused = !team.active ? `<p class="small" style="margin:0 0 10px;color:var(--leak)">${owner ? "Your plan has ended, so teammates can't open this workspace until you renew on Whop. Your data is kept." : "This workspace is paused."}</p>` : "";
  const rename = owner ? `<details style="margin-top:14px"><summary class="small">Rename workspace</summary><form method="post" action="${action("workspace/rename")}" class="row-gap" style="margin-top:8px">${hidden}<input name="name" value="${escapeHtml(ws.name)}" required minlength="2" maxlength="60" aria-label="Workspace name" style="flex:1;min-width:200px"><button class="btn alt sm" type="submit">Save</button></form></details>` : "";
  return `<div class="card" id="team">${h2(`Team · ${escapeHtml(ws.name)}`, `${team.used} of ${team.limit} seat${team.limit === 1 ? "" : "s"} used. ${owner ? "Teammates can run audits, manage sites and export reports. Billing, branding and the API key stay with you." : "Run audits, manage sites and export reports for the whole team."}`)}
${paused}${members}${invites}${inviteForm}${rename}</div>`;
}

export function pickerBody(list: WorkspaceRow[], personal: boolean): string {
  const roleLabel = (r: Role) => (r === "owner" ? "Owner" : "Member");
  return `${TEAM_STYLE}<div class="card tbp-auth" style="max-width:560px"><h1>Choose a workspace</h1>
<div class="tbw-pick">${list.map((w) => `<a href="/app/w/${escapeHtml(w.slug)}/"><span>${escapeHtml(w.name)}</span><span class="tbw-tag">${roleLabel(w.role)}</span></a>`).join("")}
${personal ? `<a href="/app/?personal=1"><span>Personal dashboard</span><span class="small muted">Free plan</span></a>` : ""}</div></div>`;
}
