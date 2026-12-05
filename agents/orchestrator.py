"""ResearchPilot Orchestrator: runs the daily cycle and publishes only validated output."""
from __future__ import annotations

import json
import logging
from uuid import uuid4

from . import (discovery_agent, literature_agent, novelty_agent, project_agent, quality_agent,
               reporting, storage, verification_agent)
from .ai import config as ai_config
from .ai import stage as ai_stage
from .ai.service import AIService
from .relevance import relevance
from .common import CODE_ROOT, Http, log, now_utc, repo_root, today_ist, write_json


def load_config():
    read = lambda n: json.loads((CODE_ROOT / "config" / n).read_text(encoding="utf-8"))
    return read("topics.json"), read("aspects.json"), read("scoring.json")


def _stage(run, name, fn, fallback):
    """A failing stage is recorded and the run continues without its output."""
    try:
        return fn()
    except Exception as exc:
        log.exception("%s failed", name)
        run["errors"].append(f"{name}: {type(exc).__name__}: {exc}"[:300])
        return fallback


def run_daily(http=None, day=None, only_topics=None, ai=None):
    http, day = http or Http(), day or today_ist()
    config, aspects, scoring = load_config()
    state = storage.load()
    run = {"id": f"RUN-{now_utc()}-{uuid4().hex[:6]}", "date": day, "started_at": now_utc(), "status": "success", "errors": []}

    topics = discovery_agent.select_topics(config, day, only_topics)
    candidates, health = discovery_agent.discover(http, config, topics, day)
    run.update(topics=[t["id"] for t in topics], sources=health)

    if not any(h["ok"] for h in health.values()):
        run.update(status="failed", finished_at=now_utc(), new_papers=0, new_gaps=0, new_projects=0,
                   duplicates_skipped=0, report="")
        run["errors"].append("No research source could be reached; research data left unchanged")
        state["runs"].append(run)
        write_json(repo_root() / storage.FILES["runs"], state["runs"])
        storage.write_manifest({"last_attempt": now_utc(), "last_status": "failed"})
        return run

    new, duplicates, _ = literature_agent.process(candidates, state["papers"], scoring, day)
    # An unverified record must never look verified, so a failed check marks it for manual review.
    stale = sorted((p for p in state["papers"] if p["verification"]["status"] != verification_agent.VERIFIED),
                   key=lambda p: p["verification"]["checked_at"])[:scoring["recheck_per_day"]]
    _stage(run, "verification", lambda: verification_agent.verify(http, new + stale), None)
    for paper in new:
        paper.setdefault("verification", {"status": verification_agent.MANUAL, "confidence": "Low",
            "flags": ["Verification did not run"], "method": "none", "checks": {}, "checked_at": now_utc()})
    papers = state["papers"] + new

    gaps = _stage(run, "novelty", lambda: novelty_agent.analyse(
        http, topics, aspects, [p for p in papers if relevance(p, {t["id"]: t for t in config["topics"]}) != "low"],
        state["projects"], scoring, day), [])
    all_gaps = storage.upsert(state["gaps"], gaps)
    proposals = _stage(run, "project", lambda: project_agent.propose(
        topics, aspects, gaps, papers, state["projects"], scoring, day), [])
    accepted, rejected = _stage(run, "quality", lambda: quality_agent.run(
        proposals, papers, all_gaps, state["projects"], scoring), ([], []))

    known_gaps = {g["id"] for g in state["gaps"]}
    topic_rows = [{"id": t["id"], "name": t["name"], "domain": t["domain"], "problem": t["problem"],
                   "priority_area": t["priority"], "first_seen": day, "last_searched": day,
                   "paper_count": sum(t["id"] in p["topic_ids"] for p in papers)} for t in topics]
    if run["errors"] or any(h["failed"] for name, h in health.items()
                            if name not in config.get("optional_sources", [])):
        run["status"] = "partial"
    run.update(finished_at=now_utc(), new_papers=len(new), duplicates_skipped=duplicates,
               new_gaps=sum(g["id"] not in known_gaps for g in gaps), new_projects=len(accepted), report="")

    ai_state = {"papers": papers, "gaps": list(all_gaps), "projects": state["projects"] + accepted}
    service = ai or AIService(ai_config.load(), day=day)
    # Compare across every problem area with analyses; unchanged comparisons come from cache.
    all_topics = config["topics"]
    run["ai"] = _stage(run, "ai", lambda: ai_stage.run(service, http, all_topics, ai_state, scoring, day),
                       {"enabled": service.s.enabled, "status": "AI stage failed"})
    all_gaps = ai_state["gaps"]
    run["new_gaps"] += run["ai"].get("gaps", 0)
    run["new_projects"] += run["ai"].get("projects", 0)
    if run["errors"] and run["status"] == "success":
        run["status"] = "partial"

    state.update(papers=papers, gaps=all_gaps, projects=ai_state["projects"],
                 topics=storage.upsert(state["topics"], topic_rows), runs=state["runs"] + [run])
    for kind in storage.SCHEMAS:  # validate before writing any file, reports included
        storage.validate(kind, state[kind])
    run["report"] = reporting.daily_report(day, run, new, gaps, accepted, rejected)
    for topic in topics:
        fresh = [p for p in new if topic["id"] in p["topic_ids"]]
        if fresh:
            reporting.literature_review(day, topic, fresh, [g for g in gaps if g["topic_id"] == topic["id"]])
    storage.save(state, scoring["recent_window"])
    write_json(repo_root() / f"data/source-health/{day[:7]}.json", [
        {"run_id": r["id"], "date": r["date"], "sources": r["sources"]}
        for r in state["runs"] if r["date"][:7] == day[:7]])
    storage.write_manifest({"last_attempt": run["finished_at"], "last_success": run["finished_at"],
                            "last_status": run["status"]})
    return run


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    print(json.dumps(run_daily(), indent=1))
