import { HttpError } from "./http";

/** Throws HttpError(400) with a user-facing message for anything that isn't a public http(s) site. */
export function normalizeUrl(input: unknown): URL {
  try { return normalizeUrlInner(typeof input === "string" ? input : input == null ? "" : String(input)); }
  catch (e) { throw e instanceof HttpError ? e : new HttpError(400, e instanceof Error ? e.message : "Invalid URL"); }
}
function normalizeUrlInner(input: string): URL {
  let s = input.trim();
  if (!s) throw new Error("URL required");
  if (s.length > 2048) throw new Error("URL too long");
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  let u: URL;
  try { u = new URL(s); } catch { throw new Error("That doesn't look like a website address"); }
  if (!["http:", "https:"].includes(u.protocol)) throw new Error("Only http(s) URLs");
  if (u.username || u.password) throw new Error("Please enter a public website address");
  // Only default web ports: stops port-scanning through our fetcher.
  if (u.port && !["80", "443"].includes(u.port)) throw new Error("Please enter a public website address");
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  // SSRF guard: no localhost / private names / IP literals (WHATWG URL already normalises hex/octal IPv4 to dotted).
  if (
    host === "localhost" || /\.(localhost|local|internal|lan|home|corp|intranet|home\.arpa|onion|test|invalid|example)$/.test(host) ||
    /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":") || host.startsWith("[") || !host.includes(".")
  ) {
    throw new Error("Please enter a public website address");
  }
  u.hash = "";
  return u;
}
export const domainOf = (u: string | URL) => (typeof u === "string" ? new URL(u) : u).hostname.toLowerCase().replace(/^www\./, "");
export const today = () => new Date().toISOString().slice(0, 10);
export const thisMonth = () => new Date().toISOString().slice(0, 7);
export const nowIso = () => new Date().toISOString();
export const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
export function escapeHtml(s: unknown): string {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
export const truncate = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
export function fill(template: string, vars: Record<string, unknown>): string {
  return template.replace(/\{(\w+)\}/g, (_, k) => (vars[k] === undefined || vars[k] === null ? "" : String(vars[k])));
}
/** JSON.parse that never throws (corrupt DB value → fallback). */
export function safeJson<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback;
  try { return JSON.parse(text) as T; } catch { return fallback; }
}
export function hashPick<T>(seed: string, items: T[]): T {
  if (!items.length) throw new Error("hashPick: empty list");
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return items[h % items.length];
}
export function addDays(iso: string, days: number): string {
  const d = new Date(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString();
}
export const sqlNow = () => new Date().toISOString().replace("T", " ").slice(0, 19);
export const sqlIn = (isoOrDate: Date) => isoOrDate.toISOString().replace("T", " ").slice(0, 19);

/** True when the address is AT the domain or one of its subdomains (a@x.com, a@mail.x.com), not merely ending
 *  in the same letters (a@box.com is NOT on x.com). */
export function emailOnDomain(email: string, domain: string): boolean {
  const host = String(email).trim().toLowerCase().split("@")[1] || "";
  const d = String(domain).trim().toLowerCase().replace(/^www\./, "");
  return !!host && !!d && (host === d || host.endsWith(`.${d}`));
}
