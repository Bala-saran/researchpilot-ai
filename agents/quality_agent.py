"""Quality Agent: rejects incomplete proposals and flags weak ones for manual review."""
from __future__ import annotations

import re

from .common import jaccard, log
from .verification_agent import UNAVAILABLE, VERIFIED

REQUIRED = ["title", "domain", "problem", "target_users", "existing_approaches", "research_gap",
            "proposed_solution", "key_innovation", "architecture", "technology_stack", "dataset_requirements",
            "data_collection", "hardware", "team", "roadmap", "evaluation_metrics", "expected_outcome",
            "risks", "estimated_cost", "references"]
OVERCLAIM = re.compile(r"(first[- ]ever|completely novel|entirely new|no (existing|prior) (work|research)|"
                       r"never been (done|studied)|guaranteed?|proven gap)", re.I)


def fingerprint(project):
    return f"{project['problem']} {project['proposed_solution']}"


def review(project, papers_by_id, gaps_by_id, history, scoring):
    """Return {'verdict': approved|needs_manual_review|rejected, 'issues': [...]}."""
    errors, warnings = [], []
    errors += [f"Missing field: {f}" for f in REQUIRED if not project.get(f)]
    if len({m["responsibility"] for m in project.get("team", [])}) != 4:
        errors.append("Needs four distinct team responsibilities")
    if [m["month"] for m in project.get("roadmap", [])] != [1, 2, 3, 4, 5, 6]:
        errors.append("Roadmap must cover six months")
    if len(project.get("evaluation_metrics", [])) < 2:
        errors.append("Needs at least two evaluation metrics")
    refs = [papers_by_id.get(i) for i in project.get("references", [])]
    if None in refs:
        errors.append("Reference to an unknown paper")
    refs = [r for r in refs if r]
    if len(refs) < scoring["min_references"]:
        errors.append("Too few references")
    if any(r["verification"]["status"] == UNAVAILABLE for r in refs):
        errors.append("A cited source is unavailable")
    gap = gaps_by_id.get(project.get("gap_id"))
    if not gap or not gap.get("evidence_label"):
        errors.append("No evidence-labelled research gap")
    claims = " ".join(str(project.get(f, "")) for f in ("title", "research_gap", "proposed_solution", "expected_outcome"))
    if OVERCLAIM.search(claims):
        errors.append("Unsupported novelty or certainty claim")
    for other in history:
        if other["id"] != project["id"] and \
                jaccard(fingerprint(project), fingerprint(other)) >= scoring["project_duplicate_similarity"]:
            errors.append(f"Duplicate of {other['id']}")
            break
    if refs and sum(r["verification"]["status"] == VERIFIED for r in refs) < len(refs) / 2:
        warnings.append("Fewer than half of the references have verified metadata")
    if not project.get("dataset_search_results"):
        warnings.append("No candidate dataset found automatically; confirm data availability")
    if gap and gap["evidence_label"] == "Hypothesis":
        warnings.append("Research gap is a hypothesis")
    if project.get("feasibility") == "Low":
        warnings.append("Low six-month feasibility")
    verdict = "rejected" if errors else "needs_manual_review" if warnings else "approved"
    return {"verdict": verdict, "issues": errors + warnings}


def run(proposals, papers, gaps, history, scoring):
    papers_by_id = {p["id"]: p for p in papers}
    gaps_by_id = {g["id"]: g for g in gaps}
    accepted, rejected = [], []
    for project in proposals:
        project["quality"] = review(project, papers_by_id, gaps_by_id, history + accepted, scoring)
        (rejected if project["quality"]["verdict"] == "rejected" else accepted).append(project)
    log.info("Quality: %d accepted, %d rejected", len(accepted), len(rejected))
    return accepted, rejected
