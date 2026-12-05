"""GitHub-files data store: monthly paper shards are the history; other files are derived or merged."""
from __future__ import annotations

import json
from pathlib import Path

import jsonschema

from .common import CODE_ROOT, read_json, repo_root, write_json, write_text

FILES = {"projects": "data/projects/projects.json", "gaps": "data/research_gaps/gaps.json",
         "topics": "data/topics/topics.json", "runs": "data/metadata/runs.json"}
SCHEMAS = {"papers": "paper", "projects": "project", "gaps": "gap", "topics": "topic", "runs": "run"}


def load():
    root = repo_root()
    state = {key: read_json(root / path, []) for key, path in FILES.items()}
    state["papers"] = [p for f in sorted((root / "data/papers/archive").glob("*.json")) for p in read_json(f, [])]
    return state


def validate(kind, records):
    validate_records(SCHEMAS[kind], records, kind)


def validate_records(name, records, kind=None):
    kind = kind or name
    schema = json.loads((CODE_ROOT / "schemas" / f"{name}.schema.json").read_text(encoding="utf-8"))
    validator = jsonschema.Draft202012Validator(schema)
    seen = set()
    for rec in records:
        error = next(validator.iter_errors(rec), None)
        if error:
            raise ValueError(f"{kind} {rec.get('id')}: {error.message[:200]}")
        key = rec.get("id")
        if key in seen:
            raise ValueError(f"{kind}: duplicate id {key}")
        seen.add(key)


def upsert(old, new, keep=("first_seen",)):
    merged = {r["id"]: r for r in old}
    for rec in new:
        previous = merged.get(rec["id"], {})
        merged[rec["id"]] = {**rec, **{k: previous[k] for k in keep if k in previous}}
    return list(merged.values())


def newest(records):
    return sorted(records, key=lambda r: (r.get("first_seen", ""), r.get("publication_date", "")), reverse=True)


def save(state, recent_window):
    """Validate everything first, then write. A validation failure leaves the repository untouched."""
    for kind in SCHEMAS:
        validate(kind, state[kind])
    root = repo_root()
    shards = {}
    for paper in state["papers"]:
        shards.setdefault(paper["first_seen"][:7], []).append(paper)
    for month, records in shards.items():
        write_json(root / f"data/papers/archive/{month}.json", newest(records))
    write_json(root / "data/papers/papers.json", newest(state["papers"])[:recent_window])
    for key, path in FILES.items():
        write_json(root / path, state[key] if key == "runs" else newest(state[key]))
    write_references(state["papers"])


def _bib(value):
    return value.replace("\\", " ").replace("{", "(").replace("}", ")")


def write_references(papers):
    root = repo_root()
    entries = []
    for p in sorted(papers, key=lambda p: p["id"]):
        entries.append("@misc{%s,\n  title = {%s},\n  author = {%s},\n  year = {%s},\n  url = {%s}%s\n}" % (
            p["id"], _bib(p["title"]), _bib(" and ".join(p["authors"])), p["publication_date"][:4],
            p["url"], f",\n  doi = {{{p['doi']}}}" if p["doi"] else ""))
    write_text(root / "references/references.bib", "\n\n".join(entries) + "\n")


def write_manifest(extra):
    """Index the website uses to discover files, with totals computed from the stored data."""
    root = repo_root()
    state = load()
    listing = lambda pattern: sorted((str(f.relative_to(root)).replace("\\", "/") for f in root.glob(pattern)), reverse=True)
    path = root / "data/metadata/last_updated.json"
    previous = read_json(path, {})
    write_json(path, {**previous, **extra, "totals": {k: len(state[k]) for k in ("papers", "projects", "gaps", "topics")},
        "paper_shards": listing("data/papers/archive/*.json"),
        "daily_reports": listing("reports/daily/*.md"),
        "weekly_reports": listing("reports/weekly/*.md"), "weekly_pdfs": listing("reports/weekly/*.pdf"),
        "literature_reviews": listing("literature-reviews/*.md"),
        "analysis_shards": listing("data/analyses/20*.json"), "monthly_reports": listing("reports/monthly/*.md"),
        "monthly_pdfs": listing("reports/monthly/*.pdf")})
