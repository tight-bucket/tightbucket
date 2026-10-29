# TightBucket runbooks

Everything runs on crons. You show up for about **25 min/day + 45 min/week**, all from the cockpit (`/admin/`, installable as a phone app).

## Daily loop (≈25 min, any time after 04:00 UTC when the daily cron has run)
1. **Today tab → Gates (1 min).** Anything red is the only thing that matters today; follow its action text. Grey "insufficient" means there's not enough data yet, which is normal for weeks 1–4.
2. **Inbox (5–8 min).** Replies are pre-sorted by intent (interested / pricing / link_request / question / not_now / wrong_person / unsubscribe / other). Rules decide first and the LLM decides only when the rules can't. Most come with a suggested reply; edit it and hit Send. Unsubscribes and bounces are handled automatically (opt-out recorded, contact suppressed).
3. **Outreach (8–10 min, ≤15 people, set by `linkedin_daily_cap`).** Each card has a company, a score, a LinkedIn people-search link, and copy-paste text with `{firstName}`. Open the search, pick the right person, paste their name, copy, then send the connection request with **no note** (free accounts get only about 3 notes/month). Mark the card *Sent*. When someone accepts, mark *Accepted*, and the follow-up DM text appears (it includes their live report link).
4. **Community (5 min).** Reddit/HN posts where someone describes the exact problem. Reply only when you're genuinely helping: answer first, link the free tool only if it directly answers the question. Skip anything else.
5. **Privacy inbox (1 min).** Anything at hello@ asking to stop scanning a site, or to delete someone's data, goes into cockpit → **Privacy** the same day (see below). The promises are 2 business days for bot opt-outs and 30 days for deletions.
6. **Content (2 min).** Approve/edit drafted posts; approved posts publish at the scheduled time via the LinkedIn API.

## Weekly loop (Monday, ≈45 min)
- **Gates tab → variant table.** Kill any A/B variant with ≥50 sends that's clearly worse; write one new challenger in `worker/src/outreach.ts` templates.
- **Seeds.** Add 20–40 fresh companies per audience that's working, and 10 ATS boards.
- **Partners.** Message 3–5 agencies/consultants/newsletter owners. The offer is white-label reports plus 30% recurring via Whop affiliates.
- **Monthly (1st):** the data report ("State of [audience] leaks, Month") is drafted automatically. Proofread it, publish it, and pitch it to 3 newsletters/journalists. It's the backlink engine.

## Incidents

### Gmail stopped sending (Gates: "Gmail connected" = stop)
Cause: the refresh token was revoked or expired. That happens after a password change, when you remove app access, or if the OAuth app was left in *Testing* (7-day expiry).
1. Google Cloud → OAuth consent screen: confirm **In production**.
2. Cockpit → Health → **Reconnect Gmail** (same account as before).
3. The outbox resumes within 5 minutes (it runs on every fifth minute). Nothing is lost, because pending mail waits in D1. Transactional mail goes first.

### Whop webhook disabled
Symptom: Health → Webhooks shows no events for a day while Whop shows sales, or Whop emails you that the endpoint is disabled (this happens after about 72 h of failures).
1. Fix the cause. Usually that's a deploy error (check `/api/health`) or a rotated secret (`WHOP_WEBHOOK_SECRET` must match the `ws_…` value).
2. Re-enable it in the Whop dashboard, or `curl -X PATCH https://api.whop.com/api/v1/webhooks/{id} -H "Authorization: Bearer $WHOP_API_KEY" -H 'content-type: application/json' -d '{"enabled":true}'`.
3. Send a test event, then reconcile. The member area checks *access* live through the Whop API, so nobody gets locked out. The *plan tier* (free/pro/agency), though, comes from webhook events. The usual fix is simply to let Whop redeliver: once the endpoint is re-enabled, Whop retries the missed events, and they're processed safely (each delivery is deduped on `webhook-id`).
4. If something is still off, compare Whop → Memberships with `npx wrangler d1 execute tightbucket --remote --command "SELECT x.whop_user_id, x.plan, x.status, m.whop_membership_id, m.plan AS m_plan, m.status AS m_status FROM members x LEFT JOIN memberships m ON m.member_id = x.id ORDER BY x.updated_at DESC LIMIT 50"`. A member's plan is always the **highest live row in `memberships`**, so fix the membership row, not just the member: `INSERT INTO memberships (whop_membership_id, member_id, plan, status) VALUES ('mem_…', (SELECT id FROM members WHERE whop_user_id = 'user_…'), 'pro', 'active') ON CONFLICT(whop_membership_id) DO UPDATE SET plan = excluded.plan, status = excluded.status;` then `UPDATE members SET plan = 'pro', status = 'active' WHERE whop_user_id = 'user_…'`.

### Cold bounce gate tripped (kill_cold auto-set to 1)
Bounces above 5% over 14 days hurt your Gmail reputation for *all* mail, so cold sending pauses automatically.
1. Health → Errors / Inbox bounces: find the source (usually guessed or old addresses).
2. Only send cold to Hunter-verified or opt-in addresses; remove the bad source.
3. Wait 7 days, then untick `kill_cold`. Restart at about 10/day for a week before going back to `EMAIL_CAP_COLD`.

### LinkedIn token expiring (Gates: "LinkedIn token" warn)
Tokens last about 60 days. Cockpit → Health → Connect LinkedIn (30 seconds). Posts scheduled while it's expired are marked *failed*; use **Post now** after reconnecting.

### Worker CPU limit (errors mention "exceeded CPU" or the cron stops updating `last_cron_*`)
The free plan gives 10 ms of CPU per invocation. HTML parsing of very heavy pages is the usual culprit.
1. Health → Errors to find the job type.
2. Short term: lower the audits per slot in `worker/src/cron.ts` (default 2, every 10 minutes).
3. Proper fix: Workers Paid, $5/mo (30 s CPU, 1,000 subrequests). That's the only paid upgrade this design should ever need.

### Email reputation emergency (spam complaints, Gmail warning)
Tick **kill_email** in Health. That stops all sending immediately, including transactional, so untick it as soon as you've found the cause. Review the last 50 sent items in the outbox.

### "My score is wrong" (customer complaint)
Open the report. Every finding stores the metric and evidence it was based on. If the check misfired, fix it in `worker/src/audit/checks/`, add a fixture test, and bump `CHECKS_VERSION`. Then re-run the audit from the cockpit and reply with the new link. These complaints are great sources for test cases.

### "Quota" shows amber/red on Health
Nothing to do: that's the governor working.
- Background prospecting pauses until it's back under its paced allowance.
- At 20%, anonymous audits serve cached reports (or "try after 00:00 UTC") and AI falls back to templates.
- Members are never limited.

To see what's spending, open Cloudflare → D1 → tightbucket → Metrics, or run the same flow locally against `/__meter`. Details: [QUOTAS.md](QUOTAS.md).

### Rotating secrets
`APP_SECRET` rotation invalidates **all API keys, unsubscribe links, and the stored Gmail and LinkedIn tokens**. Avoid it unless the secret leaked. If you do rotate: reconnect Gmail and LinkedIn in Health (the outbox pauses safely and Health shows *reauth_needed* until you do), then email Pro/Agency members to get new keys from the Whop app. All other secrets can be rotated freely with `wrangler secret put`.

## Mailboxes (sending lanes: personal Gmail over SMTP/IMAP)

Every mailbox in `MAILBOXES` (worker/wrangler.toml) is a separate sending lane with its own caps, reputation and
auto-pause. The default lane `gm1` is a personal Gmail with an app password (docs/GMAIL.md); the optional Gmail API
lane only exists if you connected it in Health. Code: `worker/src/mail/{mailboxes,smtp,imap,parse,placement}.ts`.

**What runs on its own**
- Daily queue (04:06 UTC, weekdays): each prospect with a published address goes to the lane with the most room
  left. Mailbox lanes send the *link-free permission ask* (`COLD_P` in outreach.ts, ~60 words, plain text). Gmail
  sends the A/B report-link versions. Send times land in the recipient's morning (TLD guess), never on weekends.
  DE/AT domains are never cold-emailed (consent law) and go to the LinkedIn list instead.
- Outbox (every 5 min): one SMTP session per mailbox, at most 4 messages per tick, cold spaced 3600/hourly s ±25%.
  Follow-ups (+4 and +9 days) leave from the same mailbox, threaded on our Message-ID.
- Inbox (every 5 min): IMAP reads INBOX **and the spam folder** (`[Gmail]/Spam`) (only new UIDs, read-only, so
  your webmail still shows mail as unread). Bounces suppress the address. "no"/"stop"/"delete" replies opt out
  (and erase). A short "yes"/"sure"/"send it" gets the report link automatically, in-thread, from the same mailbox.
  Everything else lands in cockpit **Inbox** with a suggested reply; your reply leaves from the same mailbox.
- While the Gmail API lane isn't connected (the default), mailboxes carry transactional mail, replies and the digest too.

**Warm-up:** `daily` cold/day (20) until the lane has `rampAfterDays` (14) days of history with no pause, then
`rampTo` (40). A pause restarts the clock. Personal Gmail allows ~500 recipients per rolling 24 h; a gmail lane is
clamped to 18/hour (≤432 in any 24 h), and we use ≤8/hour, ≤4 per tick.

**Auto-pause (Health → Sending lanes shows the reason)**

| Reason | What to do |
|---|---|
| SMTP/IMAP login rejected | Password changed or app password revoked. Make a new app password at myaccount.google.com/apppasswords, `npx wrangler secret put MAILBOX_GM1_PASS`, then Resume. |
| Provider refused mail (lock/spam/abuse, or `550 5.4.5` daily quota) | Log in to Gmail and read Google's notice; a quota block clears within 24 h. Don't resume until it's cleared. Lower `daily`/`hourly` before resuming. |
| Bounce rate (≥3 bounces and >5%, or >3% over 40+) | Contact source is bad. Check Seeds/contacts from that day, then Resume. |
| Opt-out rate (≥3 and >8%) | Message or targeting is off. Change the copy or audience first. |
| Placement test: mail landed in Gmail spam | Stop cold on this lane for a week; send only replies. Then resume at a lower `daily`. |

A provider "slow down" (rate-limit reply) is not a pause: the lane cools down for 2 hours by itself.

**Test a mailbox:** Health → Sending lanes → Test. It logs in over SMTP and IMAP; give an address to also send one
real test message (send it to the mailbox itself).

**Add a mailbox** (another Gmail, or any provider with SMTP/IMAP and app passwords): add an entry to `MAILBOXES`
(`id` = 2–16 lowercase letters/digits, `"provider":"gmail"` fills in the hosts), then
`npx wrangler secret put MAILBOX_<ID>_USER` and `..._PASS`, deploy. Optional keys: `host`/`imapHost` (for non-Gmail),
`smtpPort` (465), `imapPort` (993), `hourly`, `daily`, `rampTo`, `rampAfterDays`, `spamFolder`, `noLinks`
(default true), `classes` (default cold, reply, transactional, digest). Implicit TLS only (465/993).

**Phone push for hot replies:** install the ntfy app, subscribe to a long random topic name, then
`npx wrangler secret put NTFY_TOPIC` with that name. You get a push for "interested"/"pricing" replies (priority
high), any reply that needs you, every automatic "yes → report sent", and every lane pause.

**Weekly placement test** (needs Gmail connected): Monday each side mails the other; Tuesday the Worker checks
where it landed (Gmail labels via API, mailbox folders via IMAP) and shows the result on Health.

## Owner login: lost authenticator or password
The cockpit uses its own sign-in (password, plus an authenticator code only if `OWNER_TOTP_SECRET` is set), so nothing depends on Cloudflare Access.
The live site runs **password-only** (owner's choice). New password: `node scripts/owner-login.mjs --no-totp --set`
(prints it, uploads the hash, removes the authenticator secret, signs every device out). To switch the authenticator
back on: `node scripts/owner-login.mjs --set` and scan `.owner-login/qr.png`.
- **Rotate both** (lost phone, leaked password, or routine): from the repo root, with `CLOUDFLARE_API_TOKEN` set,
  `node scripts/owner-login.mjs --set` (add `--password "…"` to choose one, otherwise a strong one is generated).
  It uploads the new `OWNER_PASSWORD_HASH` and `OWNER_TOTP_SECRET` Worker secrets and writes the new QR to `.owner-login/qr.png`.
  Scan it, sign in, then **delete `.owner-login/`**. All existing sessions are signed out instantly.
- **Locked out after wrong attempts:** the lock is per network (IP): 8 failures from one IP lock that IP until midnight UTC.
  Sign in from another network (e.g. phone hotspot), wait, or clear it:
  `npx wrangler d1 execute tightbucket --remote --command "DELETE FROM usage WHERE key LIKE 'ip:%:owner-fail'"` (run in `worker/`).
- **Codes always rejected:** your phone's clock is off. Turn on automatic time. Codes are accepted ±30 s.
- **Optional extra layer:** you can still put Cloudflare Access in front of `/admin/*`. The cockpit accepts either.

## Privacy requests (promised on /privacy and /bot)

### "Stop scanning my site" (bot opt-out, promised within 2 business days)
Cockpit → Privacy → enter the domain (any form: `https://www.example.com/page` normalises to `example.com`) → **Block**. From then on, the audit API refuses that domain for everyone, including the cron and partners, and existing queued jobs for it are skipped. Reply: "Done: TightBucket will no longer fetch example.com. Sorry for the noise." Site owners can also self-serve by following the instructions on `/bot`.

### "Delete my data" (promised within 30 days)
Most people use the delete link in the footer of every email, which is instant and self-serve. For requests by email: cockpit → Privacy → enter the address → **Delete**. This removes the subscriber, contact, outbox, inbox and sequence rows and keeps a hashed suppression entry, so they're never emailed again. An **active paying member** is kept, because Whop holds the billing relationship: tell them to cancel on Whop first, then run Delete again. Reply confirming the number of records removed. The `deletion_requests` table logs a count only, never the address.

### Retention sweep
It runs in the daily cron (`retentionSweep`): IP counters older than 35 days and reports older than 24 months are removed automatically. If you change these numbers, change `/privacy` in the same commit.

## Shopify app

### Merchants see "Something went wrong. Please reopen the app"
Usually the token exchange failed. Check `npx wrangler tail tightbucket-shopify`.
- `401` from Shopify: the app was uninstalled, or `SHOPIFY_API_SECRET` was rotated. The next page load re-runs token exchange automatically. If the secret changed, update it with `wrangler secret put … -c integrations/shopify-app/wrangler.toml`.
- Audits fail with "limit"/429 after a few installs: `ENGINE_INTERNAL_KEY` on the Shopify Worker doesn't equal `INTERNAL_API_KEY` on the main Worker, so the engine is treating the app as an anonymous visitor (5 audits/day). Set both to the same value.

### Billing looks wrong
The plan syncs from the `app_subscriptions/update` webhook *and* on every app load (`currentAppInstallation.activeSubscriptions`), so opening the app inside the store fixes drift. `BILLING_TEST="true"` creates test charges; set it to `"false"` only after the listing is approved.

## Releases

### Main site and Worker
Push to `main`. CI runs tests and a build, deploys, then smoke-tests production. The browser crawl runs every Monday; for a risky change, run the workflow by hand with *e2e* ticked. If production looks broken, run `cd worker && npx wrangler rollback` first and debug second.

### Chrome extension or WordPress plugin update
Bump the version (`manifest.json`, or plugin header `Version` + readme `Stable tag`), run `npm run package`, then upload the new zip (Chrome) or `svn cp trunk tags/X.Y.Z` (WordPress). The API they call is versioned (`/api/v1`), so old installs keep working. Never make a breaking change to `/api/v1` or `/api/audit` response fields; add new fields instead.
