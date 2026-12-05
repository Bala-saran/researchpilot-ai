#!/usr/bin/env python3
"""Weekly summary (Markdown + PDF) for the seven days ending on --date (default: today, IST)."""
import argparse, sys
from collections import Counter
from datetime import date, timedelta
from pathlib import Path
from xml.sax.saxutils import escape
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer
from agents import storage
from agents.common import read_json, repo_root, today_ist, unique_path, write_text
from agents.reporting import md
from agents.verification_agent import VERIFIED, UNAVAILABLE, PARTIAL

def build_sections(state, end, start=None):
    start = start or (date.fromisoformat(end) - timedelta(days=6)).isoformat()
    week = lambda rows, key="first_seen": [r for r in rows if start <= r[key] <= end]
    papers, gaps = week(state["papers"]), week(state["gaps"], "last_assessed")
    projects, runs = week(state["projects"]), week(state["runs"], "date")
    topics = {t["id"]: t["name"] for t in state["topics"]}
    # Relevance = verification first, then how many problem areas matched, then recency.
    ranked = sorted(papers, key=lambda p: (p["verification"]["status"] == VERIFIED,
                    p["verification"]["status"] == PARTIAL, len(p["topic_ids"]), p["publication_date"]), reverse=True)
    strong = sorted(gaps, key=lambda g: (g["classification"] != "Potentially differentiated",
                    g["evidence_label"] == "Hypothesis", g["evidence"].get("papers_mentioning", 0)))
    best = sorted(projects, key=lambda p: (p["quality"]["verdict"] != "approved",
                  ["High", "Medium", "Low"].index(p["feasibility"])))
    warnings = [f"{p['title']} ({p['id']}): {p['verification']['status']}" for p in papers
                if p["verification"]["status"] != VERIFIED]
    warnings += [f"Run on {r['date']} was {r['status']}: {'; '.join(r['errors']) or 'a source failed'}"
                 for r in runs if r["status"] != "success"]
    investigate = [f"{topics.get(g['topic_id'], g['topic_id'])}: validate '{g['title']}'" for g in strong
                   if g["classification"] != "Existing research is crowded"][:5]
    return start, [
        ("Research collected", [f"{len(papers)} papers, {len(gaps)} gap assessments, {len(projects)} project proposals, {len(runs)} runs"]),
        ("Most relevant papers (verification, topic overlap, recency)",
         [f"{p['title']} — {p['publication_date']} — {p['verification']['status']} — {p['url']}" for p in ranked[:10]]),
        ("Important research gaps", [f"{g['title']} — {g['classification']} — {g['evidence_label']}" for g in strong[:8]]),
        ("Best project proposals", [f"{p['title']} — feasibility {p['feasibility']} — {p['quality']['verdict'].replace('_', ' ')}" for p in best[:5]]),
        ("Domain-wise summary", [f"{d}: {n} papers" for d, n in Counter(p["domain"] for p in papers).most_common()]),
        (f"Verification warnings ({len(warnings)})", warnings[:40]),
        ("Recommended topics for further investigation", investigate),
        ("AI usage (estimates, not invoices)", usage_lines(start, end))]

def usage_lines(start, end):
    rows = [u for u in read_json(repo_root() / "data/usage/usage.json", []) if start <= u["date"] <= end]
    if not rows:
        return ["No AI requests recorded."]
    total = lambda k: sum(u.get(k, 0) for u in rows)
    return [f"{total('requests')} requests, {total('failed')} failed, {total('cached')} answered from cache",
            f"{total('input_tokens')} input and {total('output_tokens')} output tokens",
            f"Estimated list price if billed: USD {total('estimated_list_price_usd'):.4f}"]

def generate_monthly(month=None):
    """Summary for a month (default: the previous one). Existing reports are kept."""
    month = month or (date.fromisoformat(today_ist()).replace(day=1) - timedelta(days=1)).isoformat()[:7]
    first = date.fromisoformat(month + "-01")
    last = (first.replace(day=28) + timedelta(days=4)).replace(day=1) - timedelta(days=1)
    state = storage.load()
    folder = repo_root() / "reports/monthly"
    target = folder / f"{month}-monthly.md"
    if target.exists() or not any(p["first_seen"].startswith(month) for p in state["papers"]):
        return None
    _, sections = build_sections(state, last.isoformat(), first.isoformat())
    write_report(target, f"ResearchPilot monthly summary: {month}", sections)
    return target

def write_report(target, title, sections):
    body = [f"# {title}", ""]
    for heading, items in sections:
        body += [f"## {heading}", ""] + [f"- {md(i)}" for i in items or ["Nothing in this period."]] + [""]
    write_text(target, "\n".join(body))
    write_pdf(target.with_suffix(".pdf"), title, sections)
    storage.write_manifest({})

def font_name():
    for path in ("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",):
        if Path(path).exists():
            pdfmetrics.registerFont(TTFont("DejaVu", path))
            return "DejaVu"
    return "Helvetica"

def write_pdf(path, title, sections):
    styles, font = getSampleStyleSheet(), font_name()
    for style in styles.byName.values():
        style.fontName = font
    story = [Paragraph(escape(title), styles["Title"]),
             Paragraph("Rule-based screening of titles and abstracts. Gaps are leads to validate, not proven findings.", styles["Italic"])]
    for heading, items in sections:
        story += [Spacer(1, 10), Paragraph(escape(heading), styles["Heading2"])]
        story += [Paragraph(escape(i), styles["BodyText"], bulletText="•") for i in items or ["Nothing in this period."]]
    SimpleDocTemplate(str(path), pagesize=A4, title=title).build(story)

def generate(end=None):
    end = end or today_ist()
    start, sections = build_sections(storage.load(), end)
    title = f"ResearchPilot weekly report: {start} to {end}"
    folder = repo_root() / "reports/weekly"
    target = unique_path(folder, f"{end}-weekly", ".md")
    write_report(target, title, sections)
    return target

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--date")
    parser.add_argument("--monthly", action="store_true")
    args = parser.parse_args()
    print(generate_monthly() if args.monthly else generate(args.date))
