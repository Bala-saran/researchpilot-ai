"""Evidence collectors. Each returns normalised items; a failing collector never removes earlier evidence."""
from __future__ import annotations

import os
import re
import xml.etree.ElementTree as ET
from datetime import date, timedelta
from email.utils import parsedate_to_datetime
from urllib.parse import urlsplit
from urllib.robotparser import RobotFileParser

from .. import sources
from ..common import clean, log, now_utc, safe_url, short_hash
from ..discovery_agent import is_relevant, select_topics
from ..relevance import score

KINDS = ("paper", "limitation", "repository", "dataset", "announcement")


class CollectorError(RuntimeError):
    pass


def item(kind, title, url, summary, source, published, topic_ids, ident=None, extra=None):
    url = safe_url(url)
    if not (clean(title) and url):
        return None
    return {"id": ident or "EV-" + short_hash(f"{kind}|{url}"), "kind": kind, "title": clean(title)[:200], "url": url,
            "summary": clean(summary)[:1200], "source": source, "published": (published or "")[:10],
            "topic_ids": sorted(set(topic_ids)), "collected_at": now_utc(), **(extra or {})}


def _topic_ids(text, topics):
    return [t["id"] for t in topics if is_relevant({"title": text, "abstract": ""}, t)]


# --- collectors: fn(ctx) -> list of items --------------------------------------------------------------------

def papers(ctx):
    """Recently collected papers (OpenAlex, arXiv, Semantic Scholar via the research pipeline), relevant only."""
    since = (date.fromisoformat(ctx["day"]) - timedelta(days=ctx["cfg"]["evidence"]["paper_days"])).isoformat()
    by_topic = {t["id"]: t for t in ctx["all_topics"]}
    out = []
    for p in ctx["papers"]:
        if p["first_seen"] < since or p["verification"]["status"] == "Source unavailable" or not p.get("abstract"):
            continue
        ids = [i for i in p["topic_ids"] if i in by_topic and score(p, by_topic[i]) != "low"]
        if ids:
            out.append(item("paper", p["title"], p["url"], p["abstract"], ", ".join(p["sources"]), p["publication_date"], ids, ident=p["id"],
                            extra={"authors": p["authors"][:5]}))
    return [i for i in out if i]


def limitations(ctx):
    """Limitations quoted from analysed papers: documented, unresolved problems."""
    papers_by_id = {p["id"]: p for p in ctx["papers"]}
    out = []
    for a in ctx["analyses"]:
        paper = papers_by_id.get(a["paper_id"])
        if not paper or a.get("quality_status") == "rejected":
            continue
        for c in a["fields"].get("limitations", [])[:2]:
            out.append(item("limitation", f"Limitation reported in: {paper['title']}", paper["url"], c["quote"],
                            ", ".join(paper["sources"]), paper["publication_date"], paper["topic_ids"],
                            ident="EV-" + short_hash(f"lim|{paper['id']}|{c['quote']}"), extra={"paper_id": paper["id"]}))
    return [i for i in out if i]


def repositories(ctx):
    """New or active public GitHub repositories (official search API)."""
    cfg = ctx["cfg"]["evidence"]
    since = (date.fromisoformat(ctx["day"]) - timedelta(days=cfg["repo_days"])).isoformat()
    headers = {"Accept": "application/vnd.github+json"}
    if os.environ.get("GITHUB_TOKEN"):
        headers["Authorization"] = f"Bearer {os.environ['GITHUB_TOKEN']}"
    out = []
    for topic in ctx["topics"]:
        data = sources._json(ctx["http"].get("https://api.github.com/search/repositories", headers=headers, retries=2, params={
            "q": f"{topic['query']} pushed:>{since} stars:>3 fork:false", "sort": "updated", "per_page": cfg["repos_per_topic"]}),
            "GitHub search")
        for r in data.get("items", []):
            out.append(item("repository", r.get("full_name", ""), r.get("html_url"), r.get("description") or "", "GitHub",
                            (r.get("pushed_at") or "")[:10], [topic["id"]],
                            extra={"stars": int(r.get("stargazers_count", 0)), "license": (r.get("license") or {}).get("spdx_id") or ""}))
    return [i for i in out if i]


def datasets(ctx):
    """Public datasets from the Zenodo records API. Licences are recorded, not judged."""
    cfg = ctx["cfg"]["evidence"]
    out = []
    for topic in ctx["topics"]:
        terms = " AND ".join(topic["query"].split())
        data = sources._json(ctx["http"].get("https://zenodo.org/api/records", retries=2, params={
            "q": terms, "type": "dataset", "size": cfg["datasets_per_topic"], "sort": "mostrecent"}), "Zenodo")
        for h in data.get("hits", {}).get("hits", []):
            meta = h.get("metadata", {})
            out.append(item("dataset", meta.get("title", h.get("title", "")), (h.get("links") or {}).get("self_html") or h.get("doi_url"),
                            meta.get("description", ""), "Zenodo", meta.get("publication_date", ""), [topic["id"]],
                            extra={"license": (meta.get("license") or {}).get("id", "") if isinstance(meta.get("license"), dict) else ""}))
    return [i for i in out if i]


def _robots_ok(ctx, url):
    parts = urlsplit(url)
    cache = ctx.setdefault("robots", {})
    if parts.netloc not in cache:
        parser = RobotFileParser()
        response = ctx["http"].get(f"{parts.scheme}://{parts.netloc}/robots.txt", retries=1)
        if response is None:
            cache[parts.netloc] = None
        elif response.status_code == 200:
            parser.parse(response.content.decode("utf-8", "replace").splitlines())
            cache[parts.netloc] = parser
        else:  # no robots.txt: nothing is disallowed
            parser.parse([])
            cache[parts.netloc] = parser
    parser = cache[parts.netloc]
    return parser is not None and parser.can_fetch("ResearchPilot", url)


def _feed_items(content):
    if b"<!ENTITY" in content:
        raise CollectorError("feed rejected: entity declarations")
    try:
        root = ET.fromstring(content)
    except ET.ParseError as exc:
        raise CollectorError("feed is not valid XML") from exc
    tag = lambda e: e.tag.rsplit("}", 1)[-1]
    rows = []
    for e in root.iter():
        if tag(e) not in ("item", "entry"):
            continue
        fields = {tag(c): c for c in e}
        link = fields.get("link")
        href = (link.get("href") or link.text) if link is not None else ""
        pub = next((fields[k] for k in ("pubDate", "published", "updated") if k in fields), None)
        when = ""
        if pub is not None and pub.text:
            try:
                when = parsedate_to_datetime(pub.text).date().isoformat()
            except (TypeError, ValueError):
                when = pub.text.strip()[:10]
        summary = next((fields[k] for k in ("description", "summary") if k in fields), None)
        title = fields.get("title")
        rows.append((title.text if title is not None else "", href, (summary.text if summary is not None else "") or "", when))
    return rows


def announcements(ctx):
    """Technical announcements from public RSS/Atom feeds. Only title, link and a short snippet are kept."""
    cfg = ctx["cfg"]
    since = (date.fromisoformat(ctx["day"]) - timedelta(days=cfg["evidence"]["feed_days"])).isoformat()
    out, failed = [], 0
    for feed in cfg["feeds"]:
        if not _robots_ok(ctx, feed["url"]):
            log.warning("Feed %s skipped (robots.txt or unreachable)", feed["name"])
            failed += 1
            continue
        response = ctx["http"].get(feed["url"], retries=2)
        if response is None or response.status_code != 200:
            failed += 1
            continue
        try:
            rows = _feed_items(response.content)
        except CollectorError:
            failed += 1
            continue
        for title, url, summary, when in rows:
            text = f"{title} {clean(summary)}"
            ids = _topic_ids(text, ctx["all_topics"])
            if ids and when >= since:
                out.append(item("announcement", title, url, clean(summary)[:cfg["evidence"]["summary_chars"]], feed["name"], when, ids))
    if failed == len(cfg["feeds"]):
        raise CollectorError("no feed could be read")
    return [i for i in out if i]


COLLECTORS = {"papers": papers, "limitations": limitations, "repositories": repositories, "datasets": datasets,
              "announcements": announcements}


def collect(http, cfg, all_topics, papers_, analyses, day, only=None):
    """Run every collector. Returns (items, health). One failure is recorded and the others continue."""
    topics = select_topics({"topics": all_topics, "topics_per_day": cfg["evidence"]["topics_per_run"]}, day)
    ctx = {"http": http, "cfg": cfg, "day": day, "topics": topics, "all_topics": all_topics, "papers": papers_, "analyses": analyses}
    items, health = {}, {}
    for name, fn in COLLECTORS.items():
        if only and name not in only:
            continue
        try:
            found = fn(ctx)
            health[name] = {"ok": True, "count": len(found), "at": now_utc()}
        except Exception as exc:  # network, rate limit, invalid data: record and go on
            log.warning("Collector %s failed: %s", name, type(exc).__name__)
            found, health[name] = [], {"ok": False, "count": 0, "at": now_utc(), "error": type(exc).__name__}
        for it in found:
            items.setdefault(it["id"], it)  # de-duplicate by stable id
    seen_urls, unique = set(), []
    for it in items.values():  # the same URL from two collectors is one piece of evidence
        key = (it["kind"], it["url"].rstrip("/").lower())
        if key not in seen_urls:
            seen_urls.add(key)
            unique.append(it)
    return unique, health


def merge(previous, fresh, day, retention_days, keep_ids=()):
    """Add new evidence, refresh seen items, keep old items (also when a collector failed), drop only stale ones."""
    by_id = {e["id"]: e for e in previous}
    for e in fresh:
        old = by_id.get(e["id"], {})
        by_id[e["id"]] = {**e, "first_seen": old.get("first_seen", day), "last_seen": day}
    cutoff = (date.fromisoformat(day) - timedelta(days=retention_days)).isoformat()
    return [e for e in by_id.values() if e["id"] in keep_ids or e.get("last_seen", day) >= cutoff]
