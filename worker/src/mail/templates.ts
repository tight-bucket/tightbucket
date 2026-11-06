import type { Module } from "../env";

/** All email copy lives here (edit without touching logic). {vars} are filled with util.fill().
 *  Voice: plain, specific, one person writing to another. No em dashes, no hype. Always sign with {sig}.
 *  Common vars: {owner} {sig} {brand} {site} {leadsUrl} (agency Leads page) {freeUrl} {appUrl} (customer portal /app/) {name}. */
export interface Tpl { subject: string; text: string }

export const TRANSACTIONAL: Record<string, Tpl> = {
  report_delivery: {
    subject: "{domain}: Bucket Score {score}/100 ({label})",
    text: `Hi,

Here's the report you asked for: {reportUrl}

{summary}

Plug this first: {topFix}

I'll remind you in 30 days so you can re-check and see whether the fixes held. If anything in the report looks wrong, reply and tell me. I read every reply.

{sig}`,
  },
  monitor_alert: {
    subject: "{domain}: Bucket Score {direction} {prev} → {score}",
    text: `Hi {name},

Something changed on {domain} since the last check ({prev} → {score}).

{changes}

Full report with evidence: {reportUrl}

{sig}`,
  },
  payment_failed: {
    subject: "Your {brand} payment didn't go through",
    text: `Hi {name},

Your last payment for {brand} {plan} failed. Whop retries automatically, and you can update your card here: https://whop.com/@me/settings/memberships

Your monitors keep running in the meantime.

{sig}`,
  },
  login_link: {
    subject: "Your {brand} sign-in link",
    text: `Hi {name},

Here is your link to sign in to your {brand} dashboard:
{link}

It works once and expires in 30 minutes. If you didn't ask for it, ignore this email: nothing changes.

{sig}`,
  },
  welcome_paid: {
    subject: "You're in: {brand} {plan}",
    text: `Hi {name},

Thanks for upgrading. Your workspace, {workspaceName}, is ready.

Open it here (signs you straight in; the link works once and lasts 7 days):
{claimUrl}

After that it lives at {workspaceUrl}. Sign in with Whop or with this email address (we send a one-time link). It's also inside Whop as the {brand} app.

It has room for {seats} people including you: invite teammates from the Team section.

What you get on {plan}:
{perks}

Reply with your most important site and I'll personally look over its first report.

{sig}`,
  },
  sprint_intake: {
    subject: "Fix Sprint booked: 3 quick questions",
    text: `Hi {name},

Thanks for booking a Fix Sprint. To get started, reply with:
1) The site URL (and the report link if you have one)
2) The access you can give us (CMS collaborator, DNS, or a Shopify staff account)
3) Any deadline we should know about

I'll confirm the exact scope within 1 business day, before any work starts.

Your project workspace, {workspaceName}, shows the sprint's progress, our notes and your before/after reports. Open it here (signs you straight in; the link works once and lasts 7 days):
{claimUrl}
After that: {workspaceUrl}

{sig}`,
  },
  leads_ready: {
    subject: "{count} new leads in {workspaceName}",
    text: `Hi {name},

This week's Leads pack is in: {count} online stores with a problem you fix, each with the evidence, the date we checked it, where to reach them and an opener in your voice.

{leadsUrl}

You never get the same store twice, and a store goes to at most three subscribers a month.

{sig}`,
  },
  // Build step 5: "Get this fixed" (leads/warm.ts).
  fix_confirm: {
    subject: "Confirm: get {domain} fixed",
    text: `Hi,

You asked us to pass your {domain} report to an agency in {country} that can fix what it found. Confirm here and we'll do it:
{confirmUrl}

The link works for {days} days. If you didn't ask for this, ignore this email and nothing is shared.

{sig}`,
  },
  fix_routed: {
    subject: "We've passed your {domain} request to {agency}",
    text: `Hi {name},

Your request for {domain} has gone to {agency}{agencyWebsite}. They have your report, your email and your note, and they'll write to you from their own address, usually within two working days, with what they'd do and what it costs.

You deal with them directly and you're under no obligation. {brand} doesn't do the work and takes nothing from you.

If you don't hear from them within three working days, reply to this email and we'll look into it.

{sig}`,
  },
  fix_expired: {
    subject: "About your {domain} request",
    text: `Hi {name},

We're sorry: no agency in {country} could take your {domain} request within {days} days, so we've closed it and deleted your details from it.

Your report and its fixes are still free, and each fix is written so you, or anyone helping you, can do it.

{sig}`,
  },
  warm_request: {
    subject: "A store owner asked for help: {domain}",
    text: `Hi {name},

{ownerName} asked for help fixing {domain} ({country}) and agreed to be contacted by one agency. That's you.

Email: {ownerEmail}
{note}
Their report, with the evidence: {reportUrl}

Please write to them within two working days, from your own address. They're expecting one email with what you'd do and what it costs. Other subscribers won't be sent this store for {holdDays} days.

It's also on your Leads page: {leadsUrl}

{sig}`,
  },
  widget_lead: {
    subject: "New lead from your website: {site} scored {score}/100",
    text: `Hi {name},

Someone just checked their website with the audit widget on your site.

Site: {site}
Email: {email}
{visitor}Score: {score}/100
Biggest leak: {top}

Their report, under your brand: {reportUrl}

{visitorName} saw the score and the top leaks, and agreed to hear from you about it. We haven't emailed them and won't. All widget leads: {widgetUrl}

{sig}`,
  },
  workspace_ready: {
    subject: "Your {brand} workspace: {workspaceName}",
    text: `Hi {name},

Here's a fresh link to your {brand} workspace, {workspaceName}. It signs you straight in, works once and lasts 7 days:
{claimUrl}

After that it lives at {workspaceUrl} (sign in with Whop or with this email address).

{sig}`,
  },
  workspace_invite: {
    subject: "{inviter} invited you to {workspaceName} on {brand}",
    text: `Hi,

{inviter} added you to the {workspaceName} workspace on {brand}, where the team runs website leak audits and monitors its sites.

Join here (the link works once and lasts 7 days):
{inviteUrl}

Not expecting this? Ignore it: nothing happens unless you click.

{sig}`,
  },
  sprint_update: {
    subject: "Fix Sprint update: {status}",
    text: `Hi {name},

Your Fix Sprint is now at: {status}.
{notes}
Details and reports are in your workspace: {workspaceUrl}

Questions? Just reply.

{sig}`,
  },
};

/** Onboarding for new free members, per audience (days 0 / 2 / 5). Day 0 is transactional; the rest are nurture. */
export const ONBOARDING: Record<Module, { day: number; tpl: Tpl }[]> = {
  ecom: [
    { day: 0, tpl: { subject: "Your store leak monitor is live", text: "Hi {name},\n\nYour monitor is set up and your first report is in the app: {appUrl}\n\nThe quickest win for most stores: compress the hero image and remove one app you no longer use. Both show up in the report if they apply to you.\n\n{sig}" } },
    { day: 2, tpl: { subject: "Which app is slowing your store down?", text: "Hi {name},\n\nMobile shoppers leave fast when a product page is slow. The free Shopify speed test shows which scripts and apps add the most weight: {site}/shopify-speed-test\n\n{sig}" } },
    { day: 5, tpl: { subject: "Check a competitor's store too", text: "Hi {name},\n\nThe same audit works on any store. Run it on your closest competitor and compare the two scores side by side, free: {site}/store-audit\n\n{sig}" } },
  ],
  saas: [
    { day: 0, tpl: { subject: "Your signup leak monitor is live", text: "Hi {name},\n\nYour first report is in the app: {appUrl}\n\nThe most common leak we find on SaaS sites is a signup form with too many fields. If yours has one, it's flagged with the exact count.\n\n{sig}" } },
    { day: 2, tpl: { subject: "Is your pricing page doing its job?", text: "Hi {name},\n\nThe free pricing page grader scores clarity, anchoring and plan count in a few seconds: {site}/pricing-page-grader\n\n{sig}" } },
    { day: 5, tpl: { subject: "Spot churn risk before it shows up in MRR", text: "Hi {name},\n\nThe free churn-risk scorer runs in your browser, so your CSV never leaves your machine: {site}/churn-risk-scorer\n\n{sig}" } },
  ],
  sales: [
    { day: 0, tpl: { subject: "Your pipeline leak monitor is live", text: "Hi {name},\n\nYour first report: {appUrl}\n\nIf your domain has no DMARC record, fix that first. It affects every email your reps send. Free checker: {site}/dmarc-checker\n\n{sig}" } },
    { day: 2, tpl: { subject: "Grade your cold email before you send it", text: "Hi {name},\n\nThe free cold email grader checks length, spam triggers, personalisation and the ask: {site}/cold-email-grader\n\n{sig}" } },
    { day: 5, tpl: { subject: "Prioritise a lead list in 30 seconds", text: "Hi {name},\n\nDrop a CSV into the lead list prioritiser. It runs in your browser: {site}/lead-list-prioritiser\n\n{sig}" } },
  ],
  agency: [
    { day: 0, tpl: { subject: "Your agency proof report is ready", text: "Hi {name},\n\nYour first report: {appUrl}\n\nTip: run a report on a prospect before your next sales call. Opening with three specific leaks beats opening with a case study.\n\n{sig}" } },
    { day: 2, tpl: { subject: "Stores that need your work, every Monday", text: "Hi {name},\n\nTightBucket Leads sends you online stores in your country with a problem you fix, each with the evidence and the date we checked, and a report under your own logo. The first 50 agencies pay $29 a month for life with code FOUNDING29: {leadsUrl}\n\n{sig}" } },
    { day: 5, tpl: { subject: "Earn 30% recommending TightBucket", text: "Hi {name},\n\nIf you'd rather refer clients than resell, our Whop affiliate program pays 30% recurring: {site}/partners\n\n{sig}" } },
  ],
};

/** Reply templates used by inbox triage when no LLM is available. */
export const REPLY_FALLBACK: Record<string, string> = {
  link_request: "Hi,\n\nHere it is: {reportUrl}\n\nNo login needed. The first finding is the quickest win, and each one comes with the evidence and the fix. If you'd rather hand it off, forward the link to whoever looks after your site.\n\n{sig}",
  pricing: "Hi,\n\nPricing is here: {site}/pricing\n\nShort version: audits and monthly monitoring of one site are free. For agencies, TightBucket Leads is $49/mo (stores with problems you fix, every week; the first 50 agencies pay $29/mo for life with code FOUNDING29) and Leads Pro is $99/mo (5 countries, exclusive claims and warm requests). Tell me what you need and I'll point you to the one that fits.\n\n{sig}",
  interested: "Hi,\n\nGreat. Which works better for you: I email over the top 3 fixes in order, or we do a 15-minute call?\n\n{sig}",
  question: "Hi,\n\nThanks for the question. I'll get back to you shortly with a proper answer.\n\n{sig}",
};
