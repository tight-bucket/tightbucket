"""Product facts for the press author, generated from brand/brand.json so copy cannot drift.

brand/brand.json is TightBucket's single source of truth (site build, Worker, integrations).
voice.md and topics.json carry {{placeholders}} instead of literal prices/counts; render() fills
them at runtime and raises on an unknown name. check_claims() is the publish-time gate: any dollar
amount, site/audit count or audit-speed claim in model copy must be one of the generated facts.
"""
from __future__ import annotations

import json
import os
import re
from functools import lru_cache
from pathlib import Path

from tbsite import site_url as _tb_site_url

ROOT = Path(__file__).resolve().parents[1]
BRAND = ROOT / "brand" / "brand.json"
PH = re.compile(r"\{\{\s*([a-z_]+)\s*\}\}")
USDAMT = re.compile(r"\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.\d\d)?(?![\d,])")
# "5 sites", "25 client sites", "500 audits": counts the reader could hold us to
SITES = re.compile(r"\b(\d{1,4})\s+(?:monitored\s+)?(?:client\s+)?(?:web)?sites?\b", re.IGNORECASE)
LEADS = re.compile(r"\b(\d{1,5})\s+(?:evidence\s+)?leads?\s+(?:a|per|each)\s+month\b", re.IGNORECASE)
AUDITS = re.compile(r"\b(\d{1,5})\s+(?:instant\s+|free\s+)?audits?\b(?!\s+(?:found|showed|show))", re.IGNORECASE)
SECONDS = re.compile(r"\b(\d{1,3})[- ]seconds?\s+(?:leak\s+|free\s+)?(?:audits?|scans?|checks?)\b", re.IGNORECASE)
# kept for the shared tests/engine (the STPI board-count gate has no TightBucket equivalent)
BOARDS = re.compile(r"(?!x)x")
_WORDS = (r"(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|"
          r"thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand)")
# prices written in words or as "USD 30" dodge the amount check: always rejected
WORDPRICE = re.compile(r"\b" + _WORDS + r"[\s-]+(?:US\s)?dollars?\b|\bUSD\s?\d|\d\s?USD\b", re.IGNORECASE)
# any price shape at all: used by the test that keeps literal prices out of voice.md/topics.json
PRICE_SHAPE = re.compile(r"\$\s?\d|\bUSD\s?\d|\d\s?USD\b", re.IGNORECASE)


def site_url() -> str:
    """Public host for every link we hand out (never tightbucket.pages.dev until the domain is live)."""
    return _tb_site_url()


@lru_cache(maxsize=1)
def brand() -> dict:
    return json.loads(BRAND.read_text())


def _cat(key: str) -> dict:
    for c in brand()["catalog"]:
        if c["key"] == key:
            return c
    raise KeyError(f"catalog entry {key!r} missing from brand.json")


def _amount(price: str) -> str:
    """'$39/mo' -> '$39'; 'from $300' -> '$300'."""
    m = USDAMT.search(price)
    if not m:
        raise ValueError(f"not a dollar price: {price!r}")
    return "$" + m.group(1)


def _num(text: str, pattern: str) -> str:
    m = re.search(pattern, text, re.I)
    if not m:
        raise ValueError(f"{pattern!r} not found in {text!r}")
    return m.group(1)


@lru_cache(maxsize=1)
def billing() -> dict:
    """Prices, plan limits and checkout links (every checkout goes through the Worker's /go/<key>,
    which redirects to the Whop plan and counts the click)."""
    b, site = brand(), site_url()
    # On sale since 2026-11-06: Free, and for agencies TightBucket Leads + Leads Pro. Pro, Agency and the
    # Fix Sprint are retired (gone from brand.json's catalog), so the press can never quote them again.
    free, leads, lpro, shop = (_cat(k) for k in ("free", "leads", "leads_pro", "shopify"))
    bullets = lambda c: " | ".join(c.get("bullets") or [])
    return {
        "free_price": free["price"], "leads_price": leads["price"], "leads_pro_price": lpro["price"],
        "founding_price": leads["founding"], "shopify_price": shop["price"],
        "usd": {"leads": int(_amount(leads["price"])[1:]), "leads_pro": int(_amount(lpro["price"])[1:])},
        "free_daily": _num(bullets(free), r"(\d+) instant audits a day"),
        "leads_month": _num(bullets(leads), r"(\d+) leads a month"),
        "leads_pro_month": _num(bullets(lpro), r"(\d+) leads a month"),
        "leads_pro_countries": _num(bullets(lpro), r"up to (\d+) countries"),
        "leads_pro_claims": _num(bullets(lpro), r"(\d+) exclusive"),
        "audit_seconds": _num(b["promise"], r"(\d+)-second"),
        "whop_url": f"{site}/go/free",
        "whop_free": f"{site}/go/free", "whop_leads": f"{site}/go/leads", "whop_leads_pro": f"{site}/go/leads_pro",
    }


@lru_cache(maxsize=1)
def facts() -> dict[str, str]:
    b, br, site = billing(), brand(), site_url()
    mods = br["modules"]
    return {
        "brand": br["name"], "tagline": br["tagline"], "promise": br["promise"], "score_name": br["scoreName"],
        "free_price": b["free_price"], "leads_price": b["leads_price"], "leads_pro_price": b["leads_pro_price"],
        "founding_price": b["founding_price"], "shopify_price": b["shopify_price"],
        "leads_amount": _amount(b["leads_price"]), "leads_pro_amount": _amount(b["leads_pro_price"]),
        "founding_amount": _amount(b["founding_price"]),
        "free_daily": b["free_daily"], "leads_month": b["leads_month"], "leads_pro_month": b["leads_pro_month"],
        "leads_pro_countries": b["leads_pro_countries"], "leads_pro_claims": b["leads_pro_claims"],
        "audit_seconds": b["audit_seconds"], "leads_url": f"{site}/leads", "pricing_url": f"{site}/pricing",
        "store": b["whop_url"].split("://", 1)[-1],
        "site": site,
        "ecom_audit": mods["ecom"]["audit"], "saas_audit": mods["saas"]["audit"],
        "sales_audit": mods["sales"]["audit"], "agency_audit": mods["agency"]["audit"],
        "ecom_url": f"{site}/{mods['ecom']['slug']}", "saas_url": f"{site}/{mods['saas']['slug']}",
        "sales_url": f"{site}/{mods['sales']['slug']}", "agency_url": f"{site}/{mods['agency']['slug']}",
        "tools_url": f"{site}/tools",
    }


def render(text: str) -> str:
    f = facts()
    missing = sorted({m for m in PH.findall(text) if m not in f})
    if missing:
        raise KeyError(f"unknown fact placeholder(s): {missing}")
    return PH.sub(lambda m: f[m.group(1)], text)


def allowed_usd() -> set[str]:
    b = billing()
    out = {"$0"}
    for k in ("free_price", "leads_price", "leads_pro_price", "founding_price", "shopify_price"):
        out |= {"$" + m for m in USDAMT.findall(b[k])}
    return out


def check_claims(text: str) -> list[str]:
    """Dollar amounts, site/audit counts and audit-speed claims in copy must match brand.json."""
    f, usd = facts(), allowed_usd()
    p = []
    blocked = (
        (r"\bguarantee[sd]?\b.{0,40}\b(?:revenue|sales|conversions?|signups?|meetings|replies|roi|results)\b"
         r"|\b(?:revenue|sales|conversions?|signups?)\b.{0,30}\bguaranteed\b",
         "outcome guarantees are not offered"),
        (r"\b(?:increase|boost|lift|grow|double|triple)s?\b.{0,40}\b(?:by\s+)?\d{1,4}\s?%",
         "invented uplift percentage"),
        (r"\b(?:fix(?:es|ed)?|repair(?:s|ed)?)\b.{0,30}\b(?:automatically|for you)\b.{0,30}\bfree\b",
         "we don't fix sites: the free tier finds leaks; the owner or their agency fixes them"),
    )
    for pattern, reason in blocked:
        if re.search(pattern, text, re.I):
            p.append(reason)
    for m in USDAMT.finditer(text):
        if "$" + m.group(1) not in usd:
            p.append(f"price {m.group(0)!r} is not a current brand.json price ({', '.join(sorted(usd))})")
    for m in SITES.finditer(text):
        if m.group(1) != "1":
            p.append(f"site count {m.group(0)!r} drifts from the plans (the free plan monitors 1 site)")
    for m in AUDITS.finditer(text):
        if m.group(1) != f["free_daily"]:
            p.append(f"audit count {m.group(0)!r} drifts from the plans ({f['free_daily']} a day free)")
    for m in LEADS.finditer(text):
        if m.group(1) not in (f["leads_month"], f["leads_pro_month"]):
            p.append(f"lead count {m.group(0)!r} drifts from the plans ({f['leads_month']} a month on Leads, "
                     f"{f['leads_pro_month']} on Leads Pro)")
    for m in SECONDS.finditer(text):
        if m.group(1) != f["audit_seconds"]:
            p.append(f"audit speed {m.group(0)!r} is not the stated {f['audit_seconds']}-second audit")
    if WORDPRICE.search(text):
        p.append(f"price in words {WORDPRICE.search(text).group(0)!r}: quote brand.json prices exactly")
    return p
