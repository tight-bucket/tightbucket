#!/usr/bin/env node
// Creates (or resets) a complimentary customer account for the /app portal: no Whop purchase, plan set directly.
// Comped accounts are excluded from revenue/conversion numbers and are never touched by Whop webhooks.
//
//   node scripts/comp-member.mjs --email you@example.com [--plan agency|pro|leads|leads_pro] [--name "Sam"] [--password "…"] [--remote]
//
// Without --remote it writes to the local dev database. Re-running for the same email resets the password and
// signs that account out everywhere. Credentials are printed and saved to .owner-login/ (git-ignored): put them in
// your password manager, then delete the file. Sign in at <SITE_URL>/app/ with the email + password, or ask for an
// email link, or (once the Whop OAuth app is set up) "Sign in with Whop" using the same verified email.
import { webcrypto as crypto } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const remote = args.includes("--remote");

const email = (opt("--email") || "").trim().toLowerCase();
const plan = opt("--plan") || "agency";
const name = (opt("--name") || "").trim();
if (!/^[^@\s<>"']+@[^@\s<>"']+\.[a-z]{2,}$/i.test(email)) { console.error("Give a valid --email"); process.exit(1); }
if (!["pro", "agency", "leads", "leads_pro"].includes(plan)) { console.error("--plan must be pro, agency, leads or leads_pro"); process.exit(1); }
if (!/^[\p{L}\p{N} .'-]{0,60}$/u.test(name)) { console.error("--name: letters, numbers, spaces, . ' - only (max 60)"); process.exit(1); }

const ALPHA = "abcdefghjkmnpqrstuvwxyzACDEFGHJKLMNPQRTUVWXY34679"; // same readable alphabet as owner-login.mjs
function randomPassword() {
  const out = [];
  const bytes = crypto.getRandomValues(new Uint8Array(64));
  let i = 0;
  for (let g = 0; g < 4; g++) {
    let s = "";
    while (s.length < 5) { const b = bytes[i++]; if (b < 245) s += ALPHA[b % ALPHA.length]; if (i >= bytes.length) { crypto.getRandomValues(bytes); i = 0; } }
    out.push(s);
  }
  return out.join("-");
}
async function hashPassword(password, iterations = 100_000) { // same format as worker/src/admin/owner-auth.ts
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const hash = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256));
  return `pbkdf2$${iterations}$${Buffer.from(salt).toString("base64")}$${Buffer.from(hash).toString("base64")}`;
}

const password = opt("--password") || randomPassword();
if (password.length < 10) { console.error("Password must be at least 10 characters."); process.exit(1); }
const hash = await hashPassword(password);
const lit = (v) => (v === null ? "NULL" : `'${String(v).replace(/'/g, "''")}'`); // inputs are validated above; quotes doubled anyway

const sql = [
  `INSERT INTO members (whop_user_id, email, name, plan, status, comped, comp_plan, password_hash)
   SELECT NULL, ${lit(email)}, ${lit(name || null)}, ${lit(plan)}, 'active', 1, ${lit(plan)}, ${lit(hash)}
   WHERE NOT EXISTS (SELECT 1 FROM members WHERE lower(email) = ${lit(email)} AND comped = 1);`,
  `UPDATE members SET plan = ${lit(plan)}, comp_plan = ${lit(plan)}, status = 'active', password_hash = ${lit(hash)}, session_ver = session_ver + 1,
     name = COALESCE(${lit(name || null)}, name), updated_at = datetime('now')
   WHERE lower(email) = ${lit(email)} AND comped = 1;`,
].join("\n");

const wranglerArgs = ["wrangler", "d1", "execute", "tightbucket", remote ? "--remote" : "--local", ...(remote ? [] : ["-c", "wrangler.dev.toml"]), "--command", sql];
execFileSync("npx", wranglerArgs, { cwd: join(ROOT, "worker"), stdio: ["ignore", "ignore", "inherit"] });

const site = (process.env.SITE_URL || (remote ? "https://0x.tightbucket.workers.dev" : "http://localhost:8787")).replace(/\/$/, "");
const text = `${plan[0].toUpperCase() + plan.slice(1)} customer account (complimentary)
Sign in:  ${site}/app/
Email:    ${email}
Password: ${password}
(Or use "Email me a sign-in link" with the same address.)
`;
mkdirSync(join(ROOT, ".owner-login"), { recursive: true });
const file = join(ROOT, ".owner-login", `customer-${email.replace(/[^a-z0-9]+/g, "_")}.txt`);
writeFileSync(file, text, { mode: 0o600 });
console.log(`\n${text}\nSaved to ${file}. Store it in your password manager, then delete the file.`);
