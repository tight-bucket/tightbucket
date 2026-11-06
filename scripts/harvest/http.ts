/**
 * A plain HTTP client for the harvest, exposed as fetch(). Node's built-in fetch adds browser fetch-metadata
 * headers (sec-fetch-mode: cors, accept-language: *) that Shopify's edge treats as a misbehaving browser and answers
 * with 429 even at 1-2 requests a second; node:https sends only what we set, so we look like what we are: a bot that
 * names itself. All requests to stores share one pacer (Shopify's storefronts sit behind one edge), and a 429 pauses
 * everyone for a while instead of hammering on.
 */
import https from "node:https";
import http from "node:http";
import zlib from "node:zlib";
import { Readable, PassThrough, pipeline } from "node:stream";

export class Pacer {
  private next = 0;
  pausedUntil = 0;
  throttled = 0;
  constructor(public rps: number) {}
  async take() {
    for (;;) {
      const now = Date.now();
      const at = Math.max(this.next, this.pausedUntil);
      if (at <= now) { this.next = now + 1000 / this.rps; return; }
      await new Promise((r) => setTimeout(r, at - now));
    }
  }
  /** Shopify said slow down: pause every request and ease the rate down a little. */
  backoff(retryAfterSec: number) {
    this.throttled++;
    this.pausedUntil = Math.max(this.pausedUntil, Date.now() + Math.min(Math.max(retryAfterSec, 20), 90) * 1000);
    this.rps = Math.max(1, this.rps * 0.8);
  }
}

const agent = new https.Agent({ keepAlive: true, maxSockets: 6 });

export function plainFetch(pacer: Pacer) {
  return async function fetchLike(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
    const url = new URL(typeof input === "string" || input instanceof URL ? input.toString() : input.url);
    await pacer.take();
    const headers: Record<string, string> = { "accept-encoding": "gzip, deflate, br" };
    new Headers(init.headers ?? {}).forEach((v, k) => { headers[k] = v; });
    const signal = init.signal ?? undefined;
    return new Promise<Response>((resolve, reject) => {
      const lib = url.protocol === "http:" ? http : https;
      const req = lib.request(url, { method: init.method ?? "GET", headers, agent: url.protocol === "http:" ? undefined : agent, signal, timeout: 20_000 }, (res) => {
        const status = res.statusCode ?? 0;
        if (status === 429) pacer.backoff(Number(res.headers["retry-after"]) || 30);
        const h = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (v == null || k === "content-encoding" || k === "content-length") continue;
          h.set(k, Array.isArray(v) ? v.join(", ") : String(v));
        }
        const enc = String(res.headers["content-encoding"] || "").toLowerCase();
        // pipeline (not .pipe) so an aborted or broken response errors the body instead of leaving it open forever.
        const decoder = enc === "gzip" || enc === "x-gzip" ? zlib.createGunzip() : enc === "deflate" ? zlib.createInflate() : enc === "br" ? zlib.createBrotliDecompress() : new PassThrough();
        const body = pipeline(res, decoder, () => {});
        const nobody = status === 204 || status === 304 || (status >= 300 && status < 400) || (init.method ?? "GET") === "HEAD";
        if (nobody) res.resume();
        resolve(new Response(nobody ? null : (Readable.toWeb(body) as ReadableStream), { status: status < 200 ? 502 : status, headers: h }));
      });
      req.on("timeout", () => req.destroy(Object.assign(new Error("timeout"), { name: "TimeoutError" })));
      req.on("error", reject);
      req.end();
    });
  };
}
