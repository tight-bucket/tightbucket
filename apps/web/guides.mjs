// User guides (help centre). Every screenshot is a real capture (scripts/screenshots.mjs). Rendered as web pages
// (/guides/<slug>) by build-web and printed to PDF (/downloads/guides/<slug>.pdf) by scripts/guides-pdf.mjs.
import { brand } from "../../brand/index.mjs";

const N = brand.name, S = brand.scoreName;
const shot = (name, caption) => ({ shot: name, caption });

export const GUIDES = [
  {
    slug: "getting-started", product: "free", title: "Getting started: your first leak audit", minutes: 3,
    summary: `Run a free audit, read the report and fix the first leak. No account needed.`,
    sections: [
      { h: "1. Pick the audit for your business", body: `<p>${N} has four audits that share the same engine but look for different leaks. Choose the one that matches how your site makes money:</p>
<ul><li><b>Store Leak Audit</b>: online stores (Shopify, WooCommerce, any platform).</li><li><b>SaaS Signup Leak Audit</b>: software with self-serve signup or trials.</li><li><b>Pipeline Leak Audit</b>: B2B companies that book demos or calls.</li><li><b>Agency Proof Audit</b>: agencies and freelancers who win clients through their site.</li></ul>`, ...shot("audit-ecom", "Each audit page lists exactly what it checks.") },
      { h: "2. Enter your address and run it", body: `<p>Type your website (for example <code>yourstore.com</code>) and press <b>Check my bucket</b>. The audit reads your public pages, Google PageSpeed (mobile) and your DNS, the same way a visitor's browser would. It takes about 20 seconds. You can run 5 free audits a day without signing up.</p>`, ...shot("home", "The home page audit form. Choose what kind of site it is, then run the check.") },
      { h: "3. Read your report", body: `<p>Your report opens at a private, unguessable link. At the top is your <b>${S}</b> out of 100 and its band:</p>
<p>${brand.scoreBands.map((b) => `<b>${b.min}+ ${b.label}</b>`).join(" · ")}</p>
<p>Below it, <b>Plug this first</b> shows the single fix with the biggest impact.</p>`, ...shot("report", "A real report: score, band, summary and the first leak to plug.") },
      { h: "4. Work through the leaks in order", body: `<p>Leaks are ranked by impact. Each one shows <b>what we found</b> (the evidence: a field count, a DNS record, a PageSpeed number), <b>why it matters</b>, and <b>a one-line fix</b>. If a finding looks wrong, the evidence lets you check it yourself.</p>`, ...shot("report-leaks", "Every leak shows its evidence and a one-line fix.") },
      { h: "5. Keep the leaks from coming back", body: `<p>Sites change every week: a new app, a theme update, an expired DNS record. Join ${N} Free on Whop to have one site re-checked every month and get an email only when something breaks.</p>
<p><a class="btn" href="/go/free?src=guide">Monitor one site free</a> <a class="btn alt" href="/products">See all products</a></p>` },
    ],
    faq: [["Do you need access to my site?", "No. We only read public pages and public DNS. No login, install or tracking code."], ["Is my report public?", "It's at an unguessable link and marked noindex. Anyone you share the link with can see it."], ["Why did my score change between runs?", "PageSpeed numbers vary from run to run. Everything else changes only when your site changes."]],
  },
  {
    slug: "member-dashboard", product: "whop-app", title: "Your member dashboard and team workspace", minutes: 5,
    summary: `TightBucket Leads and Leads Pro come with your own team workspace: your weekly Leads, audits, monitored sites, white-label reports, exports and your API key, shared with the people you invite. Open it from Whop or on our site.`,
    sections: [
      { h: "Open the dashboard", body: `<p>When you buy Leads or Leads Pro, we set up your <b>team workspace</b> straight away and email you a link that signs you in (it works once and lasts 7 days). After that, open it either way:</p>
<ul><li><b>From Whop:</b> open your ${N} membership on <b>whop.com</b>, open the <b>${N}</b> app and press <b>Open workspace</b>.</li><li><b>On our site:</b> go to <b>/app/</b> and sign in with Whop, or with your email address (we send a one-time link). You can also set a password under <b>Account</b>.</li></ul>
<p>Only the newest sign-in link works. If an older one says it has expired, request a fresh one from the sign-in page.</p>
<p>The header shows your plan, how many audits you've used this period and how many monitored sites you have. <b>Billing, receipts and cancellation</b> live in your Whop account under <a href="https://whop.com/@me/settings/memberships" rel="noopener">Memberships</a>.</p>`, ...shot("whop-dashboard", "The member dashboard: plan, usage meters and the set-up checklist.") },
      { h: "Your Leads", body: `<p>Open <b>Leads</b> in your workspace. First choose your <b>country</b> (Leads: one; Leads Pro: up to five) and the <b>work you do</b>, and accept the short honest-use terms. Your first pack follows straight away, then a new one every Monday.</p>
<p>Each lead shows the store, the one problem it has that you fix, the <b>evidence and the date</b> we checked, where to reach the store (the inbox it publishes on its own site; for EU and UK stores, a link to its contact page), and a text-only opener to edit. <b>Open report</b> shows the store's report under your logo once you set up White-label. Mark each lead as you go, and download the week as CSV.</p>
<p>On <b>Leads Pro</b> you can <b>claim</b> a store for 30 days so no other subscriber is sent it (up to 25 at a time), and <b>warm requests</b> appear at the bottom: store owners in your countries who asked for help on their report.</p>
<p>Leads Pro also includes the <b>audit widget</b>: at the bottom of Leads press <b>Set up</b>, list your own website, choose whether to ask for an email address, add your own button (for example a booking link) and paste the two-line snippet where it should appear. Visitors check their store there and see the result under your brand; each one appears under <b>Leads from your widget</b> (and by email, if you leave that on), with a CSV. It only shows on the sites you list, up to 300 checks a month.</p>`, ...shot("leads", "The Leads page: this week's counters, your settings and each store with its problem and evidence (store details blurred here).") },
      { h: "Run an audit", body: `<p>Enter any site, choose the audit type and press <b>Check it</b>. Member audits use your plan's allowance (Free 3 a month, Leads 100, Leads Pro 300) and get AI-written summaries. The report opens from <b>Recent reports</b>.</p>` },
      { h: "Monitor sites", body: `<p>Add your own site first, then a competitor or two. Paid plans re-check monitored sites weekly (Free: monthly). You only get an email when something changes, with the new leak and its fix. Remove a site any time to free the slot.</p>`, ...shot("whop-agency", "Monitored sites with their latest score, last check and report link.") },
      { h: "Export and use the API", body: `<p>On paid plans, <b>Export CSV</b> downloads every finding from your recent reports (one row per check). Your <b>API key</b> lets the Chrome extension, the WordPress plugin or your own scripts run audits on your plan: <code>POST /api/v1/audits</code> with the header <code>x-api-key</code>.</p>` },
      { h: "Free tools and downloads", body: `<p>The <b>Tools</b> section links the Chrome extension, WordPress plugin, Shopify app and the free tools. Paste your API key into the extension or plugin and their audits count against your plan.</p>`, ...shot("whop-tools", "Free tools and downloads, right from the dashboard.") },
      { h: "Invite your team", body: `<p>Your workspace has room for <b>3 people on Leads</b> and <b>10 on Leads Pro</b>, you included. In <b>Team</b>, type a teammate's email and press <b>Send invite</b>. They get a link that lasts 7 days and opens the workspace. They don't need a Whop account.</p>
<p>Teammates can run audits, add and remove monitored sites and export reports. <b>Billing, white-label branding, the API key and the team list stay with you</b>, the owner. You can remove a teammate or withdraw an invite at any time, and rename the workspace from the same card. If your plan ends, teammates see a paused page until you renew.</p>`, ...shot("portal-team", "The Team card: seats used, roles, and the invite form.") },
      { h: "Share and earn", body: `<p>Your referral link gives you <b>+1 monitored site</b> for every person who joins through it and starts a paid plan, up to 10. Prefer cash? The Whop affiliate program pays 30% recurring.</p>` },
    ],
    faq: [["How do I cancel?", "In Whop: whop.com → Settings → Memberships → TightBucket → Cancel. You keep access until the end of the paid period."], ["Can I change plan?", "Yes. Use Upgrade in the dashboard header, or change plan in Whop. Your sites and reports stay."]],
  },
  {
    slug: "white-label", product: "leads", title: "White-label reports (Leads plans)", minutes: 3,
    summary: `Put your agency's name, logo and colour on every report, then use them for client check-ups and prospect outreach.`,
    sections: [
      { h: "Set your branding", body: `<p>In the dashboard, open <b>White-label</b>. Enter your agency name, a logo URL (https), your brand colour (hex, e.g. <code>#4F46E5</code>) and your website, then <b>Save branding</b>.</p>`, ...shot("whop-agency-branding", "White-label settings in the dashboard.") },
      { h: "Run reports under your brand", body: `<p>Every audit you run from the dashboard from then on shows <b>your</b> brand at the top and no mention of ${N}. Send the link to clients, or print it to PDF from the browser (the report has a print layout).</p>`, ...shot("report-whitelabel", "A white-labelled report: the agency's name replaces ours.") },
      { h: "Monitor client sites", body: `<p>Leads includes 5 monitored sites and Leads Pro 25. Add each client's site; they're re-checked weekly and you're emailed when a score drops, so you can tell the client before they notice.</p>` },
      { h: "Use reports to win clients", body: `<p>Run the audit on a prospect's site, then lead with one specific finding and its evidence, for example: <i>"Your demo form asks for 9 fields; here's the report."</i> It's useful on its own, which is why it gets replies.</p>` },
    ],
  },
  {
    slug: "chrome-extension", product: "chrome", title: "Chrome extension: install and use", minutes: 2,
    summary: `Check the ${S} of any site you're on with one click.`,
    sections: [
      { h: "Install", body: `<p><b>From the Chrome Web Store</b> (when listed): open the listing and press <b>Add to Chrome</b>.</p>
<p><b>From the download</b> (works today):</p><ol><li>Download the zip from <a href="/downloads#chrome">Free downloads</a> and unzip it.</li><li>Open <code>chrome://extensions</code> and switch on <b>Developer mode</b> (top right).</li><li>Press <b>Load unpacked</b> and choose the unzipped folder.</li><li>Pin ${N} from the puzzle-piece menu so it's always one click away.</li></ol>` },
      { h: "Audit the page you're on", body: `<p>Open any public website, click the ${N} icon, check the audit type (it remembers your choice per site) and press <b>Check this site</b>. You'll see the score, band and top leaks; <b>Full report with fixes</b> opens the report with evidence.</p>`, ...shot("chrome-popup", "The popup on a real store: score, band and the top three leaks.") },
      { h: "Use your plan (optional)", body: `<p>Members can paste their API key (from the Whop dashboard) via the <b>API key</b> link at the bottom of the popup. Audits then use your plan instead of the 5-a-day anonymous limit.</p>`, ...shot("chrome-options", "Options: paste your API key to use your plan.") },
      { h: "Privacy", body: `<p>The extension reads the current tab's address only when you click it, and talks to one server: ours. No browsing history, no page content, no tracking.</p>` },
    ],
  },
  {
    slug: "wordpress-plugin", product: "wordpress", title: "WordPress plugin: install and use", minutes: 2,
    summary: `A free audit inside wp-admin, a weekly re-check and a dashboard widget with your score.`,
    sections: [
      { h: "Install", body: `<ol><li>Download the plugin zip from <a href="/downloads#wordpress">Free downloads</a> (or search "${brand.integrations.wordpress}" in <b>Plugins → Add New</b> once it's listed on WordPress.org).</li><li>In wp-admin go to <b>Plugins → Add New → Upload Plugin</b>, choose the zip and press <b>Install Now</b>.</li><li>Press <b>Activate</b>.</li></ol>` },
      { h: "Run your first audit", body: `<p>Open <b>Tools → ${N}</b>, choose your audit type under <b>Settings</b> and press <b>Run my free audit</b>. About 20 seconds later you'll see your score and the leaks to plug, in order, with a link to the full report.</p>`, ...shot("wp-admin", "Tools → TightBucket in a real WordPress 7.1 install.") },
      { h: "Weekly re-check and dashboard widget", body: `<p>Leave <b>Weekly re-check</b> on and WordPress re-runs the audit every week (WP-Cron). The <b>${N}: ${S}</b> widget on your dashboard shows the latest score, so a drop is the first thing you see.</p>`, ...shot("wp-widget", "The dashboard widget shows the latest score.") },
      { h: "Use your plan (optional)", body: `<p>Paste your API key (Whop dashboard → API) into <b>API key</b> for higher limits and report history. Every feature works without one.</p>` },
    ],
  },
  {
    slug: "shopify-app", product: "shopify", title: "Shopify app: install and use", minutes: 2,
    summary: `The Store Leak Audit inside your Shopify admin, with weekly monitoring on Pro.`,
    sections: [
      { h: "Install", body: `<p>Open the ${N} listing in the Shopify App Store and press <b>Install</b>. Shopify asks you to approve read access to your store's basic details; nothing else.</p><p class="small muted">Until the listing is live, run the same audit on the web: <a href="/store-audit">Store Leak Audit</a>.</p>` },
      { h: "Your store's audit", body: `<p>Open the app from <b>Apps → ${N}</b>. It audits your primary domain automatically: score, band, summary and the top leaks, each with a fix. <b>Full report with evidence</b> opens the complete report.</p>`, ...shot("shopify-app", "The embedded app, auditing a real Shopify demo store.") },
      { h: "Pro: weekly monitoring", body: `<p>Press <b>Start Pro</b> to approve the subscription in Shopify ($19/month, 7-day free trial, billed by Shopify). The app then re-checks your store every week and emails you when the score drops.</p>` },
    ],
  },
  {
    slug: "free-tools", product: "tools", title: "The free tools", minutes: 3,
    summary: `Seven tools and three calculators. Most run entirely in your browser.`,
    sections: [
      { h: "DMARC, SPF & DKIM checker", body: `<p>Enter your domain to grade the three records Gmail and Yahoo require from bulk senders. Each line shows the record we found and what to fix.</p>`, ...shot("tool-dmarc", "The DMARC checker on example.com.") },
      { h: "Graders (private)", body: `<p>The <b>Pricing Page</b>, <b>Demo Form</b> and <b>Cold Email</b> graders score text you paste or fields you tick, in your browser. Nothing is uploaded unless you press an AI-suggestion button.</p>`, ...shot("tool-grader", "Cold Email Grader: spam triggers, leftover merge tags, link count and CTA friction.") },
      { h: "CSV tools (private)", body: `<p><b>Churn Risk Scorer</b> and <b>Lead List Prioritiser</b> read a CSV export and score every row in your browser. The file never leaves your computer. Download the scored CSV when done.</p>` },
      { h: "Calculators", body: `<p>Cart abandonment, SaaS churn cost and pipeline velocity: plug in your numbers to put a dollar figure on a leak.</p>`, ...shot("tool-calculator", "Cart Abandonment Revenue Calculator.") },
      { h: "Open the tools", body: `<p><a class="btn" href="/products#tools">All free tools</a></p>` },
    ],
  },
];
export const guideBySlug = Object.fromEntries(GUIDES.map((g) => [g.slug, g]));
