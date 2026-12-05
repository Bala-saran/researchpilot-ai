"""Markdown output: daily report and per-topic literature reviews."""
from __future__ import annotations

import re

from .common import repo_root, unique_path, write_text


def md(text):
    """Neutralise Markdown/HTML control characters in third-party text."""
    return re.sub(r"([\\`*_\[\]<>|#])", r"\\\1", str(text))


def link(paper):
    url = paper["url"].replace("(", "%28").replace(")", "%29").replace(" ", "%20")
    return f"[{md(paper['title'])}]({url})"


def daily_report(day, run, new_papers, gaps, projects, rejected):
    out = [f"# Daily research report: {day}", "",
           f"Run status: **{run['status']}**. Collection and checks are rule-based; AI use is stated below.", "",
           "## Source health", ""]
    out += [f"- {name}: {h['ok']} successful, {h['failed']} failed {md(h['last_error'])}".rstrip()
            for name, h in run["sources"].items()]
    ai = run.get("ai") or {}
    out += ["", f"## AI analysis", "", f"Status: {md(ai.get('status', 'not run'))}. Analysed: {ai.get('analysed', 0)}. "
            f"Pending: {ai.get('pending', 'unknown')}. AI gaps: {ai.get('gaps', 0)}. AI proposals: {ai.get('projects', 0)}."]
    out += ["", f"Duplicates skipped: {run['duplicates_skipped']}", "", f"## New papers ({len(new_papers)})", ""]
    out += [f"- {link(p)} — {p['publication_date']} — {p['verification']['status']} — `{p['id']}`"
            for p in new_papers] or ["No new qualifying papers today."]
    out += ["", f"## Gap assessments ({len(gaps)})", ""]
    out += [f"- **{md(g['title'])}** — {g['classification']} — {g['evidence_label']}. {md(g['not_addressed'])}"
            for g in gaps] or ["Not enough evidence to assess a gap today."]
    out += ["", f"## New project proposals ({len(projects)})", ""]
    out += [f"- **{md(p['title'])}** — feasibility {p['feasibility']} — {p['quality']['verdict'].replace('_', ' ')}"
            for p in projects] or ["No proposal met the quality bar today."]
    if rejected:
        out += ["", "## Rejected by quality checks", ""]
        out += [f"- {md(p['title'])}: {md('; '.join(p['quality']['issues']))}" for p in rejected]
    path = unique_path(repo_root() / "reports/daily", day, ".md")
    write_text(path, "\n".join(out) + "\n")
    return str(path.relative_to(repo_root())).replace("\\", "/")


def literature_review(day, topic, papers, gaps):
    out = [f"# Literature screening: {topic['name']} ({day})", "",
           "Abstract-based analysis only. No full text was read. Quotes are copied from abstracts.", "",
           f"Problem: {topic['problem']}", "", "## Records screened", ""]
    for p in papers:
        out += [f"### {link(p)}", f"{md(', '.join(p['authors'][:6]))} — {p['publication_date']} — "
                f"{p['verification']['status']}", ""]
        if p.get("objective"):
            out += [f"Stated objective: “{md(p['objective'])}”", ""]
        if p.get("methodology"):
            out += [f"Method keywords found: {', '.join(p['methodology'])}", ""]
        out += [f"Stated limitation or future work: “{md(s)}”" for s in p.get("limitations", [])] + [""]
    if gaps:
        out += ["## Gap assessments", ""] + [f"- {md(g['title'])}: {g['classification']} ({g['evidence_label']})" for g in gaps]
    write_text(unique_path(repo_root() / "literature-reviews", f"{day}-{topic['id']}", ".md"), "\n".join(out) + "\n")
