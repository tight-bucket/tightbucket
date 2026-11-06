"""Precision harness, part 2: an independent second opinion on every FAIL the audit produced.

It reads the exact bytes the audit saw (run.ts cache), but whole pages, with a different parser (BeautifulSoup),
wider evidence rules (more review apps, microdata as well as JSON-LD, any purchase control, other languages) and a
different DNS resolver (Google 8.8.8.8 via dnspython). For each FAIL it answers: is the defect real?
  confirmed  - the reference also finds the thing missing
  refuted    - the reference finds it: the audit's claim would be FALSE
Refuted rows are then read by a person (review.md) before a check is called sellable (>=95% confirmed).

  python3 reference.py OUT            -> OUT/reference.json, OUT/summary.md
"""
import json, os, re, sys
from bs4 import BeautifulSoup
import dns.resolver

OUT = sys.argv[1]
idx = json.load(open(os.path.join(OUT, "cache-index.json")))
results = json.load(open(os.path.join(OUT, "results.json")))

def body(url):
    k = idx.get(url)
    if not k:
        return None
    p = os.path.join(OUT, "cache", k)
    meta = json.load(open(p + ".json"))
    if meta["status"] >= 300 and meta["status"] < 400:
        loc = meta["headers"].get("location")
        if loc:
            from urllib.parse import urljoin
            return body(urljoin(url, loc))
    return open(p, "rb").read().decode("utf-8", "replace")

def soup(html):
    return BeautifulSoup(html, "html.parser")

def visible_text(s):
    s = soup(str(s)) if not isinstance(s, BeautifulSoup) else s
    for t in s(["script", "style", "noscript", "svg", "template"]):
        t.decompose()
    return re.sub(r"\s+", " ", s.get_text(" ")).lower()

REVIEW_MARKERS = ["judge.me", "judgeme", "yotpo", "okendo", "stamped.io", "loox", "trustpilot", "reviews.io", "reviewsio", "junip",
    "spr-badge", "shopify-product-reviews", "product-reviews", "fera.ai", "ali-reviews", "alireviews", "rivyo", "kudobuzz",
    "growave", "air-reviews", "airreviews", "trustoo", "ryviu", "lai-reviews", "feefo", "bazaarvoice", "powerreviews",
    "aggregaterating", "ratingvalue", "reviewcount"]
PAY_MARKERS = ["shopify-payment-button", "dynamic-checkout", "shop-pay", "shoppay", "shop pay", "apple-pay", "apple pay", "applepay",
    "google-pay", "google pay", "gpay", "paypal", "klarna", "afterpay", "clearpay", "affirm", "sezzle", "zip pay", "zippay",
    "payment-icon", "icon--payment", "payment-icons", "icon-payment", "tabby", "tamara", "atome", "scalapay", "alma", "twint", "ideal"]
SHIP_WORDS = r"shipping|delivery|deliver|dispatch|ships|versand|lieferung|livraison|envío|envio|spedizione|frete|verzending|bezorging|leverans|配送|送料|доставка|kargo|teslimat|شحن|توصيل|giao hàng"
RETURN_WORDS = r"return|refund|exchange|money.back|guarantee|warranty|rückgabe|retour|widerruf|umtausch|devolu|reso|rimborso|retur|返品|返金|возврат|iade|إرجاع|استرجاع|đổi trả|garantie"
ATC_TEXT = r"add to (cart|bag|basket)|buy (it )?now|order now|in den warenkorb|ajouter au panier|añadir al carrito|aggiungi al carrello|adicionar ao carrinho|in winkelwagen|lägg i varukorg|カートに|sepete ekle|أضف إلى|добавить в корзину|thêm vào giỏ|add to|pre-?order|cart"

def has_ldjson_type(html, types):
    for m in re.finditer(r'<script[^>]*application/ld\+json[^>]*>(.*?)</script>', html, re.S | re.I):
        if any(re.search(r'"@type"\s*:\s*\[?\s*"(%s)"' % t, m.group(1)) for t in types):
            return True
    return False

def _parses(b):
    try:
        json.loads(b.strip()); return True
    except Exception:
        return False

def has_any_structured(html):
    return bool(re.search(r'application/ld\+json', html, re.I)) or bool(re.search(r'itemtype=["\']https?://schema\.org/', html, re.I))

def has_product_structured(html):
    return has_ldjson_type(html, ["Product", "ProductGroup"]) or bool(re.search(r'itemtype=["\']https?://schema\.org/Product', html, re.I))

_resolver = dns.resolver.Resolver(configure=False)
_resolver.nameservers = ["8.8.8.8", "8.8.4.4"]
_resolver.lifetime = 8
def txt(name):
    try:
        return [b"".join(r.strings).decode("utf-8", "replace") for r in _resolver.resolve(name, "TXT")]
    except (dns.resolver.NXDOMAIN, dns.resolver.NoAnswer):
        return []
    except Exception:
        return None

def judge(check, metric, home, prod, domain):
    """True = defect confirmed, False = refuted (claim false), None = cannot judge."""
    lo_home, lo_prod = (home or "").lower(), (prod or "").lower()
    both = lo_home + lo_prod
    if check == "ecom.atc_cta":
        if prod is None: return None, "no product page"
        s = soup(prod)
        if s.find("form", action=re.compile(r"/cart/add", re.I)): return False, "form action=/cart/add present"
        for b in s.find_all(["button", "input", "a"]):
            t = (b.get_text(" ") + " " + (b.get("value") or "") + " " + (b.get("name") or "") + " " + " ".join(b.get("class") or [])).lower()
            if re.search(ATC_TEXT, t) or b.get("name") == "add": return False, "purchase control: " + re.sub(r"\s+", " ", t)[:80]
        if re.search(r"sold out|out of stock|ausverkauft|épuisé|agotado", visible_text(s)): return False, "sold out page (not a defect)"
        return True, "no cart form or purchase control in full page"
    if check == "ecom.shipping_clarity":
        t = visible_text(home or "") + " " + visible_text(prod or "")
        # Cost or time in a shipping context (a "Shipping" footer link or "calculated at checkout" is neither).
        m = re.search(r"(.{0,50}(free[a-z .-]{0,25}(shipping|delivery)|(shipping|delivery)\s(is\s)?free|(shipping|delivery)[^.]{0,25}(free|[$£€]\s?\d)|[$£€]\s?\d+(\.\d\d)?[^.]{0,15}(shipping|delivery)|\d+\s?(-|–|to)\s?\d+\s?(business |working )?days|\b(ships?|dispatch(ed|es)?|delivered|delivery)\b[^.]{0,20}\b(in|within|today|same day|next day|\d+ ?h)\b|next[- ]day (delivery|shipping)|same[- ]day (delivery|shipping|dispatch)).{0,50})", t)
        if m: return False, "shipping cost/time: " + m.group(1)[:110]
        return True, "no shipping cost/time in full text"
    if check == "ecom.returns":
        # Claim judged: no returns WINDOW or guarantee stated (a policy link alone is not a window).
        t = visible_text(home or "") + " " + visible_text(prod or "")
        m = re.search(r"(.{0,50}(\d+\s?-?\s?(day|days|tage|jours|días|dagen)[^.]{0,40}(return|refund|exchange|money|rückgabe|retour|devoluc)|(return|refund|exchange)[^.]{0,50}\d+\s?-?\s?(day|days)|money.back|free returns|easy returns|free exchanges|(satisfaction|happiness|100%)[^.]{0,15}guarantee|guarantee[^.]{0,30}(refund|return|money)).{0,50})", t)
        if m: return False, "returns window/guarantee: " + m.group(1)[:100]
        return True, "no returns window or guarantee in full text"
    if check == "ecom.reviews":
        # Claim judged: no reviews or star rating on the PRODUCT page.
        if prod is None: return None, "no product page"
        hit = [k for k in REVIEW_MARKERS if k in lo_prod]
        if hit: return False, "review markers: " + ", ".join(hit[:4])
        return True, "no review app/schema markers in full pages"
    if check == "ecom.payment_trust":
        hit = [k for k in PAY_MARKERS if k in both]
        if hit: return False, "payment markers: " + ", ".join(hit[:4])
        return True, "no payment markers in full pages"
    if check == "ecom.product_schema":
        if prod is None: return None, "no product page"
        if "not valid JSON" in metric:
            blocks = re.findall(r'<script[^>]*application/ld\+json[^>]*>(.*?)</script>', prod, re.S | re.I)
            bad = [b for b in blocks if re.search(r'"@type"\s*:\s*"Product(Group)?"', b) and not _parses(b)]
            return (bool(bad)), f"{len(bad)} Product block(s) fail json.loads"
        if has_product_structured(prod): return False, "Product structured data present (JSON-LD or microdata)"
        return True, "no Product structured data in full page"
    if check == "seo.structured_data":
        if "not valid JSON" in metric:
            blocks = re.findall(r'<script[^>]*application/ld\+json[^>]*>(.*?)</script>', home or "", re.S | re.I)
            return (bool(blocks) and not any(_parses(b) for b in blocks)), "json.loads on homepage blocks"
        if has_any_structured(home or ""): return False, "structured data present"
        return True, "no structured data in full homepage"
    if check == "social.og_image":
        if re.search(r'<meta[^>]+(property|name)=["\']og:image(:url|:secure_url)?["\']', lo_home): return False, "og:image present"
        return True, "no og:image"
    if check == "mobile.viewport":
        if re.search(r'<meta[^>]+name=["\']viewport', lo_home): return False, "viewport present"
        return True, "no viewport meta"
    if check == "seo.title_meta":
        import html as _h
        tm = re.search(r"<title[^>]*>(.*?)</title>", home or "", re.S | re.I)
        title = re.sub(r"\s+", " ", _h.unescape(re.sub(r"<[^>]+>", " ", tm.group(1)) if tm else "")).strip()
        mds = re.findall(r'<meta[^>]+name=["\']description["\'][^>]*>', home or "", re.I)
        if "meta description tags" in metric: return (len(mds) > 1), f"{len(mds)} description tags"
        cm = re.search(r'content=["\']([^"\']*)', mds[0]) if mds else None
        desc = _h.unescape(cm.group(1)).strip() if cm else ""
        ok = 10 <= len(title) <= 70 and 50 <= len(desc) <= 175
        return (not ok), f"title {len(title)} chars, description {len(desc)} chars"
    if check == "img.alt":
        s = soup(home or "")
        imgs = [i for i in s.find_all("img") if (i.get("src") or i.get("data-src") or i.get("data-srcset")) and not (i.get("src") or "").startswith("data:")]
        if len(imgs) < 3: return None, "fewer than 3 images"
        pct = round(100 * sum(1 for i in imgs if i.has_attr("alt")) / len(imgs))
        return (pct < 80), f"{pct}% of {len(imgs)} images have alt"
    if check == "email.dmarc":
        r = txt(f"_dmarc.{domain}")
        if r is None: return None, "lookup failed"
        recs = [x for x in r if x.lower().startswith("v=dmarc1")]
        if len(recs) > 1: return ("DMARC records" in metric), f"{len(recs)} records (8.8.8.8)"
        rec = recs[0] if recs else None
        if not rec: return ("no DMARC record" in metric), "no record (8.8.8.8)"
        p = re.search(r"(?:^|;)\s*p\s*=\s*(\w+)", rec, re.I)
        pol = p.group(1).lower() if p else None
        if pol in ("quarantine", "reject"): return False, f"p={pol} (8.8.8.8)"
        if pol == "none": return ("p=none" in metric), "p=none (8.8.8.8)"
        return ("valid p=" in metric), f"record without valid p: {rec[:60]}"
    if check == "email.spf":
        r = txt(domain)
        if r is None: return None, "lookup failed"
        recs = [x for x in r if x.lower().startswith("v=spf1")]
        if len(recs) > 1: return ("SPF records" in metric), f"{len(recs)} SPF records (8.8.8.8)"
        rec = recs[0] if recs else None
        if not rec: return ("missing" in metric), "no SPF (8.8.8.8)"
        return ("missing" not in metric), "SPF present: " + rec[:60]
    if check == "trust.https":
        return None, "not judged"
    return None, "no reference rule"

rows, summary = [], {}
for r in results:
    for mode in ("worker", "full"):
        m = r.get(mode) or {}
        if m.get("error"): continue
        home = body(m["pages"]["home"]) if m["pages"]["home"] else None
        prod = body(m["pages"]["product"]) if m["pages"]["product"] else None
        for f in m["findings"]:
            if f["pass"]: continue
            if f["id"].startswith("speed."): continue
            ok, why = judge(f["id"], f["metric"], home, prod, r["domain"])
            rows.append({"domain": r["domain"], "mode": mode, "check": f["id"], "severity": f["severity"], "metric": f["metric"], "confirmed": ok, "why": why,
                         "pages": m["pages"], "truncated": m["truncated"]})
            s = summary.setdefault((mode, f["id"]), {"fails": 0, "confirmed": 0, "refuted": 0, "unknown": 0})
            s["fails"] += 1
            s["confirmed" if ok is True else "refuted" if ok is False else "unknown"] += 1

json.dump(rows, open(os.path.join(OUT, "reference.json"), "w"), indent=1)
ok_sites = {mode: sum(1 for r in results if not (r.get(mode) or {}).get("error")) for mode in ("worker", "full")}
prod_sites = {mode: sum(1 for r in results if (r.get(mode) or {}).get("pages", {}).get("product")) for mode in ("worker", "full")}
lines = [f"Sites audited: worker {ok_sites['worker']}, full {ok_sites['full']}; with a product page: worker {prod_sites['worker']}, full {prod_sites['full']}", "",
         "| mode | check | fails | confirmed | refuted | unknown | precision |", "|---|---|---|---|---|---|---|"]
for (mode, cid), s in sorted(summary.items()):
    judged = s["confirmed"] + s["refuted"]
    prec = f"{100 * s['confirmed'] / judged:.0f}%" if judged else "n/a"
    lines.append(f"| {mode} | {cid} | {s['fails']} | {s['confirmed']} | {s['refuted']} | {s['unknown']} | {prec} |")
open(os.path.join(OUT, "summary.md"), "w").write("\n".join(lines) + "\n")
print("\n".join(lines))
