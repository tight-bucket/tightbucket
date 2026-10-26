#!/usr/bin/env node
// Creates the cockpit owner login: a strong password + an authenticator (TOTP) secret.
//
//   node scripts/owner-login.mjs              → prints the password, writes the QR code, prints the secrets
//   node scripts/owner-login.mjs --set        → same, and stores both as Worker secrets via wrangler
//   node scripts/owner-login.mjs --password "my own passphrase" [--set]
//   node scripts/owner-login.mjs --no-totp [--set]   → password only (no authenticator); --set also deletes OWNER_TOTP_SECRET
//
// Output goes to .owner-login/ (git-ignored). Scan qr.png with Google Authenticator / 1Password / Authy / Aegis,
// put the password in your password manager, then DELETE the folder. Re-running rotates both factors and
// signs every existing cockpit session out.
import { webcrypto as crypto } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import QRCode from "qrcode";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };

// Readable but strong: 5 groups of 5 from an unambiguous alphabet ≈ 125 bits.
const ALPHA = "abcdefghjkmnpqrstuvwxyzACDEFGHJKLMNPQRTUVWXY34679";
function randomPassword() {
  const out = [];
  const bytes = crypto.getRandomValues(new Uint8Array(64));
  let i = 0;
  for (let g = 0; g < 5; g++) {
    let s = "";
    while (s.length < 5) { const b = bytes[i++]; if (b < 245) s += ALPHA[b % ALPHA.length]; if (i >= bytes.length) { crypto.getRandomValues(bytes); i = 0; } }
    out.push(s);
  }
  return out.join("-");
}
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32(bytes) {
  let bits = 0, val = 0, s = "";
  for (const b of bytes) { val = (val << 8) | b; bits += 8; while (bits >= 5) { s += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits) s += B32[(val << (5 - bits)) & 31];
  return s;
}
async function hashPassword(password, iterations = 100_000) { // same format as worker/src/admin/owner-auth.ts
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const hash = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256));
  return `pbkdf2$${iterations}$${Buffer.from(salt).toString("base64")}$${Buffer.from(hash).toString("base64")}`;
}

const password = opt("--password") || randomPassword();
if (password.length < 12) { console.error("Password must be at least 12 characters."); process.exit(1); }
const noTotp = flag("--no-totp");
const secret = noTotp ? "" : base32(crypto.getRandomValues(new Uint8Array(20))); // 160-bit, RFC 4226 recommended size
const hash = await hashPassword(password);
const account = opt("--account") || "owner";
const uri = `otpauth://totp/TightBucket:${encodeURIComponent(account)}?secret=${secret}&issuer=TightBucket&algorithm=SHA1&digits=6&period=30`;

const out = join(ROOT, ".owner-login");
mkdirSync(out, { recursive: true });
if (!noTotp) await QRCode.toFile(join(out, "qr.png"), uri, { width: 480, margin: 2, color: { dark: "#0B1324", light: "#FFFFFF" } });
writeFileSync(join(out, "README.txt"), `TightBucket cockpit login. DELETE THIS FOLDER after saving these.\n\nCockpit:   ${process.env.SITE_URL || "https://<your-site>"}/admin/\nPassword:  ${password}\n` +
  (noTotp ? `\nPassword-only login (no authenticator).\n` : `TOTP key:  ${secret}\notpauth:   ${uri}\n\nScan qr.png with your authenticator app (or type the TOTP key in manually).\n`));

if (flag("--set")) {
  const put = (name, value) => execFileSync("npx", ["wrangler", "secret", "put", name], { cwd: join(ROOT, "worker"), input: value, stdio: ["pipe", "inherit", "inherit"] });
  put("OWNER_PASSWORD_HASH", hash);
  if (noTotp) {
    try { execFileSync("npx", ["wrangler", "secret", "delete", "OWNER_TOTP_SECRET"], { cwd: join(ROOT, "worker"), input: "y\n", stdio: ["pipe", "inherit", "inherit"] }); }
    catch { console.log("(OWNER_TOTP_SECRET was not set)"); }
    console.log("\n✓ OWNER_PASSWORD_HASH set, authenticator removed: password-only login (live within seconds; old sessions are signed out).");
  } else {
    put("OWNER_TOTP_SECRET", secret);
    console.log("\n✓ Worker secrets OWNER_PASSWORD_HASH and OWNER_TOTP_SECRET set (live within seconds; old sessions are signed out).");
  }
} else {
  console.log(`\nSet these as Worker secrets (or re-run with --set):\n  OWNER_PASSWORD_HASH = ${hash}` + (noTotp ? `\n  (and delete OWNER_TOTP_SECRET if it is set)` : `\n  OWNER_TOTP_SECRET   = ${secret}`) + `\nFor local dev, put them in worker/.dev.vars.`);
}
console.log(`\nPassword: ${password}` + (noTotp ? "" : `\nQR code:  ${join(out, "qr.png")}`) + `\nThen delete ${out}.`);
