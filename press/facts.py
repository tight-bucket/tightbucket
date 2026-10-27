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

ROOT = Path(__file__).resolve().parents[1]
BRAND = ROOT / "brand" / "brand.json"
PH = re.compile(r"\{\{\s*([a-z_]+)\s*\}\}")
USDAMT = re.compile(r"\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.\d\d)?(?![\d,])")
# "5 sites", "25 client sites", "500 audits": counts the reader could hold us to
SITES = re.compile(r"\b(\d{1,4})\s+(?:monitored\s+)?(?:client\s+)?(?:web)?sites?\b", re.IGNORECASE)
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
    """Public host for every link we hand out (never tightbucket.com until the domain is live)."""
    return (os.environ.get("TB_SITE_URL", "") or "https://tightbucket.attestos.workers.dev").rstrip("/")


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
    free, pro, agency, sprint, shop = (_cat(k) for k in ("free", "pro", "agency", "sprint", "shopify"))
    bullets = lambda c: " | ".join(c.get("bullets") or [])
    return {
        "free_price": free["price"], "pro_price": pro["price"], "agency_price": agency["price"],
        "sprint_price": sprint["price"], "shopify_price": shop["price"],
        "usd": {"pro": int(_amount(pro["price"])[1:]), "agency": int(_amount(agency["price"])[1:]),
                "sprint": int(_amount(sprint["price"])[1:])},
        "free_daily": _num(bullets(free), r"(\d+) instant audits a day"),
        "pro_sites": _num(bullets(pro), r"(\d+) monitored sites"),
        "pro_audits": _num(bullets(pro), r"(\d+) audits a month"),
        "agency_sites": _num(bullets(agency), r"(\d+) monitored client sites"),
        "audit_seconds": _num(b["promise"], r"(\d+)-second"),
        "whop_url": f"{site}/go/free",
        "whop_free": f"{site}/go/free", "whop_pro": f"{site}/go/pro",
        "whop_agency": f"{site}/go/agency", "whop_sprint": f"{site}/go/sprint",
    }


@lru_cache(maxsize=1)
def facts() -> dict[str, str]:
    b, br, site = billing(), brand(), site_url()
    mods = br["modules"]
    return {
        "brand": br["name"], "tagline": br["tagline"], "promise": br["promise"], "score_name": br["scoreName"],
        "free_price": b["free_price"], "pro_price": b["pro_price"], "agency_price": b["agency_price"],
        "sprint_price": b["sprint_price"], "shopify_price": b["shopify_price"],
        "pro_amount": _amount(b["pro_price"]), "agency_amount": _amount(b["agency_price"]),
        "sprint_amount": _amount(b["sprint_price"]),
        "free_daily": b["free_daily"], "pro_sites": b["pro_sites"], "pro_audits": b["pro_audits"],
        "agency_sites": b["agency_sites"], "audit_seconds": b["audit_seconds"],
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
    for k in ("free_price", "pro_price", "agency_price", "sprint_price", "shopify_price"):
        out |= {"$" + m for m in USDAMT.findall(b[k])}
    return out


def check_claims(text: str) -> list[str]:
    """Dollar amounts, site/audit counts and audit-speed claims in copy must match brand.json."""
    f, usd = facts(), allowed_usd()
    p = []
    blocked = (
        (r"\bguarantee[sd]?\b.{0,40}\b(?:revenue|sales|conversions?|signups?|meetings|replies|roi|results)\b"
         r"|\b(?:revenue|sales|conversions?|signups?)\b.{0,30}\bguaranteed\b",
         "outcome guarantees are not offered (the Fix Sprint refunds undelivered work, nothing more)"),
        (r"\b(?:increase|boost|lift|grow|double|triple)s?\b.{0,40}\b(?:by\s+)?\d{1,4}\s?%",
         "invented uplift percentage"),
        (r"\b(?:fix(?:es|ed)?|repair(?:s|ed)?)\b.{0,30}\b(?:automatically|for you)\b.{0,30}\bfree\b",
         "fixes are a paid Fix Sprint; the free tier finds leaks, it does not fix them"),
    )
    for pattern, reason in blocked:
        if re.search(pattern, text, re.I):
            p.append(reason)
    for m in USDAMT.finditer(text):
        if "$" + m.group(1) not in usd:
            p.append(f"price {m.group(0)!r} is not a current brand.json price ({', '.join(sorted(usd))})")
    for m in SITES.finditer(text):
        if m.group(1) not in ("1", f["pro_sites"], f["agency_sites"]):
            p.append(f"site count {m.group(0)!r} drifts from the plans (1 free, {f['pro_sites']} Pro, "
                     f"{f['agency_sites']} Agency)")
    for m in AUDITS.finditer(text):
        if m.group(1) not in (f["free_daily"], f["pro_audits"]):
            p.append(f"audit count {m.group(0)!r} drifts from the plans ({f['free_daily']} a day free, "
                     f"{f['pro_audits']} a month Pro)")
    for m in SECONDS.finditer(text):
        if m.group(1) != f["audit_seconds"]:
            p.append(f"audit speed {m.group(0)!r} is not the stated {f['audit_seconds']}-second audit")
    if WORDPRICE.search(text):
        p.append(f"price in words {WORDPRICE.search(text).group(0)!r}: quote brand.json prices exactly")
    return p
