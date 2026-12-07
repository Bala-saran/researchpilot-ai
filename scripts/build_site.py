#!/usr/bin/env python3
"""Production build for GitHub Pages: publish only an allow-list of public fields.

Usage telemetry, the AI cache, queues, model names, run errors and schemas are never copied.
"""
from urllib.parse import urlsplit
import argparse, json, re, shutil, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from agents import storage
from agents.finder import build_ideas
from agents import freshness
from agents.common import CODE_ROOT, now_utc, read_json, repo_root, today_ist, write_json, write_text
from agents.relevance import relevance
from generate_report import write_pdf

PAPER = ("id title authors publication_date abstract doi url venue domain topic_ids sources analysis_basis "
         "objective methodology limitations first_seen").split()
ANALYSIS = "id paper_id analysis_basis quality_status fields analysed_at".split()
GAP = ("id topic_id domain title classification evidence_label confidence validation_status existing_research "
       "documented_limitations limitations_relate_to_gap not_addressed why_it_matters further_research references "
       "first_seen last_assessed").split()
EVIDENCE = "papers_screened papers_mentioning search_phrase openalex_matches repositories datasets checked_at".split()
PROJECT = ("id topic_id gap_id domain title problem target_users existing_approaches research_gap novelty_assessment "
           "proposed_solution key_innovation objectives methodology architecture technology_stack dataset_requirements "
           "dataset_search_results data_collection hardware team roadmap evaluation_metrics expected_outcome risks "
           "estimated_cost feasibility references first_seen").split()
PRIVATE_SECTIONS = ("Source health", "AI analysis", "AI usage", "Rejected by quality checks", "Verification warnings")


def pick(row, keys):
    return {k: row[k] for k in keys if k in row}


def wording(value):
    """Rewrite provider-style phrases in our own generated sentences."""
    if isinstance(value, list):
        return [wording(v) for v in value]
    if not isinstance(value, str):
        return value
    return (value.replace("proposed by an AI model", "from AI-assisted drafting")
                 .replace("named by the model", "suggested by AI-assisted drafting")
                 .replace("AI interpretation", "AI-assisted interpretation"))


def public_report(text):
    out, skipping = [], False
    for line in text.splitlines():
        if line.startswith("## "):
            skipping = line[3:].startswith(PRIVATE_SECTIONS)
        if skipping or line.startswith(("Run status:", "Collection and checks are rule-based", "Duplicates skipped")):
            continue
        out.append(re.sub(r", \d+ runs$", "", line))
    return re.sub(r"\n{3,}", "\n\n", "\n".join(out)).strip() + "\n"


def sections_of(text):
    title, sections = "", []
    for line in text.splitlines():
        plain = re.sub(r"\\([\\`*_\[\]<>|#])", r"\1", line)
        if line.startswith("# "):
            title = plain[2:]
        elif line.startswith("## "):
            sections.append((plain[3:], []))
        elif line.startswith("- ") and sections:
            sections[-1][1].append(plain[2:])
    return title, sections


def generator_settings():
    """Public settings for the on-demand generator: only the backend URL, never a secret. Empty endpoint = feature shows as unavailable."""
    endpoint = read_json(CODE_ROOT / "config/generator.json", {}).get("endpoint", "").strip()
    if endpoint:
        parts = urlsplit(endpoint)
        if parts.scheme != "https" or not parts.hostname or parts.username or parts.password or parts.query or parts.fragment \
                or not parts.path.endswith("/generate"):
            raise ValueError("config/generator.json endpoint must be an https URL ending in /generate")
    return {"enabled": bool(endpoint), "endpoint": endpoint}


def build(final: Path):
    """Build beside the target and swap on success, so a failed build never damages the last good site."""
    final = Path(final).resolve()
    work = final.with_name(final.name + ".building")
    try:
        _build(work)
        shutil.rmtree(final, ignore_errors=True)
        work.rename(final)
    finally:
        shutil.rmtree(work, ignore_errors=True)


def _build(out: Path):
    root, out = repo_root(), Path(out).resolve()
    if out == root.resolve() or out in root.resolve().parents:
        raise ValueError("output directory must not contain the repository")
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir(parents=True)
    generator = generator_settings()
    html = (CODE_ROOT / "index.html").read_text(encoding="utf-8")
    if generator["enabled"]:  # the browser may call only this one extra origin
        origin = "{0.scheme}://{0.netloc}".format(urlsplit(generator["endpoint"]))
        html = html.replace("default-src 'self';", f"default-src 'self'; connect-src 'self' {origin};", 1)
    (out / "index.html").write_text(html, encoding="utf-8")
    shutil.copytree(CODE_ROOT / "frontend", out / "frontend")
    (out / ".nojekyll").write_text("")
    config = read_json(CODE_ROOT / "config/topics.json", {})
    topics = {t["id"]: t for t in config.get("topics", [])}
    analyses = [a for f in sorted((root / "data/analyses").glob("20*.json")) for a in read_json(f, [])]
    judged = {a["paper_id"]: a.get("relevance") for a in analyses}

    def paper(p):
        v = p.get("verification", {})
        return {**pick(p, PAPER), "relevance": judged.get(p["id"]) or relevance(p, topics),
                "verification": pick(v, ["status", "confidence", "flags", "checked_at"])}

    shards = []
    for source in sorted((root / "data/papers/archive").glob("*.json")):
        write_json(out / "data/papers/archive" / source.name, [paper(p) for p in read_json(source, [])])
        shards.insert(0, f"data/papers/archive/{source.name}")
    papers = [paper(p) for p in read_json(root / "data/papers/papers.json", [])]
    write_json(out / "data/papers/papers.json", papers)
    analysis_files = []
    for source in sorted((root / "data/analyses").glob("20*.json")):
        write_json(out / "data/analyses" / source.name, [pick(a, ANALYSIS) for a in read_json(source, [])])
        analysis_files.append(f"data/analyses/{source.name}")
    write_json(out / "data/analyses/insights.json", [
        pick(i, ["id", "name", "papers_compared", "recurring_limitations", "possible_conflicts", "dataset_coverage"])
        for i in read_json(root / "data/analyses/insights.json", [])])

    gaps = [{**{k: wording(v) for k, v in pick(g, GAP).items()}, "assisted": g.get("origin") == "ai",
             "evidence": pick(g.get("evidence", {}), EVIDENCE)} for g in read_json(root / "data/research_gaps/gaps.json", [])]
    write_json(out / "data/research_gaps/gaps.json", gaps)
    projects = [{**{k: wording(v) for k, v in pick(p, PROJECT).items()}, "assisted": p.get("origin") == "ai",
                 "validation": "Requires human validation"} for p in read_json(root / "data/projects/projects.json", [])]
    write_json(out / "data/projects/projects.json", projects)
    write_json(out / "data/topics/topics.json", read_json(root / "data/topics/topics.json", []))
    for name in ("domains.json", "validation_notes.json"):
        write_json(out / "data" / name, read_json(root / "data" / name, [] if name == "domains.json" else {}))

    ideas = build_ideas(root)
    titles = [re.sub(r"\W+", "", i["title"].lower()) for i in ideas]
    if len(set(titles)) != len(titles):
        raise ValueError("duplicate project titles in the catalogue")
    storage.validate_records("idea", ideas)  # an invalid idea stops the deployment
    known = {p["id"] for f in (out / "data/papers/archive").glob("*.json") for p in read_json(f, [])}
    missing = [r["id"] for i in ideas for r in i["references"] if r["id"] not in known]
    if missing:
        raise ValueError(f"idea references unknown papers: {missing[:3]}")
    write_json(out / "data/ideas/ideas.json", ideas)
    write_json(out / "data/generator/config.json", generator)
    from agents.discovery import public
    write_json(out / "data/discovery/public.json", public.build(today_ist()))
    from agents.discovery import store as dstore
    write_json(out / "data/metadata/freshness.json", freshness.compute(
        read_json(root / "data/metadata/runs.json", []), read_json(root / "data/papers/papers.json", []),
        dstore.read(dstore.path("runs"), []), now_utc()))

    days = {}
    for r in read_json(root / "data/metadata/runs.json", []):
        row = days.setdefault(r["date"], {"date": r["date"], "new_papers": 0, "new_gaps": 0, "new_projects": 0})
        for key in ("new_papers", "new_gaps", "new_projects"):
            row[key] += r.get(key, 0)
    write_json(out / "data/metadata/runs.json", list(days.values()))

    listing = {}
    for key, folder in (("daily_reports", "reports/daily"), ("weekly_reports", "reports/weekly"),
                        ("monthly_reports", "reports/monthly"), ("literature_reviews", "literature-reviews")):
        listing[key] = []
        for source in sorted((root / folder).glob("*.md"), reverse=True):
            text = source.read_text(encoding="utf-8")
            text = public_report(text) if folder.startswith("reports") else text
            write_text(out / folder / source.name, text)
            listing[key].append(f"{folder}/{source.name}")
    for kind in ("weekly", "monthly"):
        listing[f"{kind}_pdfs"] = []
        for path in listing[f"{kind}_reports"]:  # rebuilt from the public text, never copied
            pdf = Path(path).with_suffix(".pdf").as_posix()
            title, sections = sections_of((out / path).read_text(encoding="utf-8"))
            write_pdf(out / pdf, title, sections)
            listing[f"{kind}_pdfs"].append(pdf)
    if (root / "references/references.bib").exists():
        write_text(out / "references/references.bib", (root / "references/references.bib").read_text(encoding="utf-8"))
    meta = read_json(root / "data/metadata/last_updated.json", {})
    write_json(out / "data/metadata/last_updated.json", {
        **pick(meta, ["last_success", "totals"]), **listing, "paper_shards": shards, "analysis_shards": analysis_files})


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", nargs="?", default="_site")
    build(parser.parse_args().out)
    print("Public site built")
