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
