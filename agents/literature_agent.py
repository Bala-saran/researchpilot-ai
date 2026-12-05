"""Literature Agent: de-duplicates records and extracts statements from abstracts, verbatim."""
from __future__ import annotations

import re

from .common import has_term, jaccard, log, norm_title, sentences, short_hash

OBJECTIVE = re.compile(r"\b(we (propose|present|introduce|investigate|study|develop|aim|explore|examine)|"
                       r"this (paper|study|work|research|article)|the (aim|objective|purpose|goal) of)", re.I)
LIMITATION = re.compile(r"\b(limitations?|future (work|research|studies)|remains? (a )?(challenge|open|unclear)|"
                        r"(we|this study) (did|does|do) not|(has|have) not (yet )?been|further (research|work|study) is)", re.I)
METHODS = ["convolutional neural network", "transformer", "large language model", "random forest",
           "support vector machine", "gradient boosting", "XGBoost", "LSTM", "graph neural network",
           "federated learning", "transfer learning", "reinforcement learning", "object detection",
           "quantization", "knowledge distillation", "survey", "questionnaire", "interview",
           "user study", "systematic review", "simulation", "field study", "YOLO", "BERT"]


def paper_id(paper: dict) -> str:
    key = paper["doi"] or norm_title(paper["title"])
    return "PAP-" + short_hash(key)


def arxiv_id(paper: dict) -> str:
    if paper.get("source") == "arXiv":
        return paper.get("source_id", "")
    match = re.search(r"arxiv[./](?:abs/)?(\d{4}\.\d{4,5})", f"{paper.get('doi', '')} {paper.get('url', '')}", re.I)
    return match.group(1) if match else paper.get("arxiv_id", "")


class DuplicateIndex:
    """Matches on DOI, arXiv id, exact title, or near-identical title with a shared author."""

    def __init__(self, papers=(), threshold=0.9):
        self.threshold, self.keys, self.papers = threshold, {}, []
        for paper in papers:
            self.add(paper)

    @staticmethod
    def _keys(p):
        pairs = (("doi", p.get("doi")), ("arxiv", arxiv_id(p)), ("title", norm_title(p.get("title"))))
        return [f"{kind}:{value}" for kind, value in pairs if value]

    @staticmethod
    def _surnames(p):
        return {a.split()[-1].lower() for a in p.get("authors", []) if a.split()}

    def find(self, paper):
        for key in self._keys(paper):
            if key in self.keys:
                return self.keys[key]
        for other in self.papers:
            if self._surnames(paper) & self._surnames(other) and \
                    jaccard(paper["title"], other["title"]) >= self.threshold:
                return other
        return None

    def add(self, paper):
        self.papers.append(paper)
        for key in self._keys(paper):
            self.keys.setdefault(key, paper)


def analyse(paper: dict) -> dict:
    """Only quotes or keyword matches from the abstract. Nothing is generated or inferred."""
    parts = sentences(paper["abstract"])
    return {
        "analysis_basis": "abstract-only" if paper["abstract"] else "metadata-only",
        "objective": next((s for s in parts if OBJECTIVE.search(s)), ""),
        "methodology": [m for m in METHODS if has_term(paper["abstract"], m)],
        "limitations": [s for s in parts if LIMITATION.search(s)][:3],
    }


def merge(target: dict, extra: dict) -> None:
    for field in ("doi", "abstract", "venue", "publication_date", "authors", "url"):
        if not target.get(field) and extra.get(field):
            target[field] = extra[field]
    target["sources"] = sorted(set(target.get("sources", [])) | set(extra.get("sources", [])))
    target["topic_ids"] = sorted(set(target.get("topic_ids", [])) | set(extra.get("topic_ids", [])))


def process(candidates: list[dict], history: list[dict], scoring: dict, day: str):
    """Return (new papers, number of duplicates dropped, ids of old papers that gained a topic)."""
    index = DuplicateIndex(history, scoring["title_duplicate_similarity"])
    new, duplicates, touched, per_topic = [], 0, set(), {}
    for cand in candidates:
        cand["sources"] = [cand["source"]]
        cand["arxiv_id"] = arxiv_id(cand)
        match = index.find(cand)
        if match:
            duplicates += 1
            before = (list(match.get("topic_ids", [])), list(match.get("sources", [])))
            merge(match, cand)
            if "id" in match and match.get("first_seen") != day and before != (match["topic_ids"], match["sources"]):
                touched.add(match["id"])
            continue
        topic = cand["topic_ids"][0]
        if len(cand["abstract"]) < scoring["min_abstract_chars"] or \
                per_topic.get(topic, 0) >= scoring["max_new_papers_per_topic"]:
            continue
        per_topic[topic] = per_topic.get(topic, 0) + 1
        paper = {k: v for k, v in cand.items() if k not in ("source", "source_id")}
        paper.update(id=paper_id(cand), first_seen=day)
        index.add(paper)
        new.append(paper)
    for paper in new:
        paper.update(analyse(paper))
    log.info("Literature: %d new papers, %d duplicates", len(new), duplicates)
    return new, duplicates, touched
