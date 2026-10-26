import type { Env } from "../env";
import { contactEmail } from "../lib/identity";
import { verifyToken } from "../lib/crypto";
import { html, readBodyText } from "../lib/http";
import { escapeHtml } from "../lib/util";
import { layout } from "../render/layout";
import { deleteDataFor } from "../lib/privacy";
import { optOut } from "./outbox";

const page = (env: Env, title: string, inner: string, status = 200) =>
  html(layout(env, { title, noindex: true, body: `<div class="card" style="max-width:560px;margin:24px auto">${inner}</div>` }), status);

/** /u/:token, one signed link per address that does two jobs:
 *   GET shows confirm buttons (link scanners must not unsubscribe or delete anyone).
 *   POST with no "action" field is RFC 8058 one-click unsubscribe (List-Unsubscribe-Post from mail clients).
 *   POST action=delete erases the address's data (Privacy policy "delete my data"). */
export async function unsubscribeHandler(req: Request, env: Env, token: string): Promise<Response> {
  const p = await verifyToken<{ e: string }>(env.APP_SECRET, token);
  const contact = contactEmail(env);
  if (!p?.e) return page(env, "Link expired", `<h1 style="font-size:28px">This link has expired</h1><p>Email <a href="mailto:${escapeHtml(contact)}">${escapeHtml(contact)}</a> from the address in question and we'll unsubscribe you or delete your data within 30 days.</p>`, 400);
  const email = escapeHtml(p.e);

  if (req.method === "POST") {
    // One-click unsubscribe bodies are tiny; a malformed body must still unsubscribe, never 500.
    let action: string | null = null;
    const ct = req.headers.get("content-type") || "";
    try {
      if (ct.includes("application/x-www-form-urlencoded")) action = new URLSearchParams(await readBodyText(req, 8 * 1024)).get("action");
      else if (ct.includes("multipart/form-data")) { const v = (await new Response(await readBodyText(req, 8 * 1024), { headers: { "content-type": ct } }).formData()).get("action"); action = typeof v === "string" ? v : null; }
    } catch { action = null; }
    if (action === "delete") {
      const r = await deleteDataFor(env, p.e);
      return page(env, "Data deleted", `<h1 style="font-size:28px">Deleted.</h1><p>We erased the data tied to <b>${email}</b> (${r.rows} record${r.rows === 1 ? "" : "s"}) and added it to our do-not-email list, which is the one thing we have to keep so we never contact you again.</p>${r.activeMember ? `<p>You still have an active paid plan. We kept the minimum needed to provide it. To close it completely, cancel on <a href="https://whop.com/@me/settings/memberships/">Whop</a>, then use this link again.</p>` : ""}<p class="small muted">Public reports for a website aren't personal data and stay up until they expire (24 months). Want one removed? Email <a href="mailto:${escapeHtml(contact)}">${escapeHtml(contact)}</a>.</p>`);
    }
    await optOut(env, p.e, "link");
    return page(env, "Unsubscribed", `<h1 style="font-size:28px">Done.</h1><p><b>${email}</b> won't get marketing email from us again. Account emails (receipts, alerts you set up) still arrive.</p>`);
  }

  const wantsDelete = new URL(req.url).searchParams.get("do") === "delete";
  const unsub = `<form method="post"><button class="btn${wantsDelete ? " alt" : ""}" type="submit">Unsubscribe ${email}</button></form>`;
  const del = `<form method="post" data-confirm="Delete all data tied to ${email}? This can't be undone."><input type="hidden" name="action" value="delete"><button class="btn${wantsDelete ? "" : " alt"}" type="submit">Delete my data</button></form>`;
  return page(env, wantsDelete ? "Delete my data" : "Unsubscribe", `<h1 style="font-size:28px">${wantsDelete ? "Delete your data?" : "Unsubscribe?"}</h1>
  <p>${wantsDelete ? `This erases the contact details, emails and outreach history we hold for <b>${email}</b>, and stops all email to it.` : `Stop marketing email to <b>${email}</b>. You can also erase everything we hold about you.`}</p>
  <div class="row-gap">${wantsDelete ? del + unsub : unsub + del}</div>`);
}
