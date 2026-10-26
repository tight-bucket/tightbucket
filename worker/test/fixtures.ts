import { extractFacts } from "../src/audit/extract";
import type { AuditContext, PageFacts } from "../src/audit/types";
import type { Module } from "../src/env";

export const page = (html: string, url = "https://acme.com/"): PageFacts =>
  extractFacts(html, { url, finalUrl: url, status: 200, headers: { "content-type": "text/html" }, bytes: html.length, truncated: false });

export const ctx = (module: Module, html: string, extra: Partial<AuditContext> = {}): AuditContext => ({
  module, url: "https://acme.com/", domain: "acme.com", page: page(html), sub: {}, psi: null, dns: null, ...extra,
});

export const HOME_SAAS = `<!doctype html><html lang="en"><head>
<title>Acme — Analytics for B2B SaaS teams</title>
<meta name="description" content="Acme gives SaaS teams product analytics without the data team. Free plan, no credit card required.">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta property="og:image" content="https://acme.com/og.png">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"Acme"}</script>
<script src="https://js.intercomcdn.com/x.js"></script></head><body>
<h1>Product analytics for SaaS</h1><h2>Ship faster</h2>
<a href="/pricing">Pricing</a> <a href="https://app.acme.com/signup">Start free</a> <a href="/docs">Docs</a>
<a href="mailto:hello@acme.com">Email us</a>
<img src="/a.png" alt="a"><img src="/b.png" alt="b"><img src="/c.png">
<p>Start free — no credit card required.</p>
<script>var hidden = "should not appear in text";</script>
</body></html>`;

export const SIGNUP_LONG = `<html><body><form action="/signup">
<input type="text" name="first_name" required><input type="text" name="last_name"><input type="email" name="email" required>
<input type="tel" name="phone"><input name="company"><select name="size"><option>1</option></select>
<input type="password" name="password"><input type="hidden" name="utm"><button type="submit">Create</button></form></body></html>`;
