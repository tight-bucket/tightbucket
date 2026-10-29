"""The one place the press learns TightBucket's public address.

Set the TB_SITE_URL environment variable (the GitHub repo variable of the same name) to move every link, image URL
and API call at once: the custom domain once it is live. The default is the current workers.dev address."""
from __future__ import annotations

import os

DEFAULT_SITE_URL = "https://0x.tightbucket.workers.dev"


def site_url() -> str:
    return (os.environ.get("TB_SITE_URL", "") or DEFAULT_SITE_URL).strip().rstrip("/")
