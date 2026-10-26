#!/usr/bin/env node
// LOCAL ONLY. Fills the local dev database with a believable day of pipeline activity so screenshots, guides and
// demos show real UI with real audits (not empty states). Audits are run for real by the local engine.
//
//   npm run dev            (in another terminal)
//   node scripts/seed-demo.mjs [http://localhost:8787]
//
// Refuses to run against anything that isn't localhost. Re-running is safe (it clears the previous demo rows).
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const base = process.argv[2] || "http://localhost:8787";
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base)) { console.error("seed-demo only runs against a local dev server."); process.exit(1); }
const worker = join(dirname(fileURLToPath(import.meta.url)), "../worker");
const sql = (q) => {
  const f = join(tmpdir(), `seed-${process.pid}.sql`);
  writeFileSync(f, q);
  return execFileSync("npx", ["wrangler", "d1", "execute", "tightbucket", "--local", "-c", "wrangler.dev.toml", "--file", f, "--json"], { cwd: worker, encoding: "utf8", env: { ...process.env, CI: "1" } });
};
const rows = (q) => { const out = JSON.parse(sql(q)); return out[out.length - 1]?.results ?? []; };
const s = (v) => (v == null ? "NULL" : `'${String(v).replace(/'/g, "''")}'`);

// Public demo/test sites only, plus our own: no third-party business is scored in our marketing.
const SITES = [
  { domain: "hydrogen.shop", module: "ecom", name: "Hydrogen demo store (Shopify)" },
  { domain: "tightbucket.attestos.workers.dev", module: "saas", name: "TightBucket" },
  { domain: "example.com", module: "sales", name: "Example Corp" },
  { domain: "example.org", module: "agency", name: "Example Agency" },
];

console.log("Resetting anonymous limits and previous demo rows…");
sql(`DELETE FROM usage WHERE key LIKE 'ip:%';
DELETE FROM touches WHERE body LIKE '%[demo]%' OR variant = 'demo';
DELETE FROM email_threads WHERE gmail_message_id LIKE 'demo-%';
DELETE FROM community_items WHERE url LIKE 'https://www.reddit.com/r/%/demo_%';
DELETE FROM content_items WHERE source_ref = 'demo';
DELETE FROM monitors WHERE member_id IN (SELECT id FROM members WHERE whop_user_id LIKE 'user_demo_%');
DELETE FROM members WHERE whop_user_id LIKE 'user_demo_%';`);

const slugs = {};
for (const site of SITES) {
  process.stdout.write(`Auditing ${site.domain} (${site.module})… `);
  const r = await fetch(`${base}/api/audit`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `10.9.0.${Object.keys(slugs).length + 1}` }, body: JSON.stringify({ url: site.domain, module: site.module }) });
  const d = await r.json().catch(() => ({}));
  if (!d.slug) { console.log("failed:", r.status, d.error || ""); continue; }
  slugs[site.domain] = d.slug;
  console.log(d.slug, "score", d.score);
}

const today = new Date().toISOString().slice(0, 10);
let q = "";
for (const site of SITES) {
  const slug = slugs[site.domain];
  q += `INSERT INTO companies (domain, name, audience, source, priority, status) VALUES (${s(site.domain)}, ${s(site.name)}, ${s(site.module)}, 'manual', 0.8, 'queued')
    ON CONFLICT(domain) DO UPDATE SET name = excluded.name, audience = excluded.audience;\n`;
  if (slug) q += `UPDATE audits SET company_id = (SELECT id FROM companies WHERE domain = ${s(site.domain)}) WHERE slug = ${s(slug)};\n`;
}
const msg = (co, n) => `Hi {firstName}, I ran a free leak check on ${co}: ${n} things are quietly costing you buyers, each with the evidence and a one-line fix. Want the link? No pitch, it's yours either way.`;
const touches = [["hydrogen.shop", "queued", 3], ["example.com", "accepted", 4], ["example.org", "queued", 5]];
for (const [d, st, n] of touches) if (slugs[d]) q += `INSERT INTO touches (company_id, channel, step, variant, audit_slug, body, status, queued_for) VALUES ((SELECT id FROM companies WHERE domain = ${s(d)}), 'linkedin', 1, 'demo', ${s(slugs[d])}, ${s(msg(SITES.find((x) => x.domain === d).name, n))}, ${s(st)}, ${s(today)});\n`;

q += `INSERT INTO email_threads (gmail_message_id, gmail_thread_id, from_email, subject, snippet, intent, suggested_reply, status) VALUES
 ('demo-1', 'demo-t1', 'maria@northwind-outdoor.example', 'Re: 3 leaks on your product pages', 'Thanks, this is useful. Shipping costs being hidden is a fair point. Does Pro watch competitors too?', 'pricing', 'Hi Maria, yes: Pro monitors 5 sites weekly, so add two competitors next to your store and you will see when they change. It is $39/month on Whop, cancel any time. Want me to set the first three up for you?', 'new'),
 ('demo-2', 'demo-t2', 'dev@brightlane.example', 'Re: your Pipeline Leak Audit', 'Can you send the report link again? I lost it.', 'link_request', 'Of course, here it is again. The DMARC fix is the quickest win: one DNS record, about five minutes.', 'drafted'),
 ('demo-3', 'demo-t3', 'sam@corkboard.example', 'Re: agency proof audit', 'Not right now, maybe next quarter.', 'not_now', 'No problem at all. I will leave it there. Your report stays live if you want it later.', 'new');
INSERT INTO community_items (source, url, title, module, matched_terms, suggested_answer, status) VALUES
 ('reddit', 'https://www.reddit.com/r/shopify/demo_1', 'Store gets traffic but almost no sales. What am I missing?', 'ecom', 'traffic,no sales', 'Three things to check first: is shipping cost visible near the price, does the product page load in under 2.5s on mobile, and is there an express checkout button? Those three cover most of the drop-off I see.', 'new'),
 ('reddit', 'https://www.reddit.com/r/SaaS/demo_2', 'Trial signups dropped after we redesigned pricing', 'saas', 'pricing,signups', 'Compare the field count on the old and new signup form, and check whether the free trial or no-card message is still next to the button. Those two changes explain most redesign drops.', 'new'),
 ('reddit', 'https://www.reddit.com/r/sales/demo_3', 'Our cold emails started landing in spam', 'sales', 'spam,deliverability', 'Check SPF, DKIM and DMARC on the sending domain first. Gmail and Yahoo require all three for bulk senders since 2024.', 'new');
INSERT INTO content_items (channel, body, status, source_ref) VALUES
 ('linkedin', 'We audited 200 store product pages this month. 61% hide the shipping cost until checkout. That is the single most common leak we find, and it takes ten minutes to fix.', 'draft', 'demo'),
 ('x', 'Your demo form has 9 fields. Every field after 4 costs you meetings. Cut, enrich, or ask after the call.', 'draft', 'demo'),
 ('newsletter', 'This week: the three leaks every SaaS pricing page has, and the one-line fix for each.', 'draft', 'demo');
INSERT INTO members (whop_user_id, whop_membership_id, email, name, plan, status, audience, branding_json) VALUES
 ('user_demo_agency', 'mem_demo_agency', 'jordan@brightlane.example', 'Jordan Rivera', 'agency', 'active', 'agency', ${s(JSON.stringify({ name: "Brightlane Digital", color: "#4F46E5", website: "https://brightlane.example", logoUrl: "" }))}),
 ('user_demo_pro', 'mem_demo_pro', 'maria@northwind-outdoor.example', 'Maria Chen', 'pro', 'active', 'ecom', NULL),
 ('user_demo_free', NULL, 'alex@example.com', 'Alex Kim', 'free', 'active', 'saas', NULL);
`;
for (const [who, list] of [["user_demo_agency", SITES], ["user_demo_pro", SITES.slice(0, 2)]]) {
  for (const site of list) {
    const slug = slugs[site.domain];
    if (!slug) continue;
    q += `INSERT INTO monitors (member_id, url, domain, module, last_score, last_slug, last_run) SELECT (SELECT id FROM members WHERE whop_user_id = '${who}'), ${s("https://" + site.domain + "/")}, ${s(site.domain)}, ${s(site.module)}, score, slug, datetime('now') FROM audits WHERE slug = ${s(slug)};\n`;
  }
}
// The members' recent reports: the same real audits, attributed to them.
// Pro member owns the store + SaaS reports (TightBucket-branded); the Agency member owns the white-labelled ones.
const own = (who, domains) => `UPDATE audits SET member_id = (SELECT id FROM members WHERE whop_user_id = '${who}'), source = 'member' WHERE slug IN (${domains.map((d) => s(slugs[d] || "")).join(",")});\n`;
q += own("user_demo_pro", ["hydrogen.shop", "tightbucket.attestos.workers.dev"]) + own("user_demo_agency", ["example.com", "example.org"]);
sql(q);

console.log("\nSeeded:", rows("SELECT (SELECT COUNT(*) FROM touches) t, (SELECT COUNT(*) FROM email_threads) e, (SELECT COUNT(*) FROM community_items) c, (SELECT COUNT(*) FROM content_items) ci, (SELECT COUNT(*) FROM members) m, (SELECT COUNT(*) FROM monitors) mo")[0]);
writeFileSync(join(tmpdir(), "tb-demo-slugs.json"), JSON.stringify(slugs));
console.log("Report slugs:", slugs);
