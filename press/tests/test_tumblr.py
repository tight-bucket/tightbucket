"""2026-11-05 (owner): the Tumblr rail. No network: urlopen is faked."""
import importlib.util as _ilu
import json
import sys
import urllib.parse
from pathlib import Path

import pytest

pytest.importorskip("coincurve", reason="install the [press] extra")

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "press"))
spec = _ilu.spec_from_file_location("tb_press_auto_tumblr", ROOT / "press" / "auto.py")
auto = _ilu.module_from_spec(spec)
spec.loader.exec_module(auto)
import oauth1  # noqa: E402

KEYS = {"TB_TUMBLR_CONSUMER_KEY": "ck", "TB_TUMBLR_CONSUMER_SECRET": "cs", "TB_TUMBLR_TOKEN": "tk", "TB_TUMBLR_TOKEN_SECRET": "ts"}


def test_tumblr_arms_only_with_all_four_keys(monkeypatch):
    for k in KEYS:
        monkeypatch.delenv(k, raising=False)
    assert not auto._rail_armed("tumblr")
    for k, v in list(KEYS.items())[:3]:
        monkeypatch.setenv(k, v)
    assert not auto._rail_armed("tumblr")  # a consumer pair without the owner's token cannot post
    monkeypatch.setenv("TB_TUMBLR_TOKEN_SECRET", "ts")
    assert auto._rail_armed("tumblr")


def test_tumblr_is_a_planned_rail_with_a_limit_and_code():
    assert "tumblr" in auto.LIMITS and "tumblr" in auto.RAIL_CODE and "tumblr" in auto.VALUE_PLATFORMS
    assert auto.load_cadence()["tumblr"]["per_day"] == 1
    assert list(auto.RAIL_CODE.values()).count(auto.RAIL_CODE["tumblr"]) == 1  # its tracked-link code is its own


def test_tumblr_post_is_signed_titled_tagged_with_card(monkeypatch):
    for k, v in KEYS.items():
        monkeypatch.setenv(k, v)
    sent = {}

    class Resp:
        status = 201

        def read(self):
            return json.dumps({"meta": {"status": 201}, "response": {"id": 123, "id_string": "123"}}).encode()

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    def fake(req, timeout=0):
        sent["url"], sent["auth"] = req.full_url, req.headers.get("Authorization")
        sent["form"] = dict(urllib.parse.parse_qsl(req.data.decode()))
        return Resp()
    monkeypatch.setattr(auto.urllib.request, "urlopen", fake)
    img = {"url": "https://0x.tightbucket.workers.dev/c/x.png", "alt": "card"}
    ok = auto.pub_tumblr("Your checkout loses buyers at the shipping step.\n\nShow the cost early. #shopify #CRO\nhttps://0x.tightbucket.workers.dev/go/store",
                         img, "Where checkouts leak", "ecom")
    assert ok and img["attached"]
    assert sent["url"] == "https://api.tumblr.com/v2/blog/tightbucket.tumblr.com/post"
    assert sent["auth"].startswith("OAuth ") and 'oauth_token="tk"' in sent["auth"] and "oauth_signature=" in sent["auth"]
    f = sent["form"]
    assert f["type"] == "text" and f["format"] == "html" and f["title"] == "Where checkouts leak"
    assert f["body"].startswith('<p><img src="https://0x.tightbucket.workers.dev/c/x.png"') and '<a href="https://0x.tightbucket.workers.dev/go/store">' in f["body"]
    tags = f["tags"].split(",")
    assert tags[:2] == ["shopify", "cro"] and "ecommerce" in tags and len(tags) <= 30


def test_tumblr_error_is_logged_not_raised(monkeypatch):
    for k, v in KEYS.items():
        monkeypatch.setenv(k, v)

    def boom(req, timeout=0):
        raise auto.urllib.error.HTTPError(req.full_url, 401, "Unauthorized", {}, None)
    monkeypatch.setattr(auto.urllib.request, "urlopen", boom)
    assert auto.pub_tumblr("text", None, "t", "saas") is False


def test_oauth1_signature_matches_the_rfc_example():
    # RFC 5849 section 1.2 style check of the signer itself (known vector from the OAuth 1.0a spec examples)
    sig = oauth1.signature("GET", "http://photos.example.net/photos",
                           {"oauth_consumer_key": "dpf43f3p2l4k3l03", "oauth_token": "nnch734d00sl2jdk", "oauth_signature_method": "HMAC-SHA1",
                            "oauth_timestamp": "1191242096", "oauth_nonce": "kllo9940pd9333jh", "oauth_version": "1.0", "file": "vacation.jpg", "size": "original"},
                           "kd94hf93k423kf44", "pfkkdhi9sl3r4s00")
    assert sig == "tR3+Ty81lMeYAr/Fid0kMTYa/WM="


# ---- 2026-11-05 (owner): findable in each platform's own search ----------------------------------

def test_mastodon_status_ends_with_three_hashtags_once():
    t = auto.with_hashtags("Show shipping early.", "ecom")
    assert t.endswith("\n\n#Ecommerce #Shopify #CRO")
    assert auto.with_hashtags("Already tagged #CRO", "ecom") == "Already tagged #CRO"
    long = "x" * 490
    assert auto.with_hashtags(long, "ecom") == long        # never pushed past the 500 limit


def test_search_tags_are_plain_unique_and_capped():
    tags = auto.search_tags("sales", 8)
    assert tags[:3] == ["sales", "coldemail", "b2b"] and len(tags) == len(set(tags)) <= 8
    assert all(" " not in x and "#" not in x for x in tags)
    assert auto.search_tags("nobody")[:3] == ["ecommerce", "shopify", "cro"]   # unknown audience -> default


def test_bsky_record_carries_hidden_tags(monkeypatch):
    import reply as rp
    sent = {}
    monkeypatch.setattr(auto, "bsky_creds", lambda rail: ("id", "pw"))
    monkeypatch.setattr(auto, "_bsky_session", lambda i, p, st: {"did": "did:x", "accessJwt": "j"})
    monkeypatch.setattr(rp, "_post", lambda url, body, h: (sent.setdefault("b", body), (200, {}))[1])
    monkeypatch.setitem(sys.modules, "reply", rp)
    assert auto.pub_bsky("text", None, audience="saas")
    assert sent["b"]["record"]["tags"][:2] == ["saas", "startups"] and len(sent["b"]["record"]["tags"]) <= 8
    assert "#" not in sent["b"]["record"]["text"]


# ---- 2026-11-06: min_hours_between is enforced across runs ----------------------------------------

def test_gap_blocks_a_rail_that_posted_in_an_earlier_run_within_its_hours():
    cad = {"bsky": {"per_day": 3, "min_hours_between": 3}, "discord": {"per_day": 3}}
    recent = (auto.now() - auto.timedelta(minutes=25)).isoformat(timespec="seconds")
    old = (auto.now() - auto.timedelta(hours=3, minutes=1)).isoformat(timespec="seconds")
    assert not auto._gap_ok({"channel_last": {"bsky": recent}}, cad, "bsky")
    assert auto._gap_ok({"channel_last": {"bsky": old}}, cad, "bsky")
    assert auto._gap_ok({"channel_last": {}}, cad, "bsky")                  # never posted
    assert auto._gap_ok({"channel_last": {"discord": recent}}, cad, "discord")  # no gap configured


def test_planner_skips_rails_inside_their_gap(monkeypatch):
    monkeypatch.setattr(auto, "_rail_armed", lambda r: r in ("bsky", "mastodon"))
    topics = json.loads((ROOT / "press" / "topics.json").read_text())
    topics = topics if isinstance(topics, list) else list(topics.values())
    cad = auto.load_cadence()
    st = {"used": {}, "published": [], "channel_last": {}, "last_longform": auto.now().isoformat(), "day_counts": {},
          "runs_today": {}, "used_ts": {}}
    planned = {c for j in auto.due_this_cycle(st, topics, cad) for c in j["channels"]}
    assert {"bsky", "mastodon"} <= planned
    st["channel_last"] = {"bsky": auto.now().isoformat(timespec="seconds")}
    planned = {c for j in auto.due_this_cycle(st, topics, cad) for c in j["channels"]}
    assert "bsky" not in planned and "mastodon" in planned
