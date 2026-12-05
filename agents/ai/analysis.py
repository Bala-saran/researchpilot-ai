"""AI work of the Literature, Novelty, Project and Quality agents, with deterministic grounding checks."""
from __future__ import annotations

import json
import re

from ..common import jaccard, log, now_utc, read_json, repo_root, short_hash, write_json
from ..verification_agent import UNAVAILABLE
from .fulltext import arxiv_full_text
from .service import AIInvalid, AIPaused, PROMPT_VERSION

LIST_FIELDS = ["methodology", "datasets", "results", "limitations", "future_work", "technologies"]
MONTHS_NOTE = "Estimate proposed by an AI model; not a quotation"


def squash(text):
    return re.sub(r"\s+", " ", str(text or "")).strip().lower()


def grounded(claim, source):
    """The quote must be in the source, and every number in the statement must be too."""
    quote = squash(claim.get("quote"))
    if len(quote) < 3 or quote not in source:
        return False
    return all(n in source for n in re.findall(r"\d+(?:\.\d+)?", claim.get("text", "")))


def check_analysis(data, source_text):
    source, fields, dropped = squash(source_text), {}, 0
    for name in ["objective", "problem"]:
        claim = data.get(name)
        fields[name] = claim if claim and grounded(claim, source) else None
        dropped += bool(claim) and fields[name] is None
    for name in LIST_FIELDS:
        fields[name] = [c for c in data.get(name, []) if grounded(c, source)]
        dropped += len(data.get(name, [])) - len(fields[name])
    kept = sum(bool(v) for v in fields.values())
    return fields, dropped, kept


def load_analyses():
    return [a for f in sorted((repo_root() / "data/analyses").glob("20*.json")) for a in read_json(f, [])]


def save_analyses(analyses):
    months = {}
    for item in analyses:
        months.setdefault(item["first_seen"][:7], []).append(item)
    for month, rows in months.items():
        write_json(repo_root() / f"data/analyses/{month}.json", rows)


def content_hash(paper):
    return short_hash(f"{PROMPT_VERSION}|{paper['title']}|{paper['abstract']}")


def pending_papers(papers, analyses):
    done = {(a["paper_id"], a["content_hash"]) for a in analyses}
    rows = [p for p in papers if p.get("abstract") and p["verification"]["status"] != UNAVAILABLE
            and (p["id"], content_hash(p)) not in done]
    return sorted(rows, key=lambda p: (p["first_seen"], p["publication_date"]), reverse=True)


def literature(ai, http, papers, analyses, day, limit, topics=None):
    """Analyse pending papers, newest first. Returns (analyses, rejected_count)."""
    rejected = 0
    for paper in pending_papers(papers, analyses)[:limit]:
        if not ai.available:
            break
        body = arxiv_full_text(http, paper.get("arxiv_id")) if ai.s.full_text else ""
        source = f"{paper['title']}\n{body or paper['abstract']}"
        try:
            problems = " ".join(t["problem"] for t in (topics or []) if t["id"] in paper["topic_ids"])
            data, meta = ai.ask("literature", "Extract the research details of this paper. Rate its relevance "
                                f"to this problem as high, medium or low: {problems or 'not specified'}", source)
        except AIInvalid as exc:
            log.warning("%s", exc)
            rejected += 1
            continue
        except AIPaused as exc:
            log.warning("Literature analysis paused: %s", exc)
            break
        fields, dropped, kept = check_analysis(data, ai.clip(source)[0])
        if not kept:  # nothing traceable to the source: reject, stays pending
            rejected += 1
            continue
        basis = "abstract-only" if not body else "partial-full-text" if meta["truncated"] else "full-text"
        analyses = [a for a in analyses if a["paper_id"] != paper["id"]] + [{
            "id": "ANA-" + short_hash(paper["id"]), "paper_id": paper["id"], "relevance": data.get("relevance"), "content_hash": content_hash(paper),
            "analysis_basis": basis, "fields": fields, "unsupported_removed": dropped,
            "quality_status": "needs_review" if dropped else "grounded",
            "model": meta["model"], "analysed_at": meta["analysed_at"], "input_tokens": meta["input_tokens"],
            "output_tokens": meta["output_tokens"], "first_seen": day}]
    return analyses, rejected


def _quotes_of(analysis):
    f = analysis["fields"]
    claims = [c for c in [f.get("objective"), f.get("problem")] if c]
    return claims + [c for name in LIST_FIELDS for c in f.get(name, [])]


def _evidence(items, sources):
    return [e for e in items if e["paper_id"] in sources and len(squash(e["quote"])) > 10
            and squash(e["quote"]) in sources[e["paper_id"]]]


def novelty(ai, topic, papers, analyses, existing_gaps, day):
    """Cross-paper comparison for one topic. Only evidence quoted from the supplied extracts survives."""
    by_paper = {a["paper_id"]: a for a in analyses}
    # Stable order, so unchanged content produces the same prompt and is answered from cache.
    chosen = sorted((p for p in papers if topic["id"] in p["topic_ids"] and p["id"] in by_paper
                     and by_paper[p["id"]].get("relevance") != "low"
                     and p["verification"]["status"] != UNAVAILABLE),
                    key=lambda p: (p["publication_date"], p["id"]), reverse=True)[:12]
    if len(chosen) < 3:
        return [], None
    source = "\n".join(json.dumps({"paper_id": p["id"], "title": p["title"],
                       "extracts": {k: [c["quote"] for c in by_paper[p["id"]]["fields"].get(k, [])]
                                    for k in LIST_FIELDS}}, ensure_ascii=False) for p in chosen)
    data, meta = ai.ask("novelty", f"Compare these papers on: {topic['name']}. Report recurring limitations, "
                        "conflicting reported findings, and up to two underexplored opportunities. Support each "
                        "item with paper_id and exact quotes from the extracts.", source)
    sources = {p["id"]: squash(" ".join(c["quote"] for c in _quotes_of(by_paper[p["id"]]))) for p in chosen}
    titles = {p["id"]: p["title"] for p in chosen}
    gaps = []
    for item in data["opportunities"][:2]:
        evidence = _evidence(item["evidence"], sources)
        refs = sorted({e["paper_id"] for e in evidence})
        if len(refs) < 2 or any(jaccard(item["title"], g["title"]) >= 0.6 for g in existing_gaps + gaps
                                if g["topic_id"] == topic["id"]):
            continue
        gaps.append({
            "id": "GAP-" + short_hash(f"ai|{topic['id']}|{squash(item['title'])}"), "origin": "ai",
            "topic_id": topic["id"], "aspect_id": "ai", "domain": topic["domain"], "title": item["title"],
            "classification": "Hypothesis requiring further validation",
            "evidence_label": f"AI interpretation of quotes from {len(refs)} papers",
            "confidence": "Medium" if len(refs) >= 3 else "Low", "validation_status": "Not manually validated",
            "existing_research": [{"paper_id": r, "title": titles[r], "statement": ""} for r in refs],
            "documented_limitations": evidence, "limitations_relate_to_gap": True,
            "not_addressed": item["not_addressed"], "why_it_matters": item["why_it_matters"],
            "further_research": ["Read the full text of the cited papers.", "Search for work that already addresses this."],
            "evidence": {"papers_screened": len(chosen), "papers_mentioning": len(refs), "model": meta["model"],
                         "checked_at": meta["analysed_at"]},
            "references": refs, "first_seen": day, "last_assessed": day})
    keep = lambda rows: [{"summary": r["summary"], "evidence": _evidence(r["evidence"], sources)}
                         for r in rows if len({e["paper_id"] for e in _evidence(r["evidence"], sources)}) >= 2]
    datasets = {}
    for p in chosen:
        for c in by_paper[p["id"]]["fields"].get("datasets", []):
            datasets.setdefault(c["text"], []).append(p["id"])
    insight = {"id": topic["id"], "name": topic["name"], "papers_compared": [p["id"] for p in chosen],
               "recurring_limitations": keep(data["recurring_limitations"]), "possible_conflicts": keep(data["conflicts"]),
               "dataset_coverage": datasets, "model": meta["model"], "analysed_at": now_utc()}
    return gaps, insight


def project(ai, topic, gap, day):
    quotes = "\n".join(f"{e['paper_id']}: {e['quote']}" for e in gap["documented_limitations"])
    data, meta = ai.ask("project", "Propose one project for a four-member final-year engineering team lasting six "
                        "months, using only the evidence given. Do not claim novelty. Give four distinct team roles "
                        "and six monthly milestones.",
                        f"Problem area: {topic['problem']}\nOpportunity: {gap['title']}. {gap['not_addressed']}\n{quotes}")
    simple = ["title", "problem", "proposed_solution", "key_innovation", "data_collection", "hardware",
              "expected_outcome", "objectives", "methodology", "architecture", "technology_stack",
              "evaluation_metrics", "target_users"]
    return {**{k: data[k] for k in simple},
            "id": "PRJ-" + short_hash(f"ai|{gap['id']}"), "origin": "ai", "topic_id": topic["id"], "aspect_id": "ai",
            "gap_id": gap["id"], "first_seen": day, "domain": topic["domain"], "priority_area": topic["priority"],
            "generation_method": f"Drafted by {meta['model']} from quoted evidence. Check every claim.",
            "existing_approaches": [data["existing_research"]], "research_gap": data["opportunity"],
            "novelty_assessment": gap["classification"], "dataset_requirements": data["datasets"],
            "dataset_search_results": [], "risks": data["limitations"] + ["Datasets named by the model must be confirmed to exist."],
            "estimated_cost": f"{data['estimated_cost']} ({MONTHS_NOTE})",
            "team": [{"member": f"Member {i}", "responsibility": r} for i, r in enumerate(data["team"], 1)],
            "roadmap": [{"month": i, "milestone": m} for i, m in enumerate(data["roadmap"], 1)],
            "feasibility": "Medium", "references": gap["references"]}


def quality(ai, draft, gap):
    """Second-pass check of a drafted proposal against its evidence."""
    evidence = "\n".join(e["quote"] for e in gap["documented_limitations"])
    claims = json.dumps({k: draft[k] for k in ["title", "problem", "existing_approaches", "research_gap",
                                              "proposed_solution", "expected_outcome"]}, ensure_ascii=False)
    data, _ = ai.ask("quality", "List factual claims about existing research in the PROPOSAL that the EVIDENCE does "
                     "not support, and evidence that is missing. Design suggestions are not factual claims.",
                     f"EVIDENCE:\n{evidence}\n\nPROPOSAL:\n{claims}")
    return data
