import type { Env } from "../env";
import { all, first, run } from "../lib/db";
import { HttpError } from "../lib/http";
import { signToken } from "../lib/crypto";
import { bumpUsage, getUsage } from "../lib/usage";
import { sendTransactional } from "../mail/sequences";
import { isOptedOut } from "../mail/outbox";
import type { Member } from "../whop/entitlements";
import { claimMemberShell } from "./tenants";

/** Tenant workspaces (migration 0009).
 *
 *  Every Pro / Agency / Fix Sprint buyer gets ONE workspace, created by the Whop webhook at purchase (and lazily on
 *  first visit if a webhook was missed) and handed over by email with a one-time sign-in link, plus an "Open your
 *  workspace" button inside the Whop app. The workspace's data is the owner's member account: sites, monitors,
 *  reports, branding, API key and audit quota. Isolation is therefore the same as between members today; teammates
 *  (invited by email, seats by plan) act on the owner's account with a narrower role.
 *
 *  Roles: owner = everything (team, branding, API key, referral, billing link); member = audits, sites, reports, CSV.
 *  A workspace is open to teammates while the owner's plan is live (or comped), or while a Fix Sprint is running
 *  (and for 30 days after it's delivered). The owner can always open it. */

export type Role = "owner" | "member";
export interface Workspace {
  id: number; slug: string; name: string; owner_member_id: number;
  sprint_status: SprintStatus | null; sprint_notes: string | null; sprint_updated_at: string | null;
  handed_over_at: string | null; created_at: string;
}
export type SprintStatus = "intake" | "scheduled" | "in_progress" | "delivered";
export const SPRINT_STEPS: SprintStatus[] = ["intake", "scheduled", "in_progress", "delivered"];
export const SPRINT_LABEL: Record<SprintStatus, string> = { intake: "Intake", scheduled: "Scheduled", in_progress: "In progress", delivered: "Delivered" };

/** People per workspace, including the owner. */
export const SEATS: Record<string, number> = { free: 1, pro: 3, agency: 10, leads: 3, leads_pro: 10 };
export const SPRINT_SEATS = 3;
export const INVITE_TTL = 7 * 86400;
export const HANDOVER_TTL = 7 * 86400;
const INVITES_PER_DAY = 20;
const LIVE = ["active", "trialing", "past_due"];
const DAY = 86_400_000;

type Owner = Pick<Member, "id" | "plan" | "status"> & { comped?: number | null };

export const paidLive = (m: Owner) => ["pro", "agency", "leads", "leads_pro"].includes(m.plan) && LIVE.includes(m.status);
/** Should this member own a workspace even without a sprint? */
export const qualifies = (m: Owner) => paidLive(m) || !!m.comped;
const sqlDate = (s: string | null) => (s ? Date.parse(`${s.replace(" ", "T")}Z`) : NaN);
export function sprintActive(ws: Pick<Workspace, "sprint_status" | "sprint_updated_at">, now = Date.now()) {
  if (!ws.sprint_status) return false;
  if (ws.sprint_status !== "delivered") return true;
  return sqlDate(ws.sprint_updated_at) > now - 30 * DAY;
}
export const workspaceActive = (owner: Owner, ws: Pick<Workspace, "sprint_status" | "sprint_updated_at">, now = Date.now()) =>
  qualifies(owner) || sprintActive(ws, now);
export function seatLimit(owner: Owner, ws: Pick<Workspace, "sprint_status" | "sprint_updated_at">, now = Date.now()) {
  const byPlan = qualifies(owner) ? SEATS[owner.plan] ?? 1 : 1;
  return sprintActive(ws, now) ? Math.max(byPlan, SPRINT_SEATS) : byPlan;
}

const FREE_MAIL = /^(gmail|googlemail|yahoo|ymail|outlook|hotmail|live|msn|icloud|me|mac|aol|proton|protonmail|pm|gmx|mail|yandex|zoho|inbox|fastmail|hey|qq|163)\./i;
/** "acme.io" → "Acme", "north-wind.co" → "North Wind"; free-mail or no email → "<First>'s workspace". */
export function defaultName(email: string | null, name: string | null): string {
  const domain = (email || "").split("@")[1] || "";
  if (domain && !FREE_MAIL.test(domain)) {
    const label = domain.split(".")[0].replace(/[^a-z0-9-]/gi, "");
    // "northwind-outdoor.com" → "Northwind Outdoor"
    if (label.length >= 2) return label.slice(0, 40).split("-").filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
  }
  const firstName = (name || "").trim().split(/\s+/)[0]?.replace(/[^\p{L}\p{N}' -]/gu, "").slice(0, 30);
  return firstName ? `${firstName}'s workspace` : "My workspace";
}
export const slugify = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "team";
export const randomSuffix = () => [...crypto.getRandomValues(new Uint8Array(3))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Create the member's workspace if it doesn't exist (idempotent, race-safe); optionally start a Fix Sprint in it. */
export async function ensureWorkspace(env: Env, memberId: number, o: { sprint?: boolean } = {}): Promise<{ ws: Workspace; created: boolean }> {
  let ws = await first<Workspace>(env, "SELECT * FROM workspaces WHERE owner_member_id = ?", memberId);
  let created = false;
  if (!ws) {
    const m = await first<{ email: string | null; name: string | null }>(env, "SELECT email, name FROM members WHERE id = ?", memberId);
    if (!m) throw new Error(`member ${memberId} not found`);
    const name = defaultName(m.email, m.name);
    for (let i = 0; i < 4 && !ws; i++) {
      // DO NOTHING on either unique key: a concurrent creation for the same owner wins, a slug clash retries.
      ws = await first<Workspace>(env, "INSERT INTO workspaces (slug, name, owner_member_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING RETURNING *",
        `${slugify(name)}-${randomSuffix()}`, name, memberId);
      if (ws) created = true;
      else ws = await first<Workspace>(env, "SELECT * FROM workspaces WHERE owner_member_id = ?", memberId);
    }
    if (!ws) throw new Error("could not allocate a workspace slug");
    await run(env, "INSERT OR IGNORE INTO workspace_members (workspace_id, member_id, role) VALUES (?, ?, 'owner')", ws.id, memberId);
  }
  if (o.sprint && (!ws.sprint_status || ws.sprint_status === "delivered")) {
    ws = (await first<Workspace>(env, "UPDATE workspaces SET sprint_status = 'intake', sprint_notes = NULL, sprint_updated_at = datetime('now'), updated_at = datetime('now') WHERE id = ? RETURNING *", ws.id))!;
  }
  return { ws, created };
}

const siteOrigin = (env: Env) => { try { return new URL(env.SITE_URL).origin; } catch { return ""; } };
export const workspaceUrl = (env: Env, ws: Pick<Workspace, "slug">) => `${siteOrigin(env)}/app/w/${ws.slug}/`;

/** One-time sign-in link (same single-use mechanism as the emailed sign-in links, longer lifetime). */
export async function handoverLink(env: Env, memberId: number, ttlSec = HANDOVER_TTL) {
  const t = await signToken(env.APP_SECRET, { k: "mlink", m: memberId, iat: Math.floor(Date.now() / 1000) }, ttlSec);
  return `${siteOrigin(env)}/app/auth/link?t=${encodeURIComponent(t)}`;
}

/** Hand the workspace over to its owner by email: welcome_paid / sprint_intake at purchase, workspace_ready on resend. */
export async function sendHandover(env: Env, ws: Workspace, template: "welcome_paid" | "sprint_intake" | "workspace_ready", vars: Record<string, unknown> = {}) {
  const owner = await first<Member & { comped: number; pool_state?: string }>(env, "SELECT * FROM members WHERE id = ?", ws.owner_member_id);
  if (!owner?.email || owner.pool_state === "unclaimed") return false; // pool guard (flow 06 §7): never mail a shell
  await sendTransactional(env, template, owner.email, {
    ...vars, name: String(vars.name && vars.name !== "there" ? vars.name : owner.name || "").trim().split(/\s+/)[0] || "there",
    workspaceName: ws.name, workspaceUrl: workspaceUrl(env, ws), claimUrl: await handoverLink(env, owner.id), seats: seatLimit(owner, ws),
  }, { memberId: owner.id });
  await run(env, "UPDATE workspaces SET handed_over_at = datetime('now') WHERE id = ?", ws.id);
  return true;
}

export type WorkspaceRow = Workspace & { role: Role };
export const workspacesFor = (env: Env, memberId: number) => all<WorkspaceRow>(env,
  `SELECT w.*, wm.role FROM workspace_members wm JOIN workspaces w ON w.id = wm.workspace_id
   WHERE wm.member_id = ? ORDER BY CASE wm.role WHEN 'owner' THEN 0 ELSE 1 END, w.id LIMIT 20`, memberId);

/** The workspace at `slug` as seen by `memberId`, or null when they aren't in it. */
export async function openWorkspace<M extends Member>(env: Env, slug: string, memberId: number): Promise<{ ws: WorkspaceRow; owner: M } | null> {
  if (!/^[a-z0-9-]{1,40}$/.test(slug)) return null;
  const ws = await first<WorkspaceRow>(env, `SELECT w.*, wm.role FROM workspaces w JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.member_id = ?
    WHERE w.slug = ?`, memberId, slug);
  if (!ws) return null;
  const owner = await first<M>(env, "SELECT * FROM members WHERE id = ?", ws.owner_member_id);
  return owner ? { ws, owner } : null;
}

export interface TeamView {
  members: { member_id: number; role: Role; email: string | null; name: string | null; created_at: string }[];
  invites: { id: number; email: string; created_at: string }[];
  used: number; limit: number; active: boolean;
}
export async function teamOf(env: Env, ws: Workspace, owner: Owner): Promise<TeamView> {
  const members = await all<TeamView["members"][number]>(env, `SELECT wm.member_id, wm.role, m.email, m.name, wm.created_at FROM workspace_members wm
    JOIN members m ON m.id = wm.member_id WHERE wm.workspace_id = ? ORDER BY CASE wm.role WHEN 'owner' THEN 0 ELSE 1 END, wm.created_at LIMIT 50`, ws.id);
  const invites = await all<TeamView["invites"][number]>(env, `SELECT id, email, created_at FROM workspace_invites
    WHERE workspace_id = ? AND accepted_at IS NULL AND created_at > datetime('now', ?) ORDER BY id LIMIT 50`, ws.id, `-${INVITE_TTL} seconds`);
  return { members, invites, used: members.length + invites.length, limit: seatLimit(owner, ws), active: workspaceActive(owner, ws) };
}

const validEmail = (e: string) => e.length <= 254 && /^[^@\s<>"]+@[^@\s<>"]+\.[a-z]{2,}$/i.test(e);

/** Owner invites a teammate by email. Pending invites hold a seat until they're accepted, revoked or expire (7 days). */
export async function inviteTeammate(env: Env, ws: Workspace, owner: Owner & { email?: string | null; name?: string | null }, rawEmail: string) {
  const email = rawEmail.trim().toLowerCase();
  if (!validEmail(email)) throw new HttpError(400, "Enter a valid email address.");
  const team = await teamOf(env, ws, owner);
  if (!team.active) throw new HttpError(402, "Your plan has ended, so teammates can't be added. Renew on Whop to reopen the workspace.");
  if (team.members.some((m) => (m.email || "").toLowerCase() === email)) throw new HttpError(409, "That person is already in this workspace.");
  const pending = team.invites.some((i) => i.email === email);
  if (!pending && team.used >= team.limit) {
    throw new HttpError(402, `This workspace has ${team.limit} seat${team.limit === 1 ? "" : "s"} (including you), all taken. Remove someone or revoke an invite${owner.plan === "agency" || owner.plan === "leads_pro" ? "" : ", or move to Leads Pro for 10 seats"}.`);
  }
  if (await isOptedOut(env, email)) throw new HttpError(409, "That address asked us not to email it, so we can't send an invite.");
  const usageKey = `ip:ws-${ws.id}:invites`;
  if ((await getUsage(env, usageKey, "day")) >= INVITES_PER_DAY) throw new HttpError(429, "That's a lot of invites for one day. Try again tomorrow.");
  await bumpUsage(env, usageKey, "day");
  // Re-inviting refreshes the same row (new 7-day window, a removed teammate can be invited again).
  const inv = (await first<{ id: number }>(env, `INSERT INTO workspace_invites (workspace_id, email, invited_by) VALUES (?, ?, ?)
    ON CONFLICT(workspace_id, email) DO UPDATE SET created_at = datetime('now'), accepted_at = NULL, invited_by = excluded.invited_by RETURNING id`,
    ws.id, email, owner.id))!;
  const t = await signToken(env.APP_SECRET, { k: "invite", i: inv.id, w: ws.id }, INVITE_TTL);
  const inviter = (owner.name || "").trim() || owner.email || "Your colleague";
  await sendTransactional(env, "workspace_invite", email, { inviter, workspaceName: ws.name, inviteUrl: `${siteOrigin(env)}/app/invite?t=${encodeURIComponent(t)}` });
  return inv.id;
}

export async function revokeInvite(env: Env, ws: Workspace, inviteId: number) {
  await run(env, "DELETE FROM workspace_invites WHERE id = ? AND workspace_id = ? AND accepted_at IS NULL", inviteId, ws.id);
}
/** Owner removes a teammate (the owner row can't be removed). */
export async function removeTeammate(env: Env, ws: Workspace, memberId: number) {
  await run(env, "DELETE FROM workspace_members WHERE workspace_id = ? AND member_id = ? AND role != 'owner'", ws.id, memberId);
}
export async function renameWorkspace(env: Env, ws: Workspace, raw: string) {
  const name = raw.replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 60);
  if (name.length < 2) throw new HttpError(400, "Use at least 2 characters for the workspace name.");
  await run(env, "UPDATE workspaces SET name = ?, updated_at = datetime('now') WHERE id = ?", name, ws.id);
}

/** Accept an invite (token already verified). Returns the workspace and the member to sign in as, or an error message.
 *  The link was emailed to the invited address, so it proves control of it, like an emailed sign-in link. */
export async function acceptInvite(env: Env, inviteId: number, workspaceId: number): Promise<{ ws: Workspace; memberId: number } | { error: string }> {
  const inv = await first<{ id: number; email: string }>(env, `UPDATE workspace_invites SET accepted_at = datetime('now')
    WHERE id = ? AND workspace_id = ? AND accepted_at IS NULL AND created_at > datetime('now', ?) RETURNING id, email`, inviteId, workspaceId, `-${INVITE_TTL} seconds`);
  if (!inv) return { error: "That invite has expired, was already used, or was withdrawn. Ask the workspace owner for a new one." };
  const ws = await first<Workspace>(env, "SELECT * FROM workspaces WHERE id = ?", workspaceId);
  const owner = ws ? await first<Owner>(env, "SELECT id, plan, status, comped FROM members WHERE id = ?", ws.owner_member_id) : null;
  if (!ws || !owner) return { error: "That workspace no longer exists." };
  const undo = () => run(env, "UPDATE workspace_invites SET accepted_at = NULL WHERE id = ?", inv.id);
  if (!workspaceActive(owner, ws)) { await undo(); return { error: "This workspace is paused because its plan ended. Ask the owner to renew, then use the link again." }; }
  const seated = (await first<{ n: number }>(env, "SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id = ?", ws.id))?.n ?? 0;
  if (seated >= seatLimit(owner, ws)) { await undo(); return { error: "This workspace is full. Ask the owner to free a seat, then use the link again." }; }
  let member = await first<{ id: number }>(env, `SELECT id FROM members WHERE lower(email) = ?
    ORDER BY CASE WHEN status IN ('active','trialing','past_due') AND plan != 'free' THEN 0 ELSE 1 END, id LIMIT 1`, inv.email);
  // A portal-only account for someone new (no Whop id; Sign in with Whop links it later by verified email).
  if (!member) {
    // Pool first (flow 06 §6.4): a free shell claimed by the invite email; any miss runs today's INSERT verbatim.
    const claim = await claimMemberShell(env, { tier: "free", email: inv.email });
    member = claim.ok
      ? { id: claim.member.id }
      : await first<{ id: number }>(env, "INSERT INTO members (whop_user_id, email, plan, status) VALUES (NULL, ?, 'free', 'active') RETURNING id", inv.email);
  }
  if (!member) return { error: "Something went wrong. Please try the link again." };
  await run(env, "INSERT OR IGNORE INTO workspace_members (workspace_id, member_id, role) VALUES (?, ?, 'member')", ws.id, member.id);
  return { ws, memberId: member.id };
}

/** Cockpit: set a client's Fix Sprint status / notes; the client is emailed when the status changes. */
export async function updateSprint(env: Env, wsId: number, o: { status?: string | null; notes?: string | null }) {
  const ws = await first<Workspace>(env, "SELECT * FROM workspaces WHERE id = ?", wsId);
  if (!ws) throw new HttpError(404, "Workspace not found");
  const status = o.status === undefined ? ws.sprint_status : o.status === null || o.status === "" ? null : o.status;
  if (status !== null && !SPRINT_STEPS.includes(status as SprintStatus)) throw new HttpError(400, `status must be one of ${SPRINT_STEPS.join(", ")}`);
  const notes = o.notes === undefined ? ws.sprint_notes : (o.notes || "").slice(0, 4000) || null;
  const changed = status !== ws.sprint_status;
  await run(env, "UPDATE workspaces SET sprint_status = ?, sprint_notes = ?, sprint_updated_at = CASE WHEN ? THEN datetime('now') ELSE sprint_updated_at END, updated_at = datetime('now') WHERE id = ?",
    status, notes, changed ? 1 : 0, ws.id);
  if (changed && status) {
    const owner = await first<{ id: number; email: string | null; name: string | null }>(env, "SELECT id, email, name FROM members WHERE id = ?", ws.owner_member_id);
    if (owner?.email) {
      await sendTransactional(env, "sprint_update", owner.email, {
        name: (owner.name || "").trim().split(/\s+/)[0] || "there", status: SPRINT_LABEL[status as SprintStatus],
        notes: notes ? `\n${notes}\n` : "", workspaceUrl: workspaceUrl(env, ws),
      }, { memberId: owner.id });
    }
  }
  return { changed };
}
