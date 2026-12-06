"""Project Finder: joins curated ideas with collected evidence. Deterministic; makes no AI requests."""
from __future__ import annotations

from .common import CODE_ROOT, read_json, repo_root
from .relevance import score
from .verification_agent import UNAVAILABLE

OPPORTUNITY, EXISTING = "Potential research opportunity", "Existing work found"
LIMITED, INVESTIGATE = "Limited evidence", "Needs further investigation"
VALIDATION = "Human validation required"
MIN_PAPERS = 3
ETHICS = ["Get consent before collecting data from people and follow your institution's ethics rules.",
          "Check the licence of every dataset and library before use.",
          "Report failures and limits honestly; do not claim the project is unique or complete."]


def _label(related, quotes, gaps):
    """A label never rests on a word being absent from abstracts."""
    if len(related) < MIN_PAPERS:
        return LIMITED, f"Only {len(related)} related paper(s) collected so far."
    supported = [g for g in gaps if g.get("limitations_relate_to_gap") and g.get("documented_limitations")
                 and g["classification"] != "Existing research is crowded"]
    if supported or len({q["paper_id"] for q in quotes}) >= 2:
        return OPPORTUNITY, "Collected papers state limitations or open questions that could be investigated."
    if any(g["classification"] == "Existing research is crowded" for g in gaps) or len(related) >= 8:
        return EXISTING, f"{len(related)} related papers collected; read them before choosing your angle."
    return INVESTIGATE, "Related work exists, but the collected text does not show a clear opening."


def build_ideas(root=None):
    root = root or repo_root()
    meta = read_json(CODE_ROOT / "config/ideas.json", {})
    topics = {t["id"]: t for t in read_json(CODE_ROOT / "config/topics.json", {})["topics"]}
    papers = [p for f in sorted((root / "data/papers/archive").glob("*.json")) for p in read_json(f, [])]
    analyses = {a["paper_id"]: a for f in sorted((root / "data/analyses").glob("20*.json")) for a in read_json(f, [])}
    insights = {i["id"]: i for i in read_json(root / "data/analyses/insights.json", [])}
    all_gaps = read_json(root / "data/research_gaps/gaps.json", [])
    projects = read_json(root / "data/projects/projects.json", [])
    notes = read_json(root / "data/validation_notes.json", {})
    ideas = []
    for key, extra in meta.items():
        topic, bp = topics[key], topics[key]["project"]
        related = []
        for p in papers:
            level = analyses.get(p["id"], {}).get("relevance") or score(p, topic)
            if key in p.get("topic_ids", []) and level != "low" and p["verification"]["status"] != UNAVAILABLE:
                related.append((level == "high", p["publication_date"], p))
        related = [r[2] for r in sorted(related, key=lambda r: r[:2], reverse=True)]
        ids = {p["id"] for p in related}
        quotes, approaches = [], []
        for p in related:
            analysis = analyses.get(p["id"])
            if analysis:
                quotes += [{"paper_id": p["id"], "quote": c["quote"], "source": "AI-extracted quote"}
                           for c in analysis["fields"].get("limitations", [])[:2]]
                approaches += [{"paper_id": p["id"], "text": c["text"], "source": "AI-assisted summary"}
                               for c in analysis["fields"].get("methodology", [])[:1]]
            else:
                quotes += [{"paper_id": p["id"], "quote": q, "source": "Rule-extracted quote"}
                           for q in p.get("limitations", [])[:1]]
                if p.get("objective"):
                    approaches.append({"paper_id": p["id"], "text": p["objective"], "source": "Quoted from abstract"})
        gaps = [g for g in all_gaps if g["topic_id"] == key and set(g["references"]) <= ids | {p["id"] for p in papers}]
        status, reason = _label(related, quotes, gaps)
        note = notes.get("IDEA-" + key)
        insight = insights.get(key, {})
        ideas.append({
            "id": "IDEA-" + key, "title": bp["title"], "domains": extra["domains"], "problem": topic["problem"],
            "why": extra["why"], "users": topic["users"], "difficulty": extra["difficulty"], "months": extra["months"],
            "budget": extra["budget"], "cost_estimate": bp["cost"], "categories": extra["categories"],
            "skills": extra["skills"], "individual_ok": extra["individual_ok"], "featured": extra["featured"],
            "stack": bp["stack"], "existing_approaches": bp["existing_approaches"], "solution": bp["solution"],
            "different": extra["different"], "modules": bp["architecture"], "team_roles": bp["team"],
            "database": extra["database"], "datasets": bp["datasets"], "dataset_links": extra["dataset_links"],
            "data_collection": bp["collection"], "hardware": bp["hardware"], "metrics": bp["metrics"],
            "risks": bp["risks"] + ETHICS,
            "novelty": {"label": status, "reason": reason, "method": "Rule-based assessment",
                        "validation": note["status"] if note else VALIDATION, "human_note": note or None},
            "evidence": {"papers": len(related), "quotes": len(quotes),
                         "level": "Several related papers" if len(related) >= 6 else
                                  "Some related papers" if len(related) >= MIN_PAPERS else LIMITED},
            "similar_research": approaches[:6], "limitations": quotes[:6],
            "ai_insights": [{"summary": r["summary"], "papers": sorted({e["paper_id"] for e in r["evidence"]})}
                            for r in insight.get("recurring_limitations", [])
                            if {e["paper_id"] for e in r["evidence"]} <= ids],
            "gap_ids": [g["id"] for g in gaps][:5],
            "project_ids": [p["id"] for p in projects if p["topic_id"] == key],
            "references": [{k: p[k] for k in ("id", "title", "authors", "publication_date", "url")}
                           | {"status": p["verification"]["status"]} for p in related[:10]],
            "added": extra["added"],
            "updated": max([extra["added"]] + [p["first_seen"] for p in related]),
        })
    return ideas
