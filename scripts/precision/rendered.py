"""Precision harness, part 2b: rendered second opinion for the claims a script could change after load.

Static HTML can't see a review widget or a shipping banner injected by JavaScript (Shopify app embeds load from
cdn.shopify.com/extensions/... with no vendor name in the URL). For every confirmed FAIL of these checks, load the
page in headless Chromium, scroll it, wait, and look again in the rendered text and DOM. Rows where the rendered page
shows the thing are printed for a person to read; they count against the audit unless reviewed otherwise.

  python3 rendered.py OUT [checks...]    -> OUT/rendered.json
"""
import asyncio, json, os, re, sys
from playwright.async_api import async_playwright

OUT = sys.argv[1]
CHECKS = sys.argv[2:] or ["ecom.reviews", "ecom.shipping_clarity", "ecom.returns", "ecom.atc_cta"]
rows = [r for r in json.load(open(os.path.join(OUT, "reference.json"))) if r["mode"] == "full" and r["confirmed"] is True and r["check"] in CHECKS]

REVIEWS_TEXT = re.compile(r"\b\d[\d,.]*\s*(reviews?|ratings?|avis|bewertungen)\b|★|☆|rated \d|\d(\.\d)? out of 5|\d(\.\d)?\s*/\s*5\b|no reviews yet|be the first to (write a )?review|write a review", re.I)
SHIP_TEXT = re.compile(r"free [a-z .-]{0,24}(shipping|delivery)|(shipping|delivery) (is )?(always )?free|ships? [a-z ]{0,20}(in|within) \d|ships? (today|same day|next day|within)|delivery (in|within)|delivered (in|within)|dispatch(ed|es)? [a-z ]{0,12}(in|within|today|same day)|(next|same)[- ]day (delivery|shipping|dispatch)|\d+\s?(-|–|to)\s?\d+ (business |working )?days|(shipping|delivery)[^.\n]{0,20}[$£€₹]\s?\d|[$£€₹]\s?\d+(\.\d\d)? (shipping|delivery)", re.I)
RETURN_TEXT = re.compile(r"\b\d{1,3}[- ]?days?\b[^.\n]{0,30}\b(returns?|refunds?|exchanges?|money[- ]back)|\b(returns?|returned|refunds?|exchanges?)\b[^.\n]{0,40}\b\d{1,3}[- ]?days?\b|money[- ]back|(free|easy|hassle[- ]free) (returns?|exchanges?)|satisfaction guarantee", re.I)
ATC_TEXT = re.compile(r"add to (cart|bag|basket)|buy (it )?now|pre-?order", re.I)

JS_REVIEW_DOM = """() => {
  const els = [...document.querySelectorAll('[class*="review" i],[class*="rating" i],[class*="stars" i],[id*="review" i],[aria-label*="star" i]')];
  const vis = els.filter(e => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 20 && r.height > 8 && s.visibility !== 'hidden' && s.display !== 'none'; });
  return vis.slice(0, 5).map(e => (e.className && e.className.toString ? e.className.toString() : e.id || '').slice(0, 60) + ' :: ' + (e.innerText || e.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').slice(0, 80));
}"""

async def look(browser, r):
    url = r["pages"]["product"] if r["check"] != "ecom.shipping_clarity" or not r["pages"]["product"] else r["pages"]["product"]
    urls = [u for u in ([r["pages"]["home"], r["pages"]["product"]] if r["check"] in ("ecom.shipping_clarity", "ecom.returns") else [r["pages"]["product"]]) if u]
    found = []
    ctx = await browser.new_context(user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36", viewport={"width": 1280, "height": 900})
    try:
        for u in urls:
            page = await ctx.new_page()
            try:
                await page.goto(u, timeout=30000, wait_until="domcontentloaded")
                for _ in range(8):
                    await page.mouse.wheel(0, 1500); await page.wait_for_timeout(500)
                await page.wait_for_timeout(2500)
                text = await page.evaluate("() => document.body ? document.body.innerText : ''")
                if r["check"] == "ecom.reviews":
                    m = REVIEWS_TEXT.search(text)
                    if m: found.append("text: " + text[max(0, m.start() - 60):m.end() + 40].replace("\n", " "))
                    dom = await page.evaluate(JS_REVIEW_DOM)
                    found += ["dom: " + d for d in dom if re.search(r"\d|★|review|rating", d, re.I)][:3]
                elif r["check"] == "ecom.shipping_clarity":
                    m = SHIP_TEXT.search(text)
                    if m: found.append(text[max(0, m.start() - 60):m.end() + 40].replace("\n", " "))
                elif r["check"] == "ecom.returns":
                    m = RETURN_TEXT.search(text)
                    if m: found.append(text[max(0, m.start() - 60):m.end() + 40].replace("\n", " "))
                elif r["check"] == "ecom.atc_cta":
                    m = ATC_TEXT.search(text)
                    if m: found.append(text[max(0, m.start() - 60):m.end() + 40].replace("\n", " "))
            except Exception as e:
                found.append(f"ERROR {str(e)[:80]}")
            finally:
                await page.close()
    finally:
        await ctx.close()
    return {"domain": r["domain"], "check": r["check"], "rendered_found": found}

async def main():
    out = []
    async with async_playwright() as p:
        browser = await p.chromium.launch()
        sem = asyncio.Semaphore(4)
        async def one(r):
            async with sem:
                res = await look(browser, r)
                print(res["check"], res["domain"], "FOUND" if any(not f.startswith("ERROR") for f in res["rendered_found"]) else ("ERR" if res["rendered_found"] else "none"), flush=True)
                out.append(res)
        await asyncio.gather(*(one(r) for r in rows))
        await browser.close()
    json.dump(out, open(os.path.join(OUT, "rendered.json"), "w"), indent=1)

asyncio.run(main())
