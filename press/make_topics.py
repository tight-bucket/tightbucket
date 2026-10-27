"""One-off generator for press/topics.json (TightBucket's 4-audience library). Kept in the repo so
the library can be regenerated or extended in one place; the press reads topics.json only."""
import json
from pathlib import Path

V, L, P = "value", "longform", "promo"
T = []


def add(aud, kind, fmt, tid, title, angle, beats, tags=None, asset=None):
    t = {"id": tid, "kind": kind, "format": fmt, "audience": aud, "title": title, "angle": angle, "beats": beats}
    if tags:
        t["tags"] = tags
    if asset:
        t["asset"] = asset
    T.append(t)


# ---------------- e-commerce ----------------
E = "ecom"
add(E, V, "short", "shipping-shown-late", "Shipping cost shown late stalls the cart",
    "The first time a shopper sees delivery cost should not be the payment step.",
    ["Where delivery cost and time first appear on a typical product page", "Why a surprise at checkout reads as a trick even when the price is fair", "The one line under the price that answers it early"])
add(E, V, "short", "mobile-first-screen", "The first mobile screen does the selling",
    "Most shoppers judge the product page before they scroll once.",
    ["What must be visible before the first scroll: photo, price, delivery, add to cart", "Banners and pop-ups that push the button below the fold", "A two-minute phone check anyone can run on their own store"])
add(E, V, "short", "reviews-near-button", "Proof belongs next to the button",
    "Reviews at the bottom of the page arrive after the decision.",
    ["The moment of doubt is at the add-to-cart button", "A star summary and one real quote beside it", "Why a wall of reviews below the fold does less"])
add(E, V, "short", "returns-policy-clarity", "A returns policy is a sales page",
    "Shoppers read the returns line to decide whether trying is safe.",
    ["Where to show the returns window without a click", "Plain words beat legal phrasing for this one line", "Matching the policy page to what the product page promises"])
add(E, V, "short", "express-checkout", "Express checkout removes the typing",
    "Every field a phone user types is a chance to leave.",
    ["Wallet buttons on the product page and cart, not only at the end", "Guest checkout as the default path", "Auditing your checkout field count once a quarter"])
add(E, V, "short", "slow-apps-weight", "Every installed app adds weight",
    "Store apps keep loading scripts long after anyone remembers why they were installed.",
    ["How to list what loads on a product page", "Removing an app does not always remove its script", "A quarterly app review with one question: does this still earn its weight"])
add(E, V, "short", "product-schema", "Search results can show price and stock",
    "Structured data lets search engines show price, availability and rating under your link.",
    ["What product schema is in one sentence", "How to check whether your pages carry it", "Why mismatched schema and page price hurts more than none"])
add(E, V, "short", "size-guide-placement", "The size guide answers the real question",
    "Uncertainty about fit is a returns problem that starts as a conversion problem.",
    ["Put the size guide link next to the size selector", "One sentence on how the item fits beats a chart alone", "Track which products get the most fit questions"])
add(E, V, "longform", "store-leak-map", "A leak map for an online store",
    "Walk the path from ad click to paid order and mark every place a shopper can drain out.",
    ["Landing: speed, first screen, relevance to the ad", "Product page: price, delivery, proof, fit, returns", "Cart: surprises, coupon field, trust", "Checkout: fields, payment options, errors", "After the order: confirmation emails that land"],
    tags="ecommerce,shopify,conversion,webperf")
add(E, V, "longform", "weekly-store-check", "A 15-minute weekly store check",
    "Leaks come back after every theme update, app install and promotion; a short weekly routine catches them.",
    ["Phone check of the top three product pages", "Test order with a real card on the cheapest item", "Read the last week's abandoned-cart reasons if you collect them", "Look at page weight after any app change"],
    tags="ecommerce,shopify,productivity,conversion")
add(E, P, "short", "promo-store-audit", "Run the store leak audit on your own shop",
    "Point store owners at the free audit: one URL, the leaks ranked, evidence and a fix for each.",
    ["Name one leak it checks that owners rarely look at (delivery cost visibility)", "Free, no signup, about {{audit_seconds}} seconds", "Link once, plainly"], asset="{{ecom_url}}")
add(E, P, "short", "promo-shopify-app", "The leak check inside Shopify",
    "For Shopify owners: the free app checks speed, shipping clarity, reviews, express checkout and schema in the admin.",
    ["What it checks, in one line", "Leaks ranked by impact", "Free to install; weekly monitoring is a paid add-on"], asset="{{ecom_url}}")
add(E, P, "short", "promo-store-monitor", "Leaks come back after updates",
    "Monthly monitoring on the free plan, weekly on Pro, so a theme update cannot quietly undo a fix.",
    ["Why a one-time audit decays", "Free: monthly re-check of 1 site", "Pro {{pro_price}}: {{pro_sites}} sites weekly, alerts only when something breaks"], asset="{{ecom_url}}")
add(E, P, "short", "promo-store-sprint", "Have the top store leaks fixed for a fixed price",
    "The Fix Sprint: scoped in writing before paying, re-audited after, refund for anything undelivered.",
    ["For owners who would rather not touch the theme", "Fix Sprint {{sprint_price}}", "Start with the free audit so the scope is concrete"], asset="{{ecom_url}}")
add(E, P, "short", "promo-chrome-store", "See the score of any store page you open",
    "The free Chrome extension shows the score and top leaks of the page you are on, including competitors' pages.",
    ["Useful when comparing your product page with a rival's", "One click from the toolbar", "Free"], asset="{{tools_url}}")
add(E, P, "short", "promo-plans-store", "Free, Pro and Agency, side by side",
    "A plain summary of the plans for store owners deciding whether monitoring is worth it.",
    ["Free covers instant audits and 1 site monthly", "Pro {{pro_price}} for {{pro_sites}} sites weekly", "Checkout on Whop"], asset="{{ecom_url}}")

# ---------------- SaaS ----------------
S = "saas"
add(S, V, "short", "pricing-page-one-question", "A pricing page answers one question",
    "Visitors arrive at pricing asking which plan is for them, not what every plan contains.",
    ["Lead each plan with who it is for", "Move the feature matrix below the plan cards", "Make the recommended plan obvious without dark patterns"])
add(S, V, "short", "signup-field-count", "Every signup field needs a reason",
    "Fields you collect at signup are fields you could ask for after the first win.",
    ["List each field and what breaks if it is removed", "Company size and phone usually wait", "Progressive profiling inside the product"])
add(S, V, "short", "onboarding-email-spam", "Onboarding email in spam is a silent churn",
    "If the welcome email lands in spam, the trial starts with a dead end nobody reports.",
    ["SPF, DKIM and DMARC on the sending domain, in one sentence each", "Send a test to a fresh mailbox on the major providers", "Watch for a sudden drop in verify-email clicks"])
add(S, V, "short", "proof-near-cta", "Put proof next to the signup button",
    "Logos in the footer do not help the visitor hesitating at the call to action.",
    ["One short customer line beside the button", "Specific beats famous", "Rotate it to match the page the visitor came from"])
add(S, V, "short", "first-session-value", "The first session sets the trial",
    "A trial that starts with configuration starts with homework.",
    ["Find the smallest useful result a new account can reach", "Sample data or a template to get there faster", "Measure time to that result, not signups"])
add(S, V, "short", "demo-vs-trial-cta", "Two buttons, two buyers",
    "Self-serve visitors and committee buyers need different next steps on the same page.",
    ["Trial for the person who wants to try now", "Demo or call for the buyer who must convince others", "Label each so visitors pick themselves"])
add(S, V, "short", "slow-marketing-site", "The marketing site is part of the product",
    "A slow homepage tells a technical buyer something about the product before they sign up.",
    ["Check the homepage on a phone over mobile data", "Third-party scripts are the usual weight", "Load chat and analytics after the main content"])
add(S, V, "short", "changelog-trust", "A visible changelog is quiet proof",
    "Evaluators look for signs the product is alive.",
    ["Date the entries", "Link it from the footer and the pricing page", "Short, plain entries beat marketing copy"])
add(S, V, "longform", "saas-signup-leak-map", "Where SaaS signups leak before activation",
    "Trace the path from homepage to activated account and list the leaks at each step.",
    ["Homepage: clarity of who it is for, speed", "Pricing: plan fit, hidden costs", "Signup: fields, SSO options, error messages", "Verification: email deliverability", "First session: time to first result"],
    tags="saas,startup,conversion,growth")
add(S, V, "longform", "saas-email-auth-plain", "SPF, DKIM and DMARC for founders",
    "A plain explanation of email authentication for founders whose product emails must land.",
    ["What each record proves", "How to read your current records with a free checker", "A safe order to roll out DMARC", "Monitoring after changes"],
    tags="saas,email,deliverability,devops")
add(S, P, "short", "promo-saas-audit", "Audit your signup flow in {{audit_seconds}} seconds",
    "Point founders at the free SaaS signup audit: pricing clarity, form length, email authentication, proof placement.",
    ["Name one check founders rarely run (welcome email authentication)", "Free, no signup", "Link once"], asset="{{saas_url}}")
add(S, P, "short", "promo-dmarc-checker", "Check your sending domain for free",
    "The free DMARC/SPF/DKIM checker shows what your domain publishes and what is missing.",
    ["Runs in the browser", "Plain explanations next to each record", "Link once"], asset="{{tools_url}}")
add(S, P, "short", "promo-saas-monitor", "Catch a broken signup before users do",
    "Pro re-checks {{pro_sites}} sites weekly and alerts only when something breaks.",
    ["Why releases quietly break marketing pages", "Pro {{pro_price}} with API and exports", "Free plan covers 1 site monthly"], asset="{{saas_url}}")
add(S, P, "short", "promo-saas-graders", "Free graders for pricing and demo pages",
    "Paste a pricing page or demo form and get a plain checklist back.",
    ["Most run privately in the browser", "No signup", "Link once"], asset="{{tools_url}}")
add(S, P, "short", "promo-saas-sprint", "Fixed-price fixes for your signup flow",
    "The Fix Sprint for founders short on time: scoped before paying, re-audited after.",
    ["Start from the free audit", "Fix Sprint {{sprint_price}}", "Refund for anything undelivered"], asset="{{saas_url}}")
add(S, P, "short", "promo-plans-saas", "What each TightBucket plan covers",
    "A plain plan summary for founders.",
    ["Free: instant audits, 1 site monthly", "Pro {{pro_price}}: {{pro_sites}} sites weekly, API", "Checkout on Whop"], asset="{{saas_url}}")

# ---------------- sales ----------------
SL = "sales"
add(SL, V, "short", "dmarc-before-volume", "Authenticate before you add volume",
    "More cold email from an unauthenticated domain buys more spam-folder placement.",
    ["SPF, DKIM, DMARC as the floor", "A separate sending domain for outbound", "Check records after every tool change"])
add(SL, V, "short", "demo-form-friction", "The demo form is the last objection",
    "A prospect who reaches the demo form has already decided; the form can still talk them out of it.",
    ["Cut to the fields the first call needs", "Show what happens after submit", "Offer a calendar link instead of a callback promise"])
add(SL, V, "short", "speed-to-lead", "Follow-up speed is part of the pipeline",
    "An inbound request answered tomorrow competes with whoever answered today.",
    ["Route form submissions to a person, not a shared inbox", "An instant confirmation that sets the next step", "Measure response time weekly"])
add(SL, V, "short", "prospect-checks-site", "Prospects check your site before replying",
    "Before answering a cold email, many prospects look at the sender's website.",
    ["Does the homepage match the claim in the email", "Proof a stranger can verify", "A clear way to book or reply"])
add(SL, V, "short", "reply-rate-is-deliverability", "Low reply rates often start in the spam folder",
    "Copy gets blamed for problems that are really placement.",
    ["Seed tests across providers", "Watch bounces and complaints, not only replies", "Warm new domains slowly"])
add(SL, V, "short", "booking-page-clarity", "A booking page should answer three things",
    "Who the call is with, how long it takes, and what the prospect gets from it.",
    ["Put a face and a name on the page", "State the length", "One line on what they leave with"])
add(SL, V, "short", "case-study-format", "Case studies prospects actually read",
    "A wall of narrative loses to a before, a change and an after.",
    ["Lead with the problem in the customer's words", "One concrete change", "A result stated only as the customer stated it"])
add(SL, V, "short", "signature-links", "Your email signature is a landing page",
    "The links under every email get clicked more than most campaigns.",
    ["One link, the most useful page", "Check it loads fast on a phone", "Remove trackers that trip spam filters"])
add(SL, V, "longform", "pipeline-leak-map", "Where a B2B pipeline leaks before the first call",
    "Follow a prospect from cold email to booked meeting and mark each leak.",
    ["Sending domain: authentication and reputation", "The email: claims the site must back up", "The website: proof and clarity", "The form or calendar: friction", "Follow-up: speed and routing"],
    tags="sales,b2b,email,leadgen")
add(SL, V, "longform", "cold-email-deliverability-routine", "A monthly deliverability routine for sales teams",
    "Placement drifts as tools, volumes and domains change; a monthly routine catches it.",
    ["Record check on every sending domain", "Seed test and spam-folder review", "Bounce and complaint review", "Pausing a domain before it burns"],
    tags="sales,email,deliverability,b2b")
add(SL, P, "short", "promo-pipeline-audit", "Run the pipeline leak audit on your domain",
    "Point sales leaders at the free pipeline audit: email authentication, demo form, proof and booking path.",
    ["Name one check most teams skip (DMARC on the sending domain)", "Free, about {{audit_seconds}} seconds", "Link once"], asset="{{sales_url}}")
add(SL, P, "short", "promo-cold-email-grader", "Grade a cold email before it sends",
    "The free cold-email grader flags claims, length and spam-trigger patterns.",
    ["Runs in the browser", "No signup", "Link once"], asset="{{tools_url}}")
add(SL, P, "short", "promo-sales-dmarc", "Is your sending domain authenticated",
    "The free checker reads SPF, DKIM and DMARC for any domain in seconds.",
    ["Plain explanation per record", "Free", "Link once"], asset="{{tools_url}}")
add(SL, P, "short", "promo-sales-monitor", "Know when the demo page breaks",
    "Pro watches {{pro_sites}} sites weekly and alerts only when something breaks.",
    ["Forms break silently after site updates", "Pro {{pro_price}}", "Free covers 1 site monthly"], asset="{{sales_url}}")
add(SL, P, "short", "promo-sales-sprint", "Fixed-price fixes for the pipeline leaks",
    "The Fix Sprint: forms, authentication records and proof pages fixed for a price agreed up front.",
    ["Scoped in writing before paying", "Fix Sprint {{sprint_price}}", "Refund for anything undelivered"], asset="{{sales_url}}")
add(SL, P, "short", "promo-plans-sales", "Plans for sales teams",
    "Plain summary of Free, Pro and Agency for sales leaders.",
    ["Free audits, no signup", "Pro {{pro_price}}, Agency {{agency_price}}", "Checkout on Whop"], asset="{{sales_url}}")

# ---------------- agencies ----------------
A = "agency"
add(A, V, "short", "prospect-audit-opener", "Open with evidence, not a pitch",
    "A prospect reads a specific finding about their own site; they skim a capabilities deck.",
    ["One finding, the evidence, the fix", "Send it before asking for a call", "Let the prospect verify it themselves"])
add(A, V, "short", "reports-clients-read", "Reports clients actually read",
    "A client report is read in the first screen or not at all.",
    ["Lead with what changed and what it means", "Three items, not thirty", "Charts only where they answer a question"])
add(A, V, "short", "prove-the-work", "Prove the work moved something",
    "Clients renew when they can see before and after on their own site.",
    ["Capture the before state at kickoff", "Re-check the same points after delivery", "Show the comparison in the report"])
add(A, V, "short", "fixed-price-scoping", "Fixed-price work needs a written scope",
    "Scope creep is cheaper to prevent in the proposal than to argue about in week three.",
    ["List exactly what is in and out", "Define done as a check anyone can run", "Price changes need a new line item"])
add(A, V, "short", "white-label-consistency", "White-label means every touchpoint",
    "A report under your brand with someone else's footer link undoes the point.",
    ["Logo, colours and sender name match", "Links point to your domain", "Check the email the client receives"])
add(A, V, "short", "retainer-monitoring", "Monitoring turns projects into retainers",
    "A site that was fixed once drifts; watching it is a service clients understand.",
    ["Offer a monthly check after every project", "Alert the client only when something breaks", "Bundle a small fix allowance"])
add(A, V, "short", "niche-audit-offer", "A niche audit offer beats a general one",
    "An audit built for one kind of site speaks the prospect's language.",
    ["Pick one vertical you already serve", "Name the three leaks that vertical always has", "Use their words in the outreach"])
add(A, V, "short", "client-onboarding-checklist", "Onboard clients with a site baseline",
    "The first week is the only time you can record how things were before you touched them.",
    ["Speed, forms, email records, tracking", "Save it with dates", "Share it with the client on day one"])
add(A, V, "longform", "agency-evidence-pipeline", "An evidence-first pipeline for small agencies",
    "How a small agency can win work with prospect audits instead of pitch decks.",
    ["Picking prospects whose sites show fixable leaks", "Writing the first message around one finding", "The call: walk the evidence together", "Scoping fixed-price work from the audit", "Monitoring as the retainer"],
    tags="agency,marketing,sales,freelance")
add(A, V, "longform", "agency-reporting-system", "A reporting system clients renew for",
    "Reporting as a product: baseline, change, proof, next step.",
    ["Baseline at kickoff", "Monthly change log", "Before-and-after evidence", "Recommending the next piece of work"],
    tags="agency,reporting,clients,marketing")
add(A, P, "short", "promo-agency-audit", "Audit a prospect's site before the first message",
    "Point agency owners at the free agency audit: findings with evidence, ready to open a conversation.",
    ["One finding beats a deck", "Free, about {{audit_seconds}} seconds", "Link once"], asset="{{agency_url}}")
add(A, P, "short", "promo-agency-whitelabel", "White-label leak reports for client sites",
    "Agency plan: {{agency_sites}} monitored client sites, reports under your logo and colours, prospect audits.",
    ["Your brand on every report", "Agency {{agency_price}}", "Checkout on Whop"], asset="{{agency_url}}")
add(A, P, "short", "promo-agency-monitor", "Watch client sites without logging in to each",
    "Weekly checks across client sites, alerts only when something breaks.",
    ["Agency covers {{agency_sites}} client sites", "Exports and API", "Agency {{agency_price}}"], asset="{{agency_url}}")
add(A, P, "short", "promo-agency-chrome", "Score any prospect page from the toolbar",
    "The free Chrome extension shows the score and top leaks of the page you are on.",
    ["Useful during prospect research", "Free", "Link once"], asset="{{tools_url}}")
add(A, P, "short", "promo-agency-wordpress", "A leak monitor inside wp-admin",
    "The free WordPress plugin runs an audit in the dashboard and re-checks weekly.",
    ["Handy for client sites on WordPress", "Dashboard widget with the score", "Free"], asset="{{tools_url}}")
add(A, P, "short", "promo-plans-agency", "Plans for agencies",
    "Plain summary for agency owners comparing Pro and Agency.",
    ["Pro {{pro_price}}: {{pro_sites}} sites", "Agency {{agency_price}}: {{agency_sites}} client sites, white-label", "Checkout on Whop"], asset="{{agency_url}}")

if __name__ == "__main__":
    ids = [t["id"] for t in T]
    assert len(ids) == len(set(ids)), "duplicate topic ids"
    Path(__file__).with_name("topics.json").write_text(json.dumps(T, indent=1, ensure_ascii=False) + "\n")
    print(len(T), "topics")
