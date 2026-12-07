"""Publication gates and a transparent score. A proposal is published only if every gate passes."""
from __future__ import annotations

import re

from ..ai.analysis import grounded, squash
from ..common import jaccard, tokens
from ..finder import technologies

DIMENSIONS = ("evidence", "relevance", "feasibility", "opportunity", "usefulness")
TEXT_FIELDS = ("title", "short_description", "problem", "why_it_matters", "proposed_solution", "hardware")
LIST_FIELDS = ("existing_solutions", "limitations_of_existing", "expected_outcomes", "applications", "future_scope",
               "architecture", "evaluation_metrics")
NO_HARDWARE = re.compile(r"^(none|no special|not required|n/?a|existing laptops?)", re.I)


def alltext(p):
    return " ".join([p[k] for k in TEXT_FIELDS] + [x for k in LIST_FIELDS for x in p[k]])


def evidence_text(e):
    return f"{e['title']} {e['summary']}"


def find_similar(proposal, ideas, cfg):
    """Return the existing idea that this proposal duplicates, or None. Compares titles and problem+solution."""
    g = cfg["gates"]
    mine = f"{proposal['problem']} {proposal['proposed_solution']}"
    for idea in ideas:
        if jaccard(proposal["title"], idea["title"]) >= g["similarity_title"] \
                or jaccard(mine, f"{idea['problem']} {idea['solution']}") >= g["similarity_content"]:
            return idea
    return None


def url_status(http, url):
    """'dead' for 404/410, 'ok' for any other answer, 'unchecked' when the host cannot be reached."""
    response = http.get(url, retries=1)
    if response is None:
        return "unchecked"
    return "dead" if response.status_code in (404, 410) else "ok"


def check(proposal, by_id, cfg, http=None):
    """Return {passed, reasons, gates, scores, total, quotes, evidence_ids, url_checks}."""
    g, reasons, gates = cfg["gates"], [], {}

    def gate(name, ok, why=""):
        gates[name] = bool(ok)
        if not ok:
            reasons.append(f"{name}: {why}")

    cited = list(dict.fromkeys(proposal["evidence_ids"] + [q["evidence_id"] for q in proposal["evidence_quotes"]]))
    missing = [i for i in cited if i not in by_id]
    gate("sources_exist", not missing, f"cites evidence that was not collected ({', '.join(missing)[:80]})")
    items = [by_id[i] for i in cited if i in by_id]
    kinds = {e["kind"] for e in items}
    gate("minimum_evidence", len(items) >= g["min_evidence_items"] and bool(kinds & {"paper", "limitation", "announcement"}),
         "needs at least two evidence items, one of them a paper, reported limitation or announcement")
    sources = " ".join(squash(evidence_text(e)) for e in items)
    quotes = [q for q in proposal["evidence_quotes"] if q["evidence_id"] in by_id
              and grounded({"quote": q["quote"], "text": ""}, squash(evidence_text(by_id[q["evidence_id"]])))]
    gate("grounded_quotes", len(quotes) >= g["min_grounded_quotes"], "no quote was found in the cited evidence")
    gate("text_quality", all(len(proposal[k]) >= n for k, n in g["min_text"].items()) and 12 <= len(proposal["title"]) <= 120
         and len(set(proposal["architecture"])) >= g["min_modules"], "fields are too short or modules are not distinct")
    text = alltext(proposal)
    claims = [p for p in cfg["unsupported_claim_patterns"] if re.search(p, text, re.I)]
    numbers = [n for n in re.findall(r"\d+(?:\.\d+)?\s?%", text) if n.replace(" ", "") not in sources.replace(" ", "")]
    gate("supported_claims", not claims and not numbers, f"unsupported claim wording or numbers not in the evidence ({(claims + numbers)[:2]})")
    infeasible = [t for t in cfg["infeasible_terms"] if t in text.lower()]
    months_ok = proposal["months_min"] <= proposal["months_max"] and not (
        proposal["difficulty"] == "Beginner" and proposal["months_max"] > 4) and not (
        proposal["difficulty"] == "Advanced" and proposal["months_max"] < 4)
    gate("feasibility", not infeasible and months_ok, f"scope not feasible for a student team ({infeasible[:2] or 'duration vs difficulty'})")
    known = technologies(proposal["technologies"]) or [t for t in proposal["technologies"] if squash(t) in sources]
    gate("technology_relevance", bool(known), "no listed technology is recognised or appears in the evidence")
    checks = {}
    if http is not None and gates["sources_exist"]:
        for e in items[:cfg["limits"]["url_checks_per_proposal"]]:
            checks[e["id"]] = url_status(http, e["url"])
        gate("sources_available", "dead" not in checks.values(), "a cited source no longer exists")
    scores = score(proposal, items, quotes, known)
    total = sum(scores.values())
    gate("score", min(scores.values()) >= g["min_dimension"] and total >= g["min_total"],
         f"score {total}/{g['max_total']} is below the publication threshold")
    return {"passed": not reasons, "reasons": reasons, "gates": gates, "scores": scores, "total": total, "quotes": quotes,
            "evidence_ids": cited, "url_checks": checks}


def score(p, items, quotes, known):
    """Each dimension 0-5 from visible rules. Opportunity is an estimate, never a verified novelty claim."""
    kinds = {e["kind"] for e in items}
    evidence = 1 + (len(items) >= 3) + (len(kinds) >= 2) + bool(kinds & {"paper", "limitation"}) + (len(quotes) >= 2)
    source_tokens = set().union(*[tokens(evidence_text(e)) for e in items]) if items else set()
    mine = tokens(p["problem"])
    overlap = len(mine & source_tokens) / len(mine) if mine else 0
    relevance = 2 + (overlap >= 0.15) + (overlap >= 0.25) + (overlap >= 0.35) + bool(p["target_users"])
    feasibility = 5 - (p["months_max"] > 5) - (p["difficulty"] == "Advanced") - (not NO_HARDWARE.match(p["hardware"].strip())) \
        - (p["budget"] == "Moderate Budget") - (len(p["architecture"]) > 6)
    opportunity = 1 + (len(p["limitations_of_existing"]) >= 1) * 1 + (len(p["limitations_of_existing"]) >= 2) \
        + ("limitation" in kinds) + bool(p["existing_solutions"])
    usefulness = (len(p["applications"]) >= 2) + bool(p["target_users"]) + (len(p["expected_outcomes"]) >= 2) \
        + (len(p["evaluation_metrics"]) >= 2) + bool(p["categories"])
    clamp = lambda v: max(0, min(5, v))
    return {"evidence": clamp(evidence), "relevance": clamp(relevance), "feasibility": clamp(feasibility),
            "opportunity": clamp(opportunity), "usefulness": clamp(usefulness)}


def quality_label(scores):
    return "Strong" if scores["evidence"] >= 4 else "Moderate" if scores["evidence"] == 3 else "Limited"
