"""Rule-based topic relevance: 'high', 'medium' or 'low'. Low means a passing mention only."""
from __future__ import annotations

import re

from .common import has_term


def _mentions(text, terms):
    total = 0
    for term in terms:
        stem = re.escape(term.rstrip("*").lower())
        tail = "" if term.endswith("*") else r"s?(?!\w)"
        total += len(re.findall(r"(?<!\w)" + stem + tail, text.lower()))
    return total


def score(paper, topic):
    title, text = paper.get("title", ""), f"{paper.get('title', '')} {paper.get('abstract', '')}"
    groups = topic["must"]
    if any(_mentions(text, g) == 0 for g in groups):
        return "low"
    in_title = sum(any(has_term(title, t) for t in g) for g in groups)
    if in_title >= min(2, len(groups)):
        return "high"
    # The main subject must be in the title or discussed repeatedly.
    return "medium" if in_title or _mentions(text, groups[0]) >= 3 else "low"


def relevance(paper, topics_by_id):
    scores = [score(paper, topics_by_id[t]) for t in paper.get("topic_ids", []) if t in topics_by_id]
    return next((level for level in ("high", "medium", "low") if level in scores), "medium")
