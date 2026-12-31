// Canonical-domain front door: tightbucket.com is retired; the site lives on *.pages.dev.
// Pages proxies every request to the 0x worker (same static assets + API), so
// tightbucket.pages.dev and 0x.tightbucket.workers.dev always serve identical content.
const ORIGIN = '0x.tightbucket.workers.dev';
export default {
  async fetch(req) {
    const origin = new URL(req.url);
    origin.hostname = ORIGIN;
    return fetch(new Request(origin, req));
  },
};
