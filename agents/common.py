"""Shared helpers: paths, dates, text matching, atomic JSON storage and polite HTTP."""
from __future__ import annotations

import hashlib
import html
import json
import logging
import os
import re
import tempfile
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit

import requests

log = logging.getLogger("researchpilot")
IST = timezone(timedelta(hours=5, minutes=30))
CODE_ROOT = Path(__file__).resolve().parent.parent


def repo_root() -> Path:
    """Data root. RP_ROOT lets tests write somewhere else."""
    return Path(os.environ.get("RP_ROOT", CODE_ROOT))


def now_utc() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def today_ist() -> str:
    return datetime.now(IST).strftime("%Y-%m-%d")


def clean(text) -> str:
    """Strip markup and collapse whitespace in third-party text."""
    text = re.sub(r"<[^>]{0,200}>", " ", html.unescape(str(text or "")))
    return re.sub(r"\s+", " ", text).strip()


def norm_title(title: str) -> str:
    return re.sub(r"[\W_]+", " ", (title or "").lower()).strip()


STOP = set("a an and are as at be by for from in into is it its of on or that the this to using use based with we our via towards toward".split())


def tokens(text: str) -> set[str]:
    return {t for t in norm_title(text).split() if t not in STOP and len(t) > 1}


def jaccard(a: str, b: str) -> float:
    x, y = tokens(a), tokens(b)
    return len(x & y) / len(x | y) if x and y else 0.0


def has_term(text: str, term: str) -> bool:
    """Whole-word match. A trailing * means prefix match ('farm*')."""
    prefix = term.endswith("*")
    pattern = r"(?<!\w)" + re.escape(term.rstrip("*").lower()) + ("" if prefix else r"s?(?!\w)")
    return re.search(pattern, text.lower()) is not None


def sentences(text: str) -> list[str]:
    return [s.strip() for s in re.split(r"(?<=[.!?])\s+(?=[A-Z0-9])", text or "") if len(s.strip()) > 20]


def short_hash(text: str) -> str:
    return hashlib.sha1(text.encode("utf-8")).hexdigest()[:12]


def safe_url(url) -> str:
    url = str(url or "").strip()
    parts = urlsplit(url)
    return url if parts.scheme in ("http", "https") and parts.netloc else ""


def read_json(path: Path, default):
    """Missing file -> default. A corrupt file raises, so history is never silently replaced."""
    if not Path(path).exists():
        return default
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def write_text(path: Path, text: str) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(text)
    os.chmod(tmp, 0o644)
    os.replace(tmp, path)


def write_json(path: Path, value) -> None:
    write_text(path, json.dumps(value, indent=1, ensure_ascii=False) + "\n")


def unique_path(directory: Path, stem: str, suffix: str) -> Path:
    """Never overwrite a historical report."""
    path, n = Path(directory) / f"{stem}{suffix}", 2
    while path.exists():
        path, n = Path(directory) / f"{stem}-run{n}{suffix}", n + 1
    return path


class Http:
    """GET with timeout, retries, Retry-After support and per-host pacing."""

    DELAYS = {"export.arxiv.org": 3.2, "api.github.com": 6.5, "api.semanticscholar.org": 3.0,
              "zenodo.org": 2.0, "arxiv.org": 15.0, "api.openalex.org": 0.5, "api.crossref.org": 0.5}

    def __init__(self, session=None, sleep=time.sleep, retries=3, timeout=30):
        self.session = session or requests.Session()
        self.sleep, self.retries, self.timeout = sleep, retries, timeout
        self.last: dict[str, float] = {}
        self.dead: set[str] = set()
        contact = os.environ.get("RP_CONTACT_EMAIL", "")
        repo = os.environ.get("GITHUB_REPOSITORY", "local")
        self.agent = f"ResearchPilot/1.0 (+https://github.com/{repo}{'; mailto:' + contact if contact else ''})"

    def get(self, url, params=None, headers=None, retries=None, stream=False):
        """Return a response (any final status) or None if the host could not be reached."""
        host = urlsplit(url).netloc
        if host in self.dead:
            return None
        headers = {"User-Agent": self.agent, **(headers or {})}
        attempts = retries or self.retries
        response = None
        for attempt in range(attempts):
            wait = self.DELAYS.get(host, 0.3) - (time.monotonic() - self.last.get(host, 0))
            if wait > 0:
                self.sleep(wait)
            try:
                response = self.session.get(url, params=params, headers=headers,
                                            timeout=self.timeout, stream=stream)
            except requests.RequestException as exc:
                log.warning("GET %s failed: %s", host, type(exc).__name__)
                response = None
            self.last[host] = time.monotonic()
            if response is not None and response.status_code not in (429, 500, 502, 503, 504):
                return response
            if attempt + 1 < attempts:
                retry_after = response.headers.get("Retry-After", "") if response is not None else ""
                delay = int(retry_after) if retry_after.isdigit() else 5 * 2 ** attempt
                if delay > 60:  # quota exhausted: stop using this host for this run
                    self.dead.add(host)
                    break
                self.sleep(delay)
        if response is not None and response.status_code == 429:
            self.dead.add(host)
        return response
