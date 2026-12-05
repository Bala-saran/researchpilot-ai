import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT), str(ROOT / "scripts"), str(ROOT / "tests")]

from fakes import FakeHttp, Response, work  # noqa: E402
from agents import literature_agent, novelty_agent, quality_agent, storage, verification_agent  # noqa: E402
from agents.common import Http, has_term  # noqa: E402
from agents.orchestrator import load_config, run_daily  # noqa: E402

SCORING = load_config()[2]


@pytest.fixture
def repo(tmp_path, monkeypatch):
    monkeypatch.setenv("RP_ROOT", str(tmp_path))
    return tmp_path


@pytest.fixture(autouse=True)
def no_real_ai(monkeypatch):
    for name in ("AI_ENABLED", "GEMINI_API_KEY", "GEMINI_MODEL"):
        monkeypatch.delenv(name, raising=False)


def run(day="2026-12-01", **kw):
    return run_daily(http=FakeHttp(**kw), day=day, only_topics=["crop-advisory"])


def test_full_pipeline_publishes_valid_linked_records(repo):
    result = run()
    state = storage.load()
    assert result["status"] == "success"  # only the optional source is rate limited
    assert result["ai"]["enabled"] is False and result["ai"]["pending"] == 8
    assert len(state["papers"]) == 8
    assert {p["verification"]["status"] for p in state["papers"]} == {"Verified metadata"}
    assert state["gaps"] and all(g["evidence_label"] and g["classification"] for g in state["gaps"])
    assert len(state["projects"]) == 1
    assert state["projects"][0]["quality"]["verdict"] != "rejected"
    import validate_data
    assert validate_data.main() == 0
    assert (repo / result["report"]).exists()


def test_second_run_adds_no_duplicates_and_keeps_reports(repo):
    first = run()
    original = (repo / first["report"]).read_text()
    second = run()
    state = storage.load()
    assert second["new_papers"] == 0 and second["duplicates_skipped"] >= 8
    assert len(state["papers"]) == 8 and len(state["projects"]) == 1
    assert second["report"] != first["report"]
    assert (repo / first["report"]).read_text() == original


def test_total_outage_preserves_history(repo):
    run()
    before = (repo / "data/papers/papers.json").read_text()
    result = run("2026-12-02", down=True)
    assert result["status"] == "failed"
    assert (repo / "data/papers/papers.json").read_text() == before
    meta = json.loads((repo / "data/metadata/last_updated.json").read_text())
    assert meta["last_status"] == "failed" and meta["last_success"]


def test_corrupt_history_stops_the_run(repo):
    run()
    shard = next((repo / "data/papers/archive").glob("*.json"))
    shard.write_text("{broken")
    with pytest.raises(json.JSONDecodeError):
        run("2026-12-02")
    assert shard.read_text() == "{broken"


def test_duplicate_detection_by_doi_title_and_arxiv_id():
    base = {"title": "A Study of Things", "authors": ["A Person"], "doi": "10.1/x", "url": "", "source": "OpenAlex"}
    index = literature_agent.DuplicateIndex([base])
    assert index.find({**base, "doi": "", "title": "a study of things!"})
    assert index.find({**base, "title": "Other"})
    assert not index.find({**base, "doi": "10.1/y", "title": "Unrelated work", "authors": ["B Other"]})
    pre = {**base, "doi": "", "title": "X", "source": "arXiv", "source_id": "2601.00001"}
    assert literature_agent.DuplicateIndex([pre]).find({**base, "doi": "10.48550/arxiv.2601.00001", "title": "Y"})


def test_invalid_sources_are_flagged():
    paper = {"title": "t", "authors": ["a"], "publication_date": "2026-01-01", "abstract": "x", "url": "https://x.invalid"}
    assert verification_agent.decide(paper, False, False, None)[0] == "Source unavailable"
    assert verification_agent.decide(paper, None, None, None)[0] == "Requires manual verification"
    assert verification_agent.decide(paper, True, True, False)[0] == "Requires manual verification"
    assert verification_agent.decide(paper, True, None, None)[0] == "Partially verified"

    class Gone:
        def get(self, url, **kw):
            return Response(404)
    paper["doi"] = "10.1/nothing"
    verification_agent.verify(Gone(), [paper])
    assert paper["verification"]["status"] == "Source unavailable"


def test_novelty_labels():
    c = novelty_agent.classify
    assert c(2, 0, 0, True, SCORING) == novelty_agent.UNCLEAR
    assert c(8, 999, 0, True, SCORING) == novelty_agent.CROWDED
    assert c(8, None, 0, True, SCORING) == novelty_agent.HYPOTHESIS
    assert c(8, 3, 0, False, SCORING) == novelty_agent.HYPOTHESIS
    assert c(8, 3, 0, True, SCORING) == novelty_agent.DIFFERENT


def test_quality_rejects_duplicates_overclaims_and_incomplete(repo):
    run()
    state = storage.load()
    project = state["projects"][0]
    papers = {p["id"]: p for p in state["papers"]}
    gaps = {g["id"]: g for g in state["gaps"]}
    check = lambda p, history=(): quality_agent.review(p, papers, gaps, list(history), SCORING)
    assert "Duplicate" in " ".join(check({**project, "id": "PRJ-other"}, [project])["issues"])
    assert check({**project, "title": "A completely novel system"})["verdict"] == "rejected"
    assert check({**project, "team": project["team"][:3]})["verdict"] == "rejected"
    assert check({**project, "references": ["PAP-000000000000"]})["verdict"] == "rejected"


def test_every_configured_blueprint_is_complete():
    config, aspects, _ = load_config()
    assert len(config["topics"]) >= 10
    for t in config["topics"]:
        assert len(set(t["project"]["team"])) == 4, t["id"]
        assert all(t["project"][k] for k in t["project"] if k != "needs_special_hardware"), t["id"]


def test_whole_word_matching():
    assert has_term("Studies in India.", "india")
    assert not has_term("Indiana is a state", "india")
    assert has_term("farmers", "farm*")


def test_http_retries_then_succeeds():
    class Session:
        calls = 0

        def get(self, url, **kw):
            self.calls += 1
            return Response(503 if self.calls < 3 else 200)
    session = Session()
    assert Http(session=session, sleep=lambda s: None).get("https://example.org").status_code == 200
    assert session.calls == 3


def test_weekly_pdf_and_no_overwrite(repo):
    run()
    import generate_report
    first = generate_report.generate("2026-12-02")
    second = generate_report.generate("2026-12-02")
    assert first != second
    assert first.with_suffix(".pdf").read_bytes().startswith(b"%PDF")
    assert "Synthetic test record" in first.read_text()
