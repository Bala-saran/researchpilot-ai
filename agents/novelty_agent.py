"""Novelty Agent: finds aspects that are rarely mentioned in the screened literature.

This is a screening heuristic over abstracts. It cannot prove that a gap exists.
"""
from __future__ import annotations

from . import sources
from .common import has_term, log, now_utc, short_hash
from .verification_agent import UNAVAILABLE

DIFFERENT, CROWDED = "Potentially differentiated", "Existing research is crowded"
UNCLEAR, HYPOTHESIS = "Research gap unclear", "Hypothesis requiring further validation"


def classify(n_papers, aspect_count, repo_count, supported, scoring):
    if n_papers < scoring["min_papers_for_gap"]:
        return UNCLEAR
    if (aspect_count or 0) >= scoring["crowded_aspect_count"] or (repo_count or 0) >= scoring["crowded_repo_count"]:
        return CROWDED
    if aspect_count is None or repo_count is None:
        return HYPOTHESIS
    return DIFFERENT if supported else HYPOTHESIS


def _lookup(fn, *args):
    try:
        return fn(*args)
    except Exception as exc:
        log.warning("Prior-art lookup failed: %s", exc)
        return None


def candidate_aspects(corpus, aspects, scoring):
    """Aspects mentioned by at most rare_aspect_ratio of the abstracts, rarest first."""
    rows = []
    for aspect in aspects.values():
        hits = [p for p in corpus if any(has_term(f"{p['title']} {p['abstract']}", t) for t in aspect["terms"])]
        quotes = [{"paper_id": p["id"], "quote": s} for p in corpus for s in p.get("limitations", [])
                  if any(has_term(s, t) for t in aspect["terms"])][:3]
        ratio = len(hits) / len(corpus)
        if ratio <= scoring["rare_aspect_ratio"]:
            rows.append((not quotes, ratio, aspect["id"], aspect, hits, quotes))
    return [r[3:] for r in sorted(rows, key=lambda r: r[:3])]


def analyse(http, topics, aspects, papers, projects, scoring, day):
    gaps = []
    for topic in topics:
        corpus = sorted((p for p in papers if topic["id"] in p["topic_ids"] and p.get("abstract")
                         and p["verification"]["status"] != UNAVAILABLE),
                        key=lambda p: p["publication_date"], reverse=True)
        if len(corpus) < scoring["min_papers_for_gap"]:
            log.info("Novelty: %s has only %d papers, no gap assessed", topic["id"], len(corpus))
            continue
        datasets = _lookup(sources.zenodo_datasets, http, " ".join(topic["query"].split()[:3]))
        general = [p for p in corpus if p.get("limitations")]
        for aspect, hits, quotes in candidate_aspects(corpus, aspects, scoring)[:scoring["max_gaps_per_topic"]]:
            phrase = f"{' '.join(topic['query'].split()[:3])} {aspect['terms'][0]}"
            count = _lookup(sources.openalex_count, http, phrase)
            repos = _lookup(sources.github_repos, http, phrase)
            label = classify(len(corpus), count, repos and repos["count"], bool(quotes), scoring)
            representative = corpus[:6]
            gaps.append({
                "id": "GAP-" + short_hash(f"{topic['id']}|{aspect['id']}"),
                "topic_id": topic["id"], "aspect_id": aspect["id"], "domain": topic["domain"],
                "title": f"{topic['name']}: limited attention to {aspect['label']}",
                "classification": label, "origin": "rules", "confidence": "Low",
                "validation_status": "Not manually validated",
                "evidence_label": "Partly supported by statements in abstracts" if quotes else "Hypothesis",
                "existing_research": [{"paper_id": p["id"], "title": p["title"],
                                       "statement": p.get("objective", "")} for p in representative],
                "documented_limitations": quotes or [{"paper_id": p["id"], "quote": p["limitations"][0]}
                                                     for p in general[:3]],
                "limitations_relate_to_gap": bool(quotes),
                "not_addressed": (f"{len(hits)} of {len(corpus)} screened abstracts mention {aspect['label']}. "
                                  "A missing mention in an abstract does not show the full paper ignores it."),
                "why_it_matters": aspect["why"],
                "further_research": ["Read the full text of the closest papers.",
                                     f"Search further databases and patents for '{phrase}'.",
                                     "Confirm the need with intended users before building."],
                "evidence": {"papers_screened": len(corpus), "papers_mentioning": len(hits),
                             "search_phrase": phrase, "openalex_matches": count, "repositories": repos,
                             "datasets": datasets, "checked_at": now_utc()},
                "similar_projects": [p["id"] for p in projects if p["topic_id"] == topic["id"]],
                "references": [p["id"] for p in representative],
                "first_seen": day, "last_assessed": day,
            })
    log.info("Novelty: %d gap assessments", len(gaps))
    return gaps
