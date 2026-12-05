"""Public build tests with synthetic data and a mock AI provider (no live requests)."""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT), str(ROOT / "scripts"), str(ROOT / "tests")]

from test_ai import KEY, MockProvider, pipeline, repo  # noqa: E402,F401
from agents.relevance import score  # noqa: E402
import build_site  # noqa: E402
import generate_report  # noqa: E402

FORBIDDEN = re.compile(r"gemini|AI_ENABLED|AI_MAX|API_KEY|input_tokens|output_tokens|prompt_version|\bquota\b|"
                       r"rate.?limit|workflow|AI usage|Source health|Agent \d|\bAIza", re.I)


def texts(folder):
    return {p: p.read_text(errors="ignore") for p in folder.rglob("*") if p.is_file() and p.suffix != ".pdf"}


def test_public_site_hides_operations_and_keeps_research(repo, tmp_path_factory):  # noqa: F811
    pipeline(MockProvider(errors=[500]))
    generate_report.generate("2026-12-01")
    generate_report.generate_monthly("2026-12")
    out = tmp_path_factory.mktemp("site") / "site"
    build_site.build(out)
    leaks = {str(p.relative_to(out)): m.group(0) for p, t in texts(out).items() if (m := FORBIDDEN.search(t))}
    assert not leaks
    for private in ("data/usage", "data/source-health", "data/analyses/cache.json", "schemas", "config", "agents"):
        assert not (out / private).exists(), private
    assert len(json.loads((out / "data/papers/papers.json").read_text())) == 8
    projects = json.loads((out / "data/projects/projects.json").read_text())
    assert projects and all(p["validation"] == "Requires human validation" and "quality" not in p for p in projects)
    meta = json.loads((out / "data/metadata/last_updated.json").read_text())
    assert all((out / p).exists() for k, v in meta.items() if k.endswith(("reports", "pdfs", "shards", "reviews")) for p in v)
    assert "Most relevant papers" in (out / meta["weekly_reports"][0]).read_text()


def test_credit_link_and_no_secrets_in_frontend():
    html = (ROOT / "index.html").read_text()
    link = re.search(r"<a class=\"credit\"[^>]*>(.*?)</a>", html)
    assert link.group(1) == "Bala's Craft"
    for part in ('href="https://vj-solutions-web.vercel.app/"', 'target="_blank"', "noopener", "aria-label="):
        assert part in link.group(0)
    for text in [html, *texts(ROOT / "frontend").values()]:
        assert KEY[:4] not in text and not re.search(r"gemini|API_KEY|AI_ENABLED", text, re.I)


def test_every_navigation_link_has_a_route():
    html = (ROOT / "index.html").read_text()
    app = (ROOT / "frontend/js/app.js").read_text()
    for route in re.findall(r'href="#/(\w+)"', html):
        assert route == "overview" or f'case "{route}"' in app, route


def test_passing_mentions_are_low_relevance():
    topic = {"must": [["smartphone", "digital"], ["student", "study"]]}
    assert score({"title": "Smartphone distraction among students", "abstract": ""}, topic) == "high"
    assert score({"title": "Sitting posture monitor", "abstract": "A study using a digital sensor."}, topic) == "low"
