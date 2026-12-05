"""Orchestrator's AI stage. Any failure here leaves the metadata pipeline intact."""
from __future__ import annotations

from .. import quality_agent
from ..common import jaccard, log, read_json, repo_root, write_json
from . import analysis
from .service import AIInvalid, AIPaused


def run(ai, http, topics, state, scoring, day):
    """Mutates state['gaps'] and state['projects']; writes analyses and queue. Returns a run summary."""
    analyses = analysis.load_analyses()
    summary = {"enabled": ai.s.enabled, "model": ai.s.model, "analysed": 0, "rejected": 0,
               "gaps": 0, "projects": 0, "status": ""}
    try:
        if ai.available:
            before = {(a["id"], a["content_hash"]) for a in analyses}
            # Reserve requests so comparison, proposal and review can still run.
            limit = min(ai.s.max_papers_per_run, max(1, ai.s.max_requests_per_run - 3))
            analyses, summary["rejected"] = analysis.literature(ai, http, state["papers"], analyses, day, limit, topics)
            summary["analysed"] = len({(a["id"], a["content_hash"]) for a in analyses} - before)
            analysis.save_analyses(analyses)
            _synthesis(ai, topics, state, analyses, scoring, day, summary)
    except AIPaused as exc:
        log.warning("AI paused: %s", exc)
    finally:
        pending = [p["id"] for p in analysis.pending_papers(state["papers"], analyses)]
        summary["pending"] = len(pending)
        summary["status"] = ai.stopped or "ok"
        write_json(repo_root() / "data/usage/queue.json", {"pending_paper_ids": pending, "reason": ai.stopped})
        ai.save()
    return summary


def _synthesis(ai, topics, state, analyses, scoring, day, summary):
    insights_path = repo_root() / "data/analyses/insights.json"
    insights = {i["id"]: i for i in read_json(insights_path, [])}
    for topic in topics:
        if not ai.available:
            return
        try:
            gaps, insight = analysis.novelty(ai, topic, state["papers"], analyses, state["gaps"], day)
        except AIInvalid as exc:
            log.warning("%s", exc)
            continue
        if insight:
            insights[topic["id"]] = insight
            write_json(insights_path, list(insights.values()))
        known = {g["id"] for g in state["gaps"]}
        fresh = [g for g in gaps if g["id"] not in known]
        state["gaps"] += fresh
        summary["gaps"] += len(fresh)
    # One AI proposal per run, one per problem area overall.
    used = {p["topic_id"] for p in state["projects"] if p.get("origin") == "ai"}
    by_topic = {t["id"]: t for t in topics}
    for gap in [g for g in state["gaps"] if g.get("origin") == "ai" and g["topic_id"] in by_topic
                and g["topic_id"] not in used]:
        try:
            draft = analysis.project(ai, by_topic[gap["topic_id"]], gap, day)
            if any(jaccard(draft["title"], p["title"]) >= 0.8 for p in state["projects"]):
                continue
            review = analysis.quality(ai, draft, gap)
        except AIInvalid as exc:
            log.warning("%s", exc)
            continue
        rules = {**scoring, "min_references": 2}
        result = quality_agent.review(draft, {p["id"]: p for p in state["papers"]},
                                      {g["id"]: g for g in state["gaps"]}, state["projects"], rules)
        if result["verdict"] == "rejected":
            log.warning("AI proposal rejected: %s", result["issues"])
            continue
        notes = [f"Unsupported claim: {c}" for c in review["unsupported_claims"]] + \
                [f"Missing evidence: {c}" for c in review["missing_evidence"]]
        draft["quality"] = {"verdict": "needs_manual_review",
                            "issues": result["issues"] + notes + ["AI-drafted: manual review required"]}
        state["projects"].append(draft)
        summary["projects"] += 1
        return
