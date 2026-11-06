import { HttpError } from "../lib/http";
import type { Env } from "../env";
import { BRAND } from "../brand";
import { normalizeUrl } from "../lib/util";
import { extractFacts } from "./extract";
import type { PageFacts } from "./types";

/** Full regex extraction stops here to stay inside the Workers CPU budget (10ms on Free): about 4-8 ms at 400 KB,
 *  about 20 ms at 1.5 MB (measured 2026-11-06 on 6 large Shopify product pages). A literal search of the rest costs
 *  about 5 ms per MB even as one regex, plus 3.5 ms per MB to decode, so the Worker does not read past the cap.
 *  Checks therefore never report something MISSING from a page that was cut off (PageFacts.seenAll / truncated).
 *  The Actions harvest (no CPU cap) passes larger maxBytes/rawBytes and sees whole pages. */
export const MAX_BYTES = 400_000;

const MAX_REDIRECTS = 5;

export interface FetchOptions { timeoutMs?: number; maxBytes?: number; rawBytes?: number; textChars?: number }

/** Hosts we never fetch: ourselves (prevents audit loops / self-amplification). */
function blocked(env: Env, host: string): boolean {
  const own = [BRAND.domain];
  try { own.push(new URL(env.SITE_URL).hostname); } catch { /* ignore */ }
  host = host.toLowerCase();
  return own.some((d) => d !== "localhost" && (host === d || host.endsWith(`.${d}`)));
}

/** Validate a URL for outbound fetching. Every redirect hop is re-validated, so a public URL can't bounce us
 *  to localhost, an IP literal, a non-default port, or our own domain. */
export function safeTarget(env: Env, raw: string, base?: string): URL {
  let abs = raw;
  if (base) { try { abs = new URL(raw, base).toString(); } catch { throw new HttpError(400, "The site redirected to an invalid address"); } }
  const u = normalizeUrl(abs); // HttpError(400)
  if (blocked(env, u.hostname)) throw new HttpError(400, "That address can't be audited");
  return u;
}

/** Callers outside the Worker (the Actions harvest) can raise maxBytes so text checks see whole pages too. */
export async function fetchPage(env: Env, url: string, timeoutOrOpts: number | FetchOptions = 12000): Promise<PageFacts> {
  const o: FetchOptions = typeof timeoutOrOpts === "number" ? { timeoutMs: timeoutOrOpts } : timeoutOrOpts;
  const timeoutMs = o.timeoutMs ?? 12000, maxBytes = o.maxBytes ?? MAX_BYTES;
  const deadline = AbortSignal.timeout(timeoutMs);
  let current = safeTarget(env, url);
  let res: Response | null = null;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    res = await fetch(current.toString(), {
      redirect: "manual",
      signal: deadline,
      headers: {
        "user-agent": `Mozilla/5.0 (compatible; ${BRAND.botName}/1.0; +${env.SITE_URL}/bot)`,
        accept: "text/html,application/xhtml+xml",
        "accept-language": "en-US,en;q=0.8",
      },
    });
    const loc = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!loc) break;
    if (hop === MAX_REDIRECTS) throw new Error(`Too many redirects (>${MAX_REDIRECTS})`);
    await res.body?.cancel();
    current = safeTarget(env, loc, current.toString());
  }
  if (!res) throw new Error("No response");
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => { if (["content-type", "strict-transport-security", "server", "x-powered-by", "x-shopify-stage", "cache-control"].includes(k)) headers[k] = v; });

  let bytes = 0, complete = true;
  const chunks: Uint8Array[] = [];
  if (res.body) {
    const reader = res.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) { complete = false; chunks.push(value.slice(0, value.byteLength - (bytes - maxBytes))); await reader.cancel().catch(() => {}); break; }
      chunks.push(value);
    }
  }
  const buf = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
  const html = (headers["content-type"] || "text/html").includes("html") ? new TextDecoder().decode(buf) : "";
  return factsFromHtml(html, { url, finalUrl: current.toString(), status: res.status, headers, bytes, complete, maxBytes, rawBytes: o.rawBytes, textChars: o.textChars });
}

/** Facts from a fetched (or saved) document. complete = the whole response was read. Exported for tests and for the
 *  precision harness, which feeds it saved pages. */
export function factsFromHtml(html: string, m: { url: string; finalUrl: string; status: number; headers: Record<string, string>; bytes: number; complete: boolean; maxBytes?: number; rawBytes?: number; textChars?: number }): PageFacts {
  const cap = m.maxBytes ?? MAX_BYTES;
  const truncated = !m.complete || html.length > cap;
  return extractFacts(truncated ? html.slice(0, cap) : html, {
    url: m.url, finalUrl: m.finalUrl, status: m.status, headers: m.headers, bytes: m.bytes, truncated, rawBytes: m.rawBytes, textChars: m.textChars,
  });
}
