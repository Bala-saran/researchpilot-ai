"""Project Finder tests. Synthetic data and mock AI only."""
import json
import shutil
import subprocess
import sys
from pathlib import Path

import jsonschema
import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT), str(ROOT / "scripts"), str(ROOT / "tests")]

from test_ai import MockProvider, pipeline, repo  # noqa: E402,F401
from test_public import FORBIDDEN  # noqa: E402
from agents import finder, storage  # noqa: E402
import build_site  # noqa: E402

LABELS = {finder.OPPORTUNITY, finder.EXISTING, finder.LIMITED, finder.INVESTIGATE}


def node(script, data=None):
    code = "const F=require('./frontend/js/finder-core.js');const d=JSON.parse(require('fs').readFileSync(0));" + script
    out = subprocess.run(["node", "-e", code], cwd=ROOT, input=json.dumps(data), capture_output=True, text=True, encoding="utf-8", check=True)
    return json.loads(out.stdout)


def test_ideas_valid_and_without_evidence_say_so(repo):  # noqa: F811
    ideas = finder.build_ideas()
    storage.validate_records("idea", ideas)
    assert len(ideas) == 30 and len({i["title"] for i in ideas}) == 30
    assert all(i["novelty"]["label"] == finder.LIMITED and i["references"] == [] for i in ideas)
    assert all(i["novelty"]["validation"] == "Human validation required" for i in ideas)
    with pytest.raises(ValueError):
        storage.validate_records("idea", [{**ideas[0], "novelty": {**ideas[0]["novelty"], "label": "Unique"}}])


def test_labels_never_rest_on_missing_keywords():
    related = [{}] * 5
    absent = [{"classification": "Hypothesis requiring further validation", "limitations_relate_to_gap": False,
               "documented_limitations": []}]
    assert finder._label(related, [], absent)[0] == finder.INVESTIGATE
    assert finder._label(related[:2], [], absent)[0] == finder.LIMITED
    assert finder._label(related, [{"paper_id": "a"}, {"paper_id": "b"}], [])[0] == finder.OPPORTUNITY
    assert finder._label([{}] * 9, [], [])[0] == finder.EXISTING


@pytest.mark.parametrize("errors", [[], [429] * 3])  # normal AI, and quota exhausted
def test_static_build_with_and_without_ai(repo, tmp_path_factory, errors):  # noqa: F811
    pipeline(MockProvider(errors=errors))
    out = tmp_path_factory.mktemp("s") / "site"
    build_site.build(out)
    text = (out / "data/ideas/ideas.json").read_text()
    assert not FORBIDDEN.search(text)
    crop = next(i for i in json.loads(text) if i["id"] == "IDEA-crop-advisory")
    assert crop["novelty"]["label"] in LABELS and crop["evidence"]["papers"] == 8 and crop["references"]
    papers = {p["id"] for p in json.loads((out / "data/papers/papers.json").read_text())}
    assert {r["id"] for r in crop["references"]} <= papers
    sources = {q["source"] for q in crop["limitations"]}
    assert sources == ({"Rule-extracted quote"} if errors else {"AI-extracted quote"})


def test_unknown_reference_stops_the_build(repo, tmp_path_factory, monkeypatch):  # noqa: F811
    ideas = finder.build_ideas()
    ideas[0]["references"] = [{"id": "PAP-000000000000", "title": "x", "url": "https://example.org", "status": "x"}]
    monkeypatch.setattr(build_site, "build_ideas", lambda root: ideas)
    with pytest.raises(ValueError, match="unknown papers"):
        build_site.build(tmp_path_factory.mktemp("s") / "site")


@pytest.mark.skipif(not shutil.which("node"), reason="Node.js not installed")
def test_search_filters_recommendations_and_plan(repo):  # noqa: F811
    ideas = finder.build_ideas()
    result = node("""
      const ids=a=>a.map(i=>i.id);
      const rec=F.recommend(d,{domain:'Software Engineering',difficulty:'Intermediate',duration:'1–3 months',budget:'Free / Open Source',team:'Individual',skills:['Java']});
      const none=F.recommend(d,{domain:'Agriculture Technology',difficulty:'Beginner'});
      const plan=F.planSections(d[0]);
      console.log(JSON.stringify({search:ids(F.searchIdeas(d,'phishing')),
        combo:ids(F.filterIdeas(d,{domain:'Data Science',difficulty:'Beginner',skill:'SQL'})),
        rec:rec.results.map(r=>[r.idea.id,r.reasons.length]),none:[none.results.length,none.relax],
        sections:plan.map(s=>s[0]),md:F.toMarkdown(d[0],plan),
        empty:F.OPTIONS.domain.filter(x=>!d.some(i=>i.domains.includes(x)))}))""", ideas)
    assert result["search"] == ["IDEA-phishing"]
    assert sorted(result["combo"]) == ["IDEA-energy-monitor", "IDEA-expense-sense", "IDEA-msme-inventory", "IDEA-open-data-quality"]
    assert {r[0] for r in result["rec"]} == {"IDEA-flaky-tests", "IDEA-focus-privacy"} and result["rec"][0][1] >= 5
    assert result["none"] == [0, ["domain", "difficulty"]]
    assert "Research references" in result["sections"] and "Draft" in result["md"]
    assert "No related papers collected yet" in result["md"]  # never invents references
    assert result["empty"] == []


def test_pages_and_navigation_are_wired():
    html = (ROOT / "index.html").read_text()
    app = (ROOT / "frontend/js/app.js").read_text()
    assert 'href="#/finder"' in html and 'id="menu"' in html and "Bala's Craft" in html
    for route in ("finder", "idea", "plan"):
        assert f'case "{route}"' in app
    jsonschema.Draft202012Validator.check_schema(json.loads((ROOT / "schemas/idea.schema.json").read_text()))


@pytest.mark.skipif(not shutil.which("node"), reason="Node.js not installed")
def test_sorting_related_technology_and_preferences(repo):  # noqa: F811
    ideas = finder.build_ideas()
    result = node("""
      const level=i=>F.OPTIONS.difficulty.indexOf(i.difficulty);
      const sorted=F.sortIdeas(d,'easiest').map(level);
      const react=F.filterIdeas(d,{technology:'React',domain:'Web Development'});
      const rel=F.related(d,d.find(i=>i.id==='IDEA-phishing'));
      const rec=F.recommend(d,{interests:'lecture',technologies:['Python'],complexity:'Medium'});
      const none=F.recommend(d,{interests:'zzzz'});
      console.log(JSON.stringify({ordered:sorted.every((v,n)=>!n||sorted[n-1]<=v),
        react:react.every(i=>i.technologies.includes('React')&&i.domains.includes('Web Development'))&&react.length>0,
        related:rel.map(i=>i.id),rec:rec.results.map(r=>r.idea.id),none:[none.results.length,none.relax]}))""", ideas)
    assert result["ordered"] and result["react"]
    assert result["related"] and "IDEA-phishing" not in result["related"]
    assert result["rec"] == ["IDEA-lecture-captions"]
    assert result["none"] == [0, ["interest words"]]


def test_technology_names_and_complexity():
    assert finder.technologies(["Kotlin or Flutter", "JavaScript"]) == ["Kotlin / Android", "Flutter"]
    assert "Java" in finder.technologies(["Spring Boot"])
    assert finder.complexity("Beginner", [1, 3], ["a"], False) == "Low"
    assert finder.complexity("Advanced", [4, 6], list("abcde"), True) == "High"
