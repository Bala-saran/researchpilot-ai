"""Discovery Agent: picks today's problem areas and fetches recent candidate records."""
from __future__ import annotations

from datetime import date, timedelta

from . import sources
from .relevance import score
from .common import has_term, log


def select_topics(config: dict, day: str, only=None) -> list[dict]:
    """Rotate through the configured problem areas so API use stays small."""
    topics = config["topics"]
    if only:
        return [t for t in topics if t["id"] in only]
    n = min(config["topics_per_day"], len(topics))
    start = date.fromisoformat(day).toordinal() * n
    return [topics[(start + i) % len(topics)] for i in range(n)]


def is_relevant(paper: dict, topic: dict) -> bool:
    """Every term group in 'must' needs at least one hit in the title or abstract."""
    text = f"{paper['title']} {paper['abstract']}"
    return all(any(has_term(text, term) for term in group) for group in topic["must"])


def discover(http, config: dict, topics: list[dict], day: str):
    since = (date.fromisoformat(day) - timedelta(days=config["lookback_days"])).isoformat()
    found, health = [], {name: {"ok": 0, "failed": 0, "last_error": ""} for name in config["sources"]}
    for topic in topics:
        for name in config["sources"]:
            try:
                results = sources.SEARCHERS[name](http, topic["query"], since, config["results_per_source"])
            except Exception as exc:  # one failing source must not stop the run
                health[name]["failed"] += 1
                health[name]["last_error"] = str(exc)[:200]
                log.warning("Discovery %s/%s: %s", topic["id"], name, exc)
                continue
            health[name]["ok"] += 1
            for paper in results:
                dated = since <= paper["publication_date"] <= day  # rejects missing and future dates
                if paper["title"] and paper["url"] and dated and is_relevant(paper, topic) and score(paper, topic) != "low":
                    paper.update(domain=topic["domain"], topic_ids=[topic["id"]])
                    found.append(paper)
    log.info("Discovery: %d relevant candidate records", len(found))
    return found, health
