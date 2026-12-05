"""Optional full text for arXiv papers only. The URL is built from a validated arXiv id, never from input."""
from __future__ import annotations

import re
from html.parser import HTMLParser

from ..common import clean

ARXIV_ID = re.compile(r"^\d{4}\.\d{4,5}$")


class _Text(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts, self.skip, self.inside = [], 0, False

    def handle_starttag(self, tag, attrs):
        self.inside = self.inside or tag == "article"
        self.skip += tag in ("script", "style", "math", "nav")

    def handle_endtag(self, tag):
        self.skip -= tag in ("script", "style", "math", "nav") and self.skip > 0

    def handle_data(self, data):
        if self.inside and not self.skip:
            self.parts.append(data)


def arxiv_full_text(http, arxiv_id: str) -> str:
    """Empty string when unavailable. The text is analysed in memory and never stored."""
    if not ARXIV_ID.match(arxiv_id or ""):
        return ""
    response = http.get(f"https://arxiv.org/html/{arxiv_id}", retries=1)
    if response is None or response.status_code != 200:
        return ""
    parser = _Text()
    parser.feed(response.content[:3_000_000].decode("utf-8", "replace"))
    text = clean(" ".join(parser.parts))
    return text if len(text) > 4000 else ""
