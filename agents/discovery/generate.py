"""Gemini steps. The model sees numbered evidence and may only cite those ids; URLs always come from our records."""
from __future__ import annotations

import json

from ..ai.service import AIInvalid, AIPaused  # noqa: F401  (re-exported for the engine)

PROPOSE = ("Propose up to {n} distinct final-year engineering projects for a team of up to four students, each solving a "
           "real problem that the EVIDENCE documents. Rules: cite only evidence ids from the list; copy each quote exactly "
           "from that item's text; never invent papers, datasets, links, statistics or results; do not claim a project is "
           "new, first, original, state-of-the-art or unsolved; keep the scope feasible in 1-6 months with free or low-cost "
           "tools; do not repeat any title in EXISTING. If the evidence supports fewer than {n} projects, return fewer.")
UPDATE = ("For each IDEA below, suggest additions that the EVIDENCE directly supports: a new application, a newly "
          "documented limitation, an improvement, a future opportunity or a technology note. Rules: use only the listed "
          "evidence ids; copy a quote exactly from that item's text; one short sentence of text; do not repeat what the idea "
          "already says; return nothing for an idea if no evidence supports an addition.")


def _line(e, chars=420):
    return json.dumps({"id": e["id"], "kind": e["kind"], "title": e["title"], "text": e["summary"][:chars]}, ensure_ascii=False)


def pick_evidence(evidence, day, limit):
    """Newest evidence first, balanced across kinds so one source cannot crowd out the rest."""
    groups = {}
    for e in sorted(evidence, key=lambda e: (e.get("first_seen", ""), e.get("published", "")), reverse=True):
        groups.setdefault(e["kind"], []).append(e)
    out = []
    while len(out) < limit and any(groups.values()):
        for kind in list(groups):
            if groups[kind] and len(out) < limit:
                out.append(groups[kind].pop(0))
    return out


def proposals(ai, evidence, existing_titles, n):
    text = "EVIDENCE (one JSON object per line):\n" + "\n".join(_line(e) for e in evidence)
    text += "\n\nEXISTING TITLES:\n" + "\n".join(existing_titles)
    data, meta = ai.ask("discovery", PROPOSE.format(n=n), text)
    return data["proposals"], meta


def updates(ai, matches):
    """matches: [(idea, [evidence...])]. Returns (suggestions, meta)."""
    parts = []
    for idea, items in matches:
        parts.append(f"IDEA {idea['id']}: {idea['title']}. Problem: {idea['problem'][:240]} Applications: "
                     f"{'; '.join(idea['applications'])[:200]}")
        parts += [_line(e, 300) for e in items]
    data, meta = ai.ask("updates", UPDATE, "\n".join(parts))
    return data["updates"], meta
