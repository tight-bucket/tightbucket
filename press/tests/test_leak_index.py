"""Build step 7: the monthly Shopify Leak Index post. Copy from the edition's numbers only, per-rail shapes inside
each rail's limit, tracked link, once per edition, a bar-chart card."""
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
ED = json.loads((Path(__file__).parent / "fixtures" / "leak_index_2026-11.json").read_text())
MINT = "https://0x.tightbucket.workers.dev"


@pytest.fixture()
def auto(tmp_path, monkeypatch):
    monkeypatch.setenv("PRESS_AUTO_DIR", str(tmp_path / "auto"))
    monkeypatch.delenv("TB_SITE_URL", raising=False)
    for k, v in {"TB_BSKY_ID": "co.bsky.social", "TB_BSKY_PASS": "pw", "TB_DEVTO_KEY": "k", "TB_NOSTR_NSEC": "1" * 64,
                 "TB_MASTODON_TOKEN": "m", "TB_DISCORD_PRESS_WEBHOOK": "https://discord.example/w"}.items():
        monkeypatch.setenv(k, v)
    sys.modules.pop("auto", None)
    sys.path.insert(0, str(ROOT / "press"))
    import auto as mod
    monkeypatch.setattr(mod, "ADIR", tmp_path / "auto")
    monkeypatch.setattr(mod, "STATE_F", tmp_path / "auto" / "state.json")
    monkeypatch.setattr(mod, "LOG_F", tmp_path / "auto" / "run.log")
    monkeypatch.setattr(mod, "_mint_img", lambda png: "https://img.example/leak.png" if png else "")
    return mod


@pytest.fixture()
def li():
    sys.path.insert(0, str(ROOT / "press"))
    import leak_index
    return leak_index


RAILS = ["bsky", "mastodon", "nostrnote", "pinterest", "threads", "x", "discord", "tumblr", "whop_public",
         "linkedin", "facebook", "gbp", "telegram", "devto"]


def test_every_rail_gets_its_own_shape_inside_its_limit(auto, li):
    texts = li.texts_for(ED, auto.LINKS["leak_index"], RAILS, auto.rail_family, auto.LIMITS)
    assert set(texts) == set(RAILS)
    for r, t in texts.items():
        lim = auto.LIMITS.get(r)
        assert li.problems(t, ED, lim) == [], (r, li.problems(t, ED, lim))
        assert auto.LINKS["leak_index"] in t
        assert "48%" in t and "1,602" in t
        fin = auto.finalize_text(r, "value", li.topic(ED), t)          # tracked link, still inside the limit
        assert f"{MINT}/go/leak?src=" in fin, r
        assert not lim or len(fin) <= lim
    assert "## The leaks" in texts["devto"] and "| 52% | No returns window by the product | 389 of 755 |" in texts["devto"]
    assert "- 52% state no returns window near the product" in texts["discord"]
    assert len(texts["bsky"]) < len(texts["discord"])
    assert "21% (Germany) to 85% (Pakistan)" in texts["bsky"]         # the country spread fits on Bluesky


def test_a_number_the_edition_does_not_hold_is_refused(li):
    good = li.short_candidates(ED, MINT + "/leak-index")[0]
    assert li.check_numbers(good, ED) == []
    fake = next(str(i) for i in range(99, 0, -1) if str(i) not in li.allowed_percents(ED))
    assert li.check_numbers(good.replace("77%", fake + "%"), ED) == [fake]
    assert li.check_numbers(f"Shopify stores lose {fake}% of sales to slow pages.", ED) == [fake]
    assert li.check_numbers(f"The middle half scores {ED['score']['p25']} to {ED['score']['p75']}.", ED) == []   # scores...
    assert li.check_numbers(f"{fake}% of stores", ED) == [fake]                  # ...a percentage must be one
    assert li.problems(good.replace(";", " \u2014"), ED, 300) and "dash" in li.problems(good.replace(";", " \u2014"), ED, 300)


def test_due_once_per_edition_and_only_while_current(li):
    nov6 = datetime(2026, 11, 6, tzinfo=timezone.utc)
    assert li.due({}, ED, nov6)
    assert not li.due({li.STATE_KEY: {"2026-11": "x"}}, ED, nov6)
    assert li.due({}, ED, datetime(2026, 12, 3, tzinfo=timezone.utc))        # early next month: still current
    assert not li.due({}, ED, datetime(2026, 12, 12, tzinfo=timezone.utc))   # stale: wait for December's
    assert not li.due({}, ED, datetime(2027, 1, 2, tzinfo=timezone.utc))


def test_card_is_a_chart_in_every_shape(li):
    import cards
    from PIL import Image
    import io
    for rail, size in (("bsky", (1200, 675)), ("pinterest", (1000, 1500)), ("devto", (1000, 420))):
        png = cards.render_leak_index(ED, rail, "0x.tightbucket.workers.dev")
        assert Image.open(io.BytesIO(png)).size == size
    alt = cards.alt_leak_index(ED)
    assert alt.startswith("Bar chart, Shopify Leak Index November 2026: 48% of 1,602")


def test_cycle_posts_each_edition_once_with_the_chart(auto, li, monkeypatch):
    monkeypatch.setenv("TB_LEAK_INDEX_FETCH", "1")
    monkeypatch.setattr(li, "fetch", lambda site, ua, timeout=20: (MINT + "/leak-index/2026-11", ED))
    monkeypatch.setattr(li, "due", lambda st, ed, today=None: ed["period"] not in st.get(li.STATE_KEY, {}))
    monkeypatch.setattr(auto, "armed_rails", lambda: ["bsky", "discord", "mastodon"])
    st = auto.load_state()
    auto.leak_index_cycle(st, live=False, draft_longform=False)
    recs = [r for r in st["published"] if r["topic"] == "leak-index-2026-11"]
    assert sorted(r["platform"] for r in recs) == ["bsky", "discord", "mastodon"]
    assert all(r["img_src"] == "card" for r in recs)
    assert "2026-11" in st[li.STATE_KEY]
    auto.leak_index_cycle(st, live=False, draft_longform=False)          # same edition: nothing new
    assert len([r for r in st["published"] if r["topic"] == "leak-index-2026-11"]) == 3
    outbox = sorted((auto.ADIR / "outbox").glob("*leak-index-2026-11-bsky.md"))
    assert outbox and "/go/leak?src=b-leak-index-2026-11" in outbox[0].read_text()


def test_cycle_is_offline_without_live_or_the_flag(auto, li, monkeypatch):
    monkeypatch.delenv("TB_LEAK_INDEX_FETCH", raising=False)
    called = []
    monkeypatch.setattr(li, "fetch", lambda *a, **k: called.append(1))
    auto.leak_index_cycle(auto.load_state(), live=False, draft_longform=False)
    assert called == []
