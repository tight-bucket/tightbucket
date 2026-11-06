"""The monthly Shopify Leak Index post (build step 7).

The Worker stores one edition a month (scripts/leak-index/run.ts -> D1 leak_index -> /api/leak-index). Once per edition
the press posts it on every armed rail, in each rail's own shape. The copy is NOT written by a model: every number
is the edition's, put into fixed sentences, and check_numbers() refuses any figure the edition doesn't contain. The
card is a bar chart of the same numbers.
"""
from __future__ import annotations

import json
import re
import urllib.request
from datetime import datetime, timedelta, timezone

STATE_KEY = "leak_index_posted"     # {period: iso time} in the press ledger: every armed rail has had this edition
RAILS_KEY = "leak_index_rails"      # {period: [rails]} rails that already carried it (owner 2026-11-06: same cap as other posts)

# How each proven check reads after "N% of stores ..." (short) and on a chart bar (bar).
PHRASE = {
    "email.dmarc": ("don't enforce DMARC on their email domain", "DMARC not enforced"),
    "seo.title_meta": ("have a search snippet that is cut off, too short or missing", "Search snippet cut off or missing"),
    "ecom.returns": ("state no returns window near the product", "No returns window by the product"),
    "ecom.product_schema": ("have no Product structured data on the product page", "No Product structured data"),
    "social.og_image": ("show no preview image when the homepage is shared", "No share preview image"),
    "email.spf": ("have no valid SPF record", "No valid SPF record"),
    "ecom.reviews": ("show no reviews or star rating on the product page", "No reviews on the product page"),
    "seo.structured_data": ("have no valid structured data on the homepage", "No homepage structured data"),
}
TAGS_DEVTO = "shopify,ecommerce,data,webdev"


def month(period: str) -> str:
    return datetime.strptime(period + "-01", "%Y-%m-%d").strftime("%B %Y")


def _day(iso: str) -> str:
    d = datetime.strptime(iso[:10], "%Y-%m-%d")
    return f"{d.day} {d:%B %Y}"


def window(ed: dict) -> str:
    a, b = ed["window"]["from"][:10], ed["window"]["to"][:10]
    return f"on {_day(a)}" if a == b else f"between {_day(a)} and {_day(b)}"


def n(x) -> str:
    return f"{int(x):,}"


def fetch(site: str, ua: str, timeout: int = 20) -> tuple[str, dict] | None:
    """(page url, edition) of the latest edition, or None. Never raises."""
    try:
        req = urllib.request.Request(site.rstrip("/") + "/api/leak-index", headers={"User-Agent": ua})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            d = json.loads(r.read() or b"{}")
        if d.get("ok") and isinstance(d.get("edition"), dict) and d["edition"].get("period"):
            return d.get("url") or f"{site.rstrip('/')}/leak-index/{d['edition']['period']}", d["edition"]
    except Exception:  # noqa: BLE001 - an unreachable index just means no data post this run
        return None
    return None


def due(st: dict, ed: dict, today: datetime | None = None) -> bool:
    """Post an edition once, and only while it is current (this month's or, early in the month, last month's)."""
    if ed.get("period") in st.get(STATE_KEY, {}):
        return False
    t = today or datetime.now(timezone.utc)
    cur = f"{t:%Y-%m}"
    prev = f"{(t.replace(day=1) - timedelta(days=1)):%Y-%m}"
    return ed["period"] == cur or (ed["period"] == prev and t.day <= 7)


# ---------- copy ----------

def _facts(ed: dict) -> dict:
    checks = {c["id"]: c for c in ed.get("checks", [])}
    dm = ed.get("dmarc") or {}
    other = [c for c in ed.get("checks", []) if c["id"] != "email.dmarc" and c["id"] in PHRASE]
    countries = sorted(ed.get("byCountry", []), key=lambda g: g["index"])
    no_rec = round(100 * dm.get("noRecord", 0) / dm["judged"]) if dm.get("judged") else None
    return {"checks": checks, "dm": dm, "no_rec": no_rec, "other": other,
            "lo": countries[0] if len(countries) >= 2 else None, "hi": countries[-1] if len(countries) >= 2 else None}


def _lead(ed: dict) -> str:
    return (f"Shopify Leak Index, {month(ed['period'])}: {ed['index']}% of {n(ed['sample'])} live Shopify stores "
            f"carry at least one proven leak of medium or high severity.")


def _country_line(f: dict) -> str:
    if not f["lo"] or f["lo"]["index"] == f["hi"]["index"]:
        return ""
    return f"By country it runs from {f['lo']['index']}% ({f['lo']['name']}) to {f['hi']['index']}% ({f['hi']['name']})."


def short_candidates(ed: dict, url: str) -> list[str]:
    """Longest first; the caller takes the first that fits the rail."""
    f = _facts(ed)
    lead = _lead(ed)
    bits = []
    dmc = f["checks"].get("email.dmarc")
    if dmc:
        bits.append(f"{dmc['failPct']}% {PHRASE['email.dmarc'][0]}")
    if f["other"]:
        o = f["other"][0]
        bits.append(f"{o['failPct']}% {PHRASE[o['id']][0]}")
    mid = ("; ".join(bits) + ".") if bits else ""
    cl = _country_line(f)
    out = [f"{lead} {mid} {cl} Full data: {url}", f"{lead} {mid} Full data: {url}",
           f"{lead} {cl} Full data: {url}", f"{lead} Full data: {url}"]
    return [re.sub(r"\s+", " ", s).strip() for s in out]


def long_text(ed: dict, url: str, limit: int) -> str:
    f = _facts(ed)
    head = (f"Shopify Leak Index, {month(ed['period'])}\n\n"
            f"We audited {n(ed['sample'])} live Shopify stores from the most visited sites on the web {window(ed)}. "
            f"{ed['index']}% carry at least one proven leak of medium or high severity, and the median store has "
            f"{ed['medianLeaks']}.\n\nThe most common:")
    items = []
    for c in ed.get("checks", []):
        if c["id"] not in PHRASE:
            continue
        extra = f" ({n(f['dm']['noRecord'])} have no record at all)" if c["id"] == "email.dmarc" and f["dm"].get("noRecord") else ""
        items.append(f"- {c['failPct']}% {PHRASE[c['id']][0]}{extra}")
    cl = _country_line(f)
    tail = (f"{cl}\n\n" if cl else "") + ("Only checks we re-judged at 95% precision or better are counted, each out of "
                                          "the stores where it could be judged. No store is named. Free to reuse with a link.\n\n"
                                          "Is your store one of them? The same checks run free on any store in about 20 seconds.\n\n"
                                          f"Full tables, countries, niches and the CSV: {url}")
    while items:
        s = f"{head}\n" + "\n".join(items) + f"\n\n{tail}"
        if len(s) <= limit:
            return s
        items.pop()
    s = f"{head.rsplit(chr(10) + chr(10), 1)[0]}\n\n{tail}"
    return s if len(s) <= limit else short_candidates(ed, url)[-1]


def article(ed: dict, url: str, limit: int = 2500) -> str:
    """dev.to / long-form: markdown with H2s and a table, inside the rail's limit (rows drop from the bottom)."""
    f = _facts(ed)
    dm = f["dm"]
    intro = (f"We audited {n(ed['sample'])} live Shopify stores, taken from the Tranco and Chrome UX top 1M lists, "
             f"{window(ed)}. **{ed['index']}%** carry at least one proven leak of medium or high severity. "
             f"{ed['anyLeakPct']}% have at least one proven leak of any size; the median store has {ed['medianLeaks']}. "
             f"The median Bucket Score is {ed['score']['median']}/100.")
    rows = [f"| {c['failPct']}% | {PHRASE[c['id']][1]} | {n(c['failed'])} of {n(c['judged'])} |"
            for c in ed.get("checks", []) if c["id"] in PHRASE]
    dmarc = ""
    if dm.get("judged"):
        p = lambda k: round(100 * dm.get(k, 0) / dm["judged"])  # noqa: E731
        dmarc = (f"\n\n## Email authentication\n\n{p('noRecord')}% of store domains have no DMARC record at all, "
                 f"{p('monitorOnly')}% publish p=none (monitoring only), {p('broken')}% have several records or no valid "
                 f"policy, and {p('enforcing')}% enforce quarantine or reject. Gmail and Yahoo (since February 2024) and "
                 f"Microsoft (since May 2025) require a DMARC record from anyone sending 5,000 or more emails a day.")
    ctry = ""
    if ed.get("byCountry"):
        ctry = "\n\n## By country\n\n" + ", ".join(f"{g['name']} {g['index']}% ({n(g['n'])} stores)" for g in ed["byCountry"][:6]) + "."
    method = ("\n\n## How it's made\n\nEach store's homepage, a product page and its DNS were read once, the way a visitor "
              "and a mail server see them, honouring robots.txt. Only checks whose failures we re-judged at 95% precision "
              "or better are counted, each out of the stores where it could be judged. No store is named.\n\n"
              f"Full tables, niches and the CSV (free to reuse with a link): {url}")
    while True:
        table = "\n\n## The leaks\n\n| Stores | Leak | Count |\n|---|---|---|\n" + "\n".join(rows) if rows else ""
        s = f"{intro}{table}{dmarc}{ctry}{method}"
        if len(s) <= limit or not rows:
            break
        rows.pop()
    if len(s) > limit:
        s = f"{intro}{dmarc}{method}"
    return s


# ---------- the one guard that matters: no number the edition doesn't hold ----------

_NUM = re.compile(r"(?<![\w/.-])\d[\d,]*(?:\.\d+)?(?![\w])")
STATIC_OK = {"1", "20", "95", "100", "2024", "2025", "2026", "5,000"}   # top 1M, 20 s audit, the 95% bar, DMARC dates


def allowed_numbers(ed: dict) -> set[str]:
    ok = set(STATIC_OK)

    def walk(v):
        if isinstance(v, bool):
            return
        if isinstance(v, (int, float)):
            ok.add(str(int(v)) if float(v).is_integer() else str(v))
            ok.add(f"{int(v):,}")
            if isinstance(v, float) and v <= 1:
                ok.add(str(round(v * 100)))
        elif isinstance(v, dict):
            for x in v.values():
                walk(x)
        elif isinstance(v, list):
            for x in v:
                walk(x)
        elif isinstance(v, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}.*", v):
            ok.update({v[:4], str(int(v[8:10]))})
    walk(ed)
    dm = ed.get("dmarc") or {}
    if dm.get("judged"):
        for k in ("noRecord", "monitorOnly", "broken", "enforcing"):
            ok.add(str(round(100 * dm.get(k, 0) / dm["judged"])))
    if ed.get("period"):
        ok.add(ed["period"][:4])
    return ok


def allowed_percents(ed: dict) -> set[str]:
    """Figures that may stand before a % sign: the edition's percentages and nothing else (a score of 83 is not 83%)."""
    ok = {"95", "100"}                                   # the precision bar, and 100% check precision
    for k in ("index", "anyLeakPct", "inboxPct"):
        ok.add(str(ed.get(k)))
    for c in ed.get("checks", []):
        ok.update({str(c["failPct"]), str(round(c.get("precision", 0) * 100))})
    for g in ed.get("byCountry", []) + ed.get("byNiche", []):
        ok.add(str(g["index"]))
        if g.get("topLeakPct") is not None:
            ok.add(str(g["topLeakPct"]))
    dm = ed.get("dmarc") or {}
    if dm.get("judged"):
        ok.update(str(round(100 * dm.get(k, 0) / dm["judged"])) for k in ("noRecord", "monitorOnly", "broken", "enforcing"))
    return ok


def check_numbers(text: str, ed: dict) -> list[str]:
    body = re.sub(r"https?://\S+", "", text)
    ok, pcts = allowed_numbers(ed), allowed_percents(ed)
    bad = []
    for m in _NUM.finditer(body):
        v = m.group(0).rstrip(".,")
        is_pct = body[m.end():m.end() + 1] == "%" or body[m.end():m.end() + 2] == "%+"
        if v not in (pcts if is_pct else ok):
            bad.append(v)
    return bad


def problems(text: str, ed: dict, limit: int | None) -> list[str]:
    p = []
    if any(d in text for d in ("\u2014", "\u2013")):
        p.append("dash")
    if "!" in text:
        p.append("exclamation")
    if limit and len(text) > limit:
        p.append(f"{len(text)} chars over {limit}")
    bad = check_numbers(text, ed)
    if bad:
        p.append(f"numbers not in the edition: {bad[:5]}")
    return p


def texts_for(ed: dict, url: str, rails: list[str], family, limits: dict, margin: int = 40) -> dict[str, str]:
    """One text per rail. `margin` leaves room for finalize_text to swap the URL for a tracked /go link."""
    out = {}
    for r in rails:
        fam = family(r)
        lim = limits.get(r) or limits.get(fam)
        if fam in ("devto", "nostr30023"):
            t = article(ed, url, (lim or 2500) - margin)
        elif lim and lim < 600:
            t = next((s for s in short_candidates(ed, url) if len(s) <= lim - margin), short_candidates(ed, url)[-1])
        else:
            t = long_text(ed, url, (lim or 1500) - margin)
        if not problems(t, ed, lim):
            out[r] = t
    return out


def pick_rails(pending: list[str], family, cap: int) -> list[str]:
    """Today's batch: at most `cap` rails (the topic_max_rails limit every post follows), one per platform family
    first so a day's batch reaches different kinds of audience, keeping the armed-rail order otherwise."""
    out: list[str] = []
    seen: set = set()
    for r in pending:
        if len(out) < cap and family(r) not in seen:
            out.append(r); seen.add(family(r))
    for r in pending:
        if len(out) < cap and r not in out:
            out.append(r)
    return out


def topic(ed: dict) -> dict:
    return {"id": f"leak-index-{ed['period']}", "kind": "value", "format": "short", "audience": "ecom",
            "title": f"Shopify Leak Index, {month(ed['period'])}", "tags": TAGS_DEVTO, "asset": "",
            "leak_index": ed}
