=== TightBucket Leak Monitor ===
Contributors: tightbucket
Tags: conversion, speed, audit, dmarc, seo
Requires at least: 6.0
Tested up to: 7.1
Requires PHP: 7.4
Stable tag: 1.0.0
License: GPLv2 or later
License URI: https://www.gnu.org/licenses/gpl-2.0.html

Find what's costing your site leads and sales: mobile speed, forms, pricing, proof and email deliverability. Weekly re-check included.

== Description ==

You pay to get visitors, then lose them to slow pages, confusing pricing, long forms and emails stuck in spam. TightBucket Leak Monitor checks your site in about 20 seconds and shows the leaks ranked by impact, each with the evidence we found and a one-line fix.

**What it checks**

* Mobile speed, using Google PageSpeed Insights field and lab data
* Forms, pricing clarity, calls to action and trust proof
* SPF, DKIM and DMARC email authentication for your domain
* Store basics for shops: shipping and returns clarity, reviews and product schema

**What you get**

* A Bucket Score out of 100: Watertight, Tight, Leaky or Pouring out
* The top leaks, in the order to fix them
* A link to the full public report with all the evidence
* An optional weekly re-check, with changes shown in a dashboard widget

Everything in this plugin is free. If you have a paid TightBucket plan you can paste your API key for higher limits and report history, but no feature here is locked behind it.

== External services ==

This plugin relies on the TightBucket API (https://tightbucket.pages.dev), a third-party service run by the plugin's author, to perform audits.

* **What is sent:** your site's public home URL and the audit type you selected, plus your API key if you entered one. No users, posts, personal data or site content are sent.
* **When:** only when an administrator clicks "Run my free audit" / "Check again now", and once a week if the weekly re-check is enabled (it is on by default and can be turned off in Tools → TightBucket).
* **What happens next:** TightBucket fetches your public pages and DNS records (as any visitor could) and stores the resulting report at a public, unguessable link for 24 months.

Terms of service: https://tightbucket.pages.dev/terms
Privacy policy: https://tightbucket.pages.dev/privacy

== Installation ==

1. Install from Plugins → Add New (search "TightBucket"), or upload the zip, then activate.
2. Go to Tools → TightBucket and click "Run my free audit".
3. Optional: choose the audit type that fits your site and keep the weekly re-check on.

== Frequently Asked Questions ==

= Does it slow my site down? =

No. Nothing runs on your public pages. The audit runs on TightBucket's servers and the plugin only stores the latest result.

= Do I need an account? =

No. The free limit is 5 audits a day per site, far more than the weekly re-check needs.

= Why is a finding wrong? =

Heuristics can be wrong, which is why every finding shows its evidence. Reply to any TightBucket email or write to hello@tightbucket.com and we'll look at it.

= What does uninstalling remove? =

All plugin settings, the stored result and the scheduled weekly check.

== Screenshots ==

1. Your Bucket Score with the leaks to plug, in order.
2. The dashboard widget.

== Changelog ==

= 1.0.0 =
* First public release.
