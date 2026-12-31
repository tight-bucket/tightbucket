# TightBucket owner manual

Your cockpit is the command centre for the whole pipeline. It's a private page on your own Worker where you review what the machine produced and press the few buttons that need a human. Everything else runs by itself on two cron triggers.

| What | Where |
|---|---|
| **Cockpit (you)** | `https://0x.tightbucket.workers.dev/admin/` (moves to `https://tightbucket.pages.dev/admin/` when the domain is connected) |
| Public site (visitors) | `https://0x.tightbucket.workers.dev/`: free audits, tools, [products](https://0x.tightbucket.workers.dev/products), [downloads](https://0x.tightbucket.workers.dev/downloads), [guides](https://0x.tightbucket.workers.dev/guides) |
| Paying customers | Inside **Whop** only: checkout, billing, and the TightBucket app (member dashboard) |
| Incidents and procedures | [RUNBOOKS.md](RUNBOOKS.md) |
| Quotas (≤ 20% of every free tier) | [QUOTAS.md](QUOTAS.md) |

A PDF copy of this manual is in [`OWNER-MANUAL.pdf`](OWNER-MANUAL.pdf) (regenerate with `node scripts/owner-manual-pdf.mjs`).

---

## 1. Signing in

![Cockpit sign-in](../apps/web/static/shots/cockpit-login.jpg)

1. Open `/admin/`. You'll see the sign-in card.
2. Enter your **owner password**.
3. **Only if the authenticator is switched on** (it is OFF on the live site: password only), enter the 6-digit **authenticator code** from your authenticator app (Google Authenticator, 1Password, Authy, etc.). Add the account once by scanning `.owner-login/qr.png`, or by typing the key from `.owner-login/README.txt`.
4. The session lasts 12 hours and renews while you use it. **Sign out** is at the top right.

**Install it as an app:** on your phone, open `/admin/` and choose *Add to Home Screen*. It opens full-screen like a native app.

**Security built in:**
- each code works only once;
- 8 wrong attempts from one network lock sign-in **from that network** until midnight UTC (other networks still work, so nobody can lock you out remotely);
- changing the password or authenticator signs out every session.

Lost your phone or forgot the password? See *Owner login* in [RUNBOOKS.md](RUNBOOKS.md#owner-login-lost-authenticator-or-password).

---

## 2. What runs without you

| Schedule | What happens |
|---|---|
| Every minute (rotating, paced to quota) | Audit job queue; Gmail outbox (transactional first, cold capped at 40/day, total 400/day); reply classification and suggested replies; scheduled LinkedIn posts; weekly/monthly re-checks of members' monitored sites |
| Daily 04:00 UTC | Builds today's queue: prospect audits from seeds and ATS boards, LinkedIn tasks, cold emails, community threads, content drafts, gate metrics, benchmark pages, and the quota meter |
| Whop webhooks (instant) | Membership created/renewed/cancelled → plan limits, welcome emails, white-label access |
| Visitors (instant) | Free audits, reports, tools, downloads, Chrome/WordPress/Shopify audits |

You come in for the parts a machine shouldn't do alone: sending LinkedIn messages (never automated), replying to people, answering in communities, approving posts, and the go/no-go gates.

---

## 3. Today: your ~25-minute checklist

![Today tab](../apps/web/static/shots/cockpit-today.jpg)

The first screen after you sign in.

- **KPIs:**
  - audits in the last 24 h;
  - instant audits, new members, shares and compares over 7 days;
  - paying members;
  - revenue over 30 days.
- **Your ~25 minutes:** a numbered list linking to each queue with its count and time estimate. Work top to bottom.
- **Gates:** the health of the funnel (see section 8). Red items are the only urgent thing today.

---

## 4. LinkedIn: today's outreach (≈10 min)

![LinkedIn tab](../apps/web/static/shots/cockpit-outreach.jpg)

Each card is one company the pipeline already audited, with its score, a **Find person ↗** LinkedIn search and the **Report ↗** link.

1. **Find person ↗**: pick the right person (head of growth, marketing, sales or the founder).
2. Paste their first name (fills `{firstName}`) and optionally the profile URL.
3. Send the connection request **without a note** (free accounts get ~3 notes a month).
4. Click **sent**. When they accept, click **accepted**. **Copy message** copies the follow-up with their live report link, which you paste into the DM.
5. Mark **replied** / **positive** as conversations happen, or **skipped** if there's no good person.

The daily count is capped by `linkedin_daily_cap` (Health tab, default 15). Never use LinkedIn automation tools; this queue is designed to be done by hand in minutes.

---

## 5. Inbox: replies (≈8 min)

![Inbox tab](../apps/web/static/shots/cockpit-inbox.jpg)

Replies to your emails arrive here, already sorted by intent (interested, pricing, question, not now, wrong person, unsubscribe…) with a suggested reply. Where possible, a draft is also saved in Gmail.

- Edit the text and press **Send reply** (it goes through the Gmail outbox), or
- reply in Gmail (**Open in Gmail ↗**) and press **Sent in Gmail** to clear it.

Unsubscribes and bounces are handled automatically.

---

## 6. Community (≈5 min)

![Community tab](../apps/web/static/shots/cockpit-community.jpg)

Threads from Reddit and Hacker News where someone describes a problem TightBucket solves, with a drafted answer.

1. Open the thread.
2. Write a genuinely helpful reply (**Copy draft** gives you a starting point).
3. Mark it **Answered** or **Skip**.

Link a tool only when someone asks and the community's rules allow it.

---

## 7. Content (≈2 min)

![Content tab](../apps/web/static/shots/cockpit-content.jpg)

Drafted LinkedIn, X and newsletter posts.

- **LinkedIn posts:** **Schedule** (pick a time) or **Post now**. They publish via the official LinkedIn API once connected (Health tab).
- **X and newsletter posts:** **Copy**, post them yourself, then **Mark posted**.
- **New post** at the top saves your own draft.

---

## 8. Gates: go / no-go

![Gates tab](../apps/web/static/shots/cockpit-gates.jpg)

Each gate compares a funnel number against its threshold. Status is **ok**, **warn** or **stop**; *insufficient* means there's not enough data yet, which is normal in weeks 1–4.

- When a gate is red, follow its threshold text and the matching entry in RUNBOOKS.
- The **Variants (60d)** table shows each outreach A/B variant: sent → accepted → replied → positive.
- Every Monday, retire clear losers that have ≥50 sends.

---

## 9. Seeds: feed the machine (weekly)

![Seeds tab](../apps/web/static/shots/cockpit-seeds.jpg)

- **ATS boards:** one per line, `provider,slug,domain,Company Name` (greenhouse, lever or ashby). Companies that are hiring are prime prospects.
- **Companies:** `domain,audience,Name` with audience `ecom | saas | sales | agency`.
- **Manual audit:** audit any site on the spot and get its report link (handy for a sales call).
- **Benchmark pages:** auto-generated "state of" pages. **Publish** or **Unpublish** them (they feed `/p/…` and the sitemap).

Add 20–40 companies per audience that's working, every week.

---

## 10. Privacy

![Privacy tab](../apps/web/static/shots/cockpit-privacy.jpg)

The site promises to handle bot opt-outs within 2 business days and deletions within 30 days.

- **Bot opt-out:** blocks a domain and its subdomains from every future audit and stops planned outreach.
- **Delete someone's data:** erases every record for an email address (members' paid status is reported back so you can tell them to cancel in Whop).

Most people self-serve through the link in every email; use this tab for requests that arrive by email.

---

## 11. Health: connections, switches, quota

![Health tab](../apps/web/static/shots/cockpit-health.jpg)

*(This screenshot is from a local test build, hence the DEV_MODE banner. In production it's always off.)*

- **Gmail:** connection status, sends in the last 24 h against the cap, and a **Connect/Reconnect Gmail** button.
- **LinkedIn posting:** token expiry countdown (tokens last ~60 days); reconnect when it turns amber.
- **Kill switches:**
  - `kill_email` stops all email;
  - `kill_cold` stops cold email only.
  - Use them first in any incident.
- **Settings:**
  - your postal address (legally required in marketing emails);
  - LinkedIn tasks per day.
- **Cloudflare quota today:** usage of every free quota against your 20% budget. Background work slows itself down automatically before it gets near the limit.
- **Cron, Outbox, Jobs, Recent webhooks, Errors:** the machine's vital signs. Webhook errors or a stale cron time are the first places to look when something seems off.

---

## 12. Weekly and monthly

**Weekly (Monday, ≈45 min):**
- Gates → variants;
- Seeds (new companies and boards);
- message 3–5 potential partners (agencies, consultants, newsletter owners: white-label plus 30% recurring via Whop affiliates).

**Monthly (1st):** the "State of … leaks" data report is drafted automatically. Proofread it, publish it, and pitch it to a few newsletters.

## 13. What customers see (for support questions)

Customers never see this cockpit. They have their own **customer portal at `/app/`**
(`https://0x.tightbucket.workers.dev/app/`): the same dashboard as the Whop app (audits, monitored sites, reports,
CSV, white-label, API key), on our own site. They sign in with the email on their account (a one-time link, or a
password they set in the dashboard), or with Whop once the Whop OAuth app is set up (SETUP.md step 6). Welcome emails
link there.

- **Can't sign in?** Ask them to use "Email me a sign-in link" with the email on their Whop account (links take up to
  5 minutes, they work once, for 30 minutes). Password sign-in pauses for the rest of the UTC day after 10 wrong tries.
- **Give someone a free account** (a partner, a reviewer, yourself):
  `node scripts/comp-member.mjs --email them@example.com --plan agency --name "Name" --remote`. It prints a password.
  Comped accounts don't count as revenue anywhere. Whop can only raise them: if the person signs in with Whop and buys
  a bigger plan they get it, and when that ends they drop back to the comped plan, never to free. Re-run it to reset
  the password (or change the comped plan).

### Client workspaces (Clients tab)

Every **Leads or Leads Pro buyer gets their own team workspace automatically** (so did buyers of the retired Pro, Agency and Fix Sprint plans; since 2026-11-06 those are hidden on Whop, and the Sprint tools below only matter for anyone still on one). The moment Whop reports the
purchase, the system creates it, names it after their company's email domain ("rudo@northwind.co" becomes
"Northwind"; Gmail-type addresses become "Rudo's workspace"), and hands it over:

- **Welcome email:** a one-time claim link (it works once and lasts 7 days) plus the workspace's permanent address,
  `/app/w/<name>-<code>/`.
- **Inside Whop:** the TightBucket app shows an **Open workspace** button that signs them straight in.
- Accounts that existed before this feature (and comped accounts) get their workspace the first time they open
  `/app/` or the Whop app. You don't need to do anything.

**Seats** count the owner: Leads 3, Leads Pro 10 (legacy: Pro 3, Agency 10, Fix Sprint 3) (or the plan's number if it's bigger). The owner invites
people by email from the **Team** section. An invite link lasts 7 days, and unaccepted invites are deleted after 30.
Teammates can run audits, manage monitored sites and export reports. **Billing, branding (white-label), the API key and
the team itself stay with the owner.** When the owner's plan ends, teammates see a "paused" page until it's renewed.
The owner keeps their own (free) dashboard.

The cockpit's **Clients** tab lists every workspace: owner, plan, seats used, and Fix Sprint status. Two things you
can do there:

- **Resend sign-in link:** sends a fresh welcome-and-claim email to the owner, for "I never got the email" or "the link
  expired".
- **Fix Sprint status:** *Intake → Scheduled → In progress → Delivered*, with an optional note. Saving a new status
  emails the client an update (with your note) and shows it on the Fix Sprint card in their workspace. A sprint-only
  buyer (no Pro or Agency plan) keeps their workspace while the sprint is open and for 30 days after you mark it
  **Delivered**.

> **Claim links are single-use, and only the newest one works.** If the client clicks **Open workspace** in Whop
> (which issues a fresh 15-minute link), the claim link in their welcome email stops working. That's expected. From
> then on they sign in with Whop or with "Email me a sign-in link". If they're stuck, use **Resend sign-in link**.

Point them to these:

| They ask about | Send them to |
|---|---|
| Getting started | [/guides/getting-started](https://0x.tightbucket.workers.dev/guides/getting-started) |
| Their dashboard, monitoring, exports, API key | [/guides/member-dashboard](https://0x.tightbucket.workers.dev/guides/member-dashboard) (the portal at /app/ or the TightBucket app inside Whop) |
| White-label | [/guides/white-label](https://0x.tightbucket.workers.dev/guides/white-label) |
| Chrome / WordPress / Shopify | [/downloads](https://0x.tightbucket.workers.dev/downloads) and the matching guide |
| Billing, receipts, cancel | Whop → Settings → Memberships (`https://whop.com/@me/settings/memberships`) |
| Everything, as one PDF | [/downloads/guides/manual.pdf](https://0x.tightbucket.workers.dev/downloads/guides/manual.pdf) |

## 14. Updating the site's images and guides

All marketing visuals are generated from the real product, so they stay true:

```bash
node scripts/seed-demo.mjs                                   # local demo data (localhost only)
SHOT_OWNER_PASSWORD=… node scripts/screenshots.mjs --wp http://localhost:8090   # 32 real screenshots
node scripts/covers.mjs                                      # product covers + store/social promo art
node scripts/guides-pdf.mjs                                  # guide PDFs (needs a local build running)
node scripts/owner-manual-pdf.mjs                            # this manual as PDF
```

Then commit and push; CI deploys. Store-listing art (Whop, Chrome Web Store, WordPress.org, Shopify, LinkedIn, X) is in `apps/web/static/promo/` and is also copied into `release/art/` by `node scripts/package.mjs`.
