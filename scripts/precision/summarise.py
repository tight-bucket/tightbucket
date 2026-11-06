"""Precision harness, part 3: fold the human review into the reference verdicts and publish.

  python3 summarise.py OUT review.json ../../worker/src/audit/precision.json ../../checks-oss/PRECISION.md

review.json holds a person's verdict on every row the reference refuted:
  {"domain": ..., "check": ..., "verdict": "audit-correct" | "audit-wrong", "note": ...}
"audit-correct" = the reference was wrong (e.g. it read "ship" inside "partnership"). A refuted row without a review
counts against the audit. A check is PROVEN when, on whole pages, at least MIN_N failures were judged and at least
95% were confirmed, and the Worker-mode run (production caps) also stays at or above 95%.
"""
import json, os, sys
from datetime import date

OUT, REVIEW, JSON_OUT, MD_OUT = sys.argv[1:5]
MIN_N, BAR = 20, 0.95
rows = json.load(open(os.path.join(OUT, "reference.json")))
results = json.load(open(os.path.join(OUT, "results.json")))
review = {(r["domain"], r["check"]): r for r in json.load(open(REVIEW))}

stats = {}
for r in rows:
    if r["confirmed"] is None:
        continue
    s = stats.setdefault(r["check"], {}).setdefault(r["mode"], {"judged": 0, "correct": 0, "referenceErrors": 0, "auditErrors": 0})
    s["judged"] += 1
    v = review.get((r["domain"], r["check"]), {}).get("verdict")
    if r["confirmed"] and v == "audit-wrong":  # the rendered pass (rendered.py) found what static HTML hid
        s["auditErrors"] += 1; s.setdefault("renderedErrors", 0); s["renderedErrors"] += 1
        continue
    if r["confirmed"]:
        s["correct"] += 1
        continue
    if v == "audit-correct":
        s["correct"] += 1; s["referenceErrors"] += 1
    else:
        s["auditErrors"] += 1

checks = {}
for cid, modes in sorted(stats.items()):
    full, worker = modes.get("full", {"judged": 0, "correct": 0}), modes.get("worker", {"judged": 0, "correct": 0})
    p_full = full["correct"] / full["judged"] if full["judged"] else None
    p_worker = worker["correct"] / worker["judged"] if worker["judged"] else None
    proven = full["judged"] >= MIN_N and p_full is not None and p_full >= BAR and (p_worker is None or p_worker >= BAR)
    checks[cid] = {
        "full": {**full, "precision": round(p_full, 3) if p_full is not None else None},
        "worker": {**worker, "precision": round(p_worker, 3) if p_worker is not None else None},
        "status": "proven" if proven else ("below-bar" if p_full is not None and full["judged"] >= MIN_N else "too-few-cases"),
    }

sites = sum(1 for r in results if not (r.get("full") or {}).get("error"))
with_product = sum(1 for r in results if (r.get("full") or {}).get("pages", {}).get("product"))
doc = {
    "date": date.today().isoformat(), "bar": BAR, "minCases": MIN_N,
    "sample": {"source": "random Shopify stores from the top 1M domains (Tranco)", "drawn": len(results), "audited": sites, "withProductPage": with_product},
    "method": "Every failure was re-judged on the same bytes by an independent checker (different parser, wider evidence rules, a different DNS resolver), and every store-page failure was re-checked in a real browser after scripts ran. Every disagreement was read by a person.",
    "checks": checks,
    "proven": sorted(c for c, v in checks.items() if v["status"] == "proven"),
}
json.dump(doc, open(JSON_OUT, "w"), indent=1)

lines = [f"# Audit precision ({doc['date']})", "",
         f"Sample: {sites} randomly drawn Shopify stores ({with_product} with a product page reached). {doc['method']}", "",
         f"A check is **proven** at >= {int(BAR * 100)}% confirmed on at least {MIN_N} judged failures, on whole pages and at production limits.", "",
         "| Check | Failures judged | Confirmed | Precision | Production-limit run | Status |", "|---|---|---|---|---|---|"]
for cid, v in checks.items():
    f, w = v["full"], v["worker"]
    pf = f"{f['precision'] * 100:.0f}%" if f["precision"] is not None else "n/a"
    pw = f"{w['correct']}/{w['judged']}" if w["judged"] else "n/a"
    lines.append(f"| `{cid}` | {f['judged']} | {f['correct']} | {pf} | {pw} | {v['status']} |")
open(MD_OUT, "w").write("\n".join(lines) + "\n")
print("\n".join(lines))
