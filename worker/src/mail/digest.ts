import type { Env } from "../env";
import { all, first, getSetting } from "../lib/db";
import { enqueue } from "./outbox";
import { BRAND } from "../brand";

/** Daily owner digest: the 25-minute human loop starts here. */
export async function ownerDigest(env: Env) {
  const q = async (sql: string) => (await first<{ n: number }>(env, sql))?.n ?? 0;
  const [audits, members, paid, revenue, replies, drafts, touches, community, content, errors, outbox] = await Promise.all([
    q("SELECT COUNT(*) AS n FROM audits WHERE created_at > datetime('now','-1 day')"),
    q("SELECT COUNT(*) AS n FROM members WHERE created_at > datetime('now','-1 day')"),
    q("SELECT COUNT(*) AS n FROM payments WHERE status = 'succeeded' AND created_at > datetime('now','-1 day')"),
    q("SELECT COALESCE(SUM(amount_cents),0) AS n FROM payments WHERE status = 'succeeded' AND created_at > datetime('now','-30 day')"),
    q("SELECT COUNT(*) AS n FROM email_threads WHERE received_at > datetime('now','-1 day') AND status != 'skipped'"),
    q("SELECT COUNT(*) AS n FROM email_threads WHERE status IN ('new','drafted')"),
    // The LinkedIn queue is a reservoir the owner draws from at their own pace; it is meant to keep growing, so
    // report it as a reserve with a pace rather than as work that is "due" (which reads as overdue and gets ignored).
    q("SELECT COUNT(*) AS n FROM touches WHERE status = 'queued'"),
    q("SELECT COUNT(*) AS n FROM community_items WHERE status = 'new'"),
    q("SELECT COUNT(*) AS n FROM content_items WHERE status = 'draft'"),
    q("SELECT COUNT(*) AS n FROM errors WHERE at > datetime('now','-1 day')"),
    q("SELECT COUNT(*) AS n FROM outbox WHERE status = 'pending'"),
  ]);
  // Which parts broke, so the fix starts from the email (full messages: cockpit → Health → Errors).
  const top = errors ? await all<{ scope: string; n: number; message: string }>(env,
    "SELECT scope, COUNT(*) AS n, MAX(message) AS message FROM errors WHERE at > datetime('now','-1 day') GROUP BY scope ORDER BY n DESC LIMIT 3") : [];
  const errorLines = top.map((e) => `  ${e.n}× ${e.scope}: ${String(e.message || "").slice(0, 100)}`).join("\n");
  const text = `${BRAND.name}: last 24h

Audits run: ${audits}
New members: ${members}   Payments: ${paid}   30-day revenue: $${(revenue / 100).toFixed(2)}
Replies: ${replies}

YOUR QUEUE (~25 min)
- Drafts/replies to review: ${drafts}
- LinkedIn reserve: ${touches} (~${Math.max(1, Math.ceil(touches / 15))} days at 15/day)
- Community threads to answer: ${community}
- Content drafts to approve: ${content}

System: ${errors} errors · ${outbox} emails pending${errorLines ? `\n${errorLines}` : ""}

Open cockpit: ${env.SITE_URL}/admin/`;
  // Goes to the connected Gmail, else OWNER_EMAIL; nowhere if neither is a real address yet (template value).
  const to = ((await getSetting(env, "google_email")) || env.OWNER_EMAIL || "").trim();
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(to)) return 0;
  await enqueue(env, { to, subject: `[${BRAND.name}] ${drafts} to review · ${touches} in reserve · ${members} new · ${paid} paid`, text, cls: "digest" });
}
