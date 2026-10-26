export function normalizeUrl(input: string): URL {
  let s = (input || "").trim();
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
export function hashPick<T>(seed: string, items: T[]): T {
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
