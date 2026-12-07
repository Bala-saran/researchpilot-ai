"""MOCK tests only: no network and no Gemini requests. Fixtures are synthetic."""
import json
import shutil
import subprocess
import sys
import types
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT), str(ROOT / "scripts"), str(ROOT / "tests")]

from fakes import FakeHttp  # noqa: E402
from agents import storage  # noqa: E402
from agents.ai import analysis, config, fulltext, gemini  # noqa: E402
from agents.ai.service import AIInvalid, AIPaused, AIService  # noqa: E402
from agents.orchestrator import run_daily  # noqa: E402

KEY = "AIza" + "x" * 35
ENV = {"AI_ENABLED": "true", "GEMINI_API_KEY": KEY, "AI_MAX_REQUESTS_PER_RUN": "30", "AI_MAX_REQUESTS_PER_DAY": "100"}
QUOTE = "A limitation is that offline use was not studied"


class Err(Exception):
    def __init__(self, code):
        super().__init__(f"secret {KEY}")
        self.code = code


class MockProvider:
    def __init__(self, errors=(), bad=False):
        self.errors, self.bad, self.calls = list(errors), bad, 0

    def generate(self, system, prompt, schema, max_output_tokens):
        self.calls += 1
        if self.errors:
            raise Err(self.errors.pop(0))
        if self.bad:
            return "not json", 5, 5
        props = schema["properties"]
        claim = {"text": "Offline use was not studied", "quote": QUOTE}
        if "objective" in props:
            data = {"objective": claim, "problem": None, "methodology": [], "results":
                    [{"text": "Accuracy was 99 percent", "quote": QUOTE}], "limitations": [claim],
                    "datasets": [{"text": "Invented set", "quote": "this is not in the paper"}], "relevance": "high",
                    "future_work": [], "technologies": []}
        elif "opportunities" in props:
            ids = [json.loads(line)["paper_id"] for line in prompt.splitlines() if line.startswith('{"paper_id"')]
            evidence = [{"paper_id": i, "quote": QUOTE} for i in ids[:3]]
            data = {"opportunities": [
                {"title": "Offline evaluation", "not_addressed": "Offline use", "why_it_matters": "Connectivity", "evidence": evidence},
                {"title": "Made up gap", "not_addressed": "x", "why_it_matters": "y",
                 "evidence": [{"paper_id": "PAP-000000000000", "quote": QUOTE}]}],
                "recurring_limitations": [{"summary": "Offline untested", "evidence": evidence}], "conflicts": []}
        elif "team" in props:
            data = {k: (["a", "b"] if v["type"] == "array" else f"Test {k} for offline leaf screening")
                    for k, v in props.items()}
            data.update(team=["data", "model", "app", "evaluation"], roadmap=[f"m{i}" for i in range(6)])
        else:
            data = {"unsupported_claims": [], "missing_evidence": ["field data"]}
        return json.dumps(data), 100, 40


@pytest.fixture
def repo(tmp_path, monkeypatch):
    monkeypatch.setenv("RP_ROOT", str(tmp_path))
    return tmp_path


def service(provider, **env):
    return AIService(config.load({**ENV, **env}), provider=provider, sleep=lambda s: None, day="2026-12-01")


def pipeline(provider, day="2026-12-01", **env):
    return run_daily(http=FakeHttp(), day=day, only_topics=["crop-advisory"], ai=service(provider, **env))


def test_settings_are_off_by_default_and_block_unlisted_models():
    assert not config.load({}).enabled
    assert not config.load({"AI_ENABLED": "true"}).enabled
    paid = config.load({**ENV, "GEMINI_MODEL": "gemini-4-argon"})
    assert not paid.enabled and "free-tier" in paid.disabled_reason
    assert config.load({**ENV, "GEMINI_MODEL": "", "AI_MAX_PAPERS_PER_RUN": ""}).enabled
    assert KEY not in repr(config.load(ENV))


def test_full_ai_pipeline_grounding_usage_and_cache(repo):
    provider = MockProvider()
    result = pipeline(provider)
    ai = result["ai"]
    assert ai["analysed"] == 8 and ai["gaps"] == 1 and ai["projects"] == 1 and ai["pending"] == 0
    item = analysis.load_analyses()[0]
    assert item["analysis_basis"] == "abstract-only" and item["quality_status"] == "needs_review"
    assert item["fields"]["datasets"] == [] and item["fields"]["results"] == []  # fabricated quote and number removed
    state = storage.load()
    gap = next(g for g in state["gaps"] if g.get("origin") == "ai")
    assert len(gap["references"]) == 3 and gap["validation_status"] == "Not manually validated"
    project = next(p for p in state["projects"] if p.get("origin") == "ai")
    assert project["quality"]["verdict"] == "needs_manual_review"
    usage = json.loads((repo / "data/usage/usage.json").read_text())[0]
    assert usage["requests"] == provider.calls and usage["input_tokens"] == 100 * provider.calls
    assert usage["estimated_list_price_usd"] > 0
    calls = provider.calls
    again = pipeline(provider, "2026-12-02")
    assert provider.calls == calls and again["ai"]["projects"] == 0
    import validate_data
    assert validate_data.main() == 0


def test_ai_off_or_failing_never_stops_collection(repo):
    result = pipeline(MockProvider(errors=[429] * 3))
    assert result["new_papers"] == 8 and result["ai"]["pending"] == 8
    assert "Rate limit" in result["ai"]["status"]
    assert len(json.loads((repo / "data/usage/queue.json").read_text())["pending_paper_ids"]) == 8


def test_retry_then_success_and_immediate_stop_on_billing_error(repo):
    provider = MockProvider(errors=[503])
    data, meta = service(provider).ask("quality", "x", "source one")
    assert provider.calls == 2 and not meta["cached"] and data["missing_evidence"]
    blocked = MockProvider(errors=[402, 402])
    with pytest.raises(AIPaused):
        service(blocked).ask("quality", "x", "source two")
    assert blocked.calls == 1


def test_request_limits_pause(repo):
    provider = MockProvider()
    ai = service(provider, AI_MAX_REQUESTS_PER_RUN="1")
    ai.ask("quality", "x", "a")
    with pytest.raises(AIPaused):
        ai.ask("quality", "x", "b")
    with pytest.raises(AIPaused):
        service(provider, AI_MAX_REQUESTS_PER_DAY="1").ask("quality", "x", "c")
    assert provider.calls == 1


def test_invalid_response_rejected_and_input_clipped(repo):
    with pytest.raises(AIInvalid):
        service(MockProvider(bad=True)).ask("quality", "x", "a")
    ai = service(MockProvider(), AI_MAX_INPUT_TOKENS="1000")
    assert ai.clip("y" * 10_000) == ("y" * 2000, True)


def test_no_secret_in_data_or_logs(repo, caplog):
    pipeline(MockProvider(errors=[500]))
    assert KEY not in caplog.text
    assert not any(KEY in p.read_text(errors="ignore") for p in repo.rglob("*") if p.is_file())
    import validate_data
    (repo / "reports/leak.md").write_text("AIza" + "y" * 35)
    assert validate_data.main() == 1


def test_gemini_provider_with_stubbed_sdk(monkeypatch):
    """Checks our adapter against a stand-in SDK. It is NOT a live API test."""
    seen = {}
    usage = types.SimpleNamespace(prompt_token_count=10, candidates_token_count=4, thoughts_token_count=3)

    class Models:
        def generate_content(self, **kw):
            seen.update(kw)
            return types.SimpleNamespace(text="{}", usage_metadata=usage)

    sdk_types = types.SimpleNamespace(HttpOptions=lambda **kw: kw, GenerateContentConfig=lambda **kw: kw)
    genai = types.ModuleType("google.genai")
    genai.Client = lambda **kw: types.SimpleNamespace(models=Models())
    genai.types = sdk_types
    google = types.ModuleType("google")
    google.genai = genai
    monkeypatch.setitem(sys.modules, "google", google)
    monkeypatch.setitem(sys.modules, "google.genai", genai)
    assert gemini.GeminiProvider("k", "m").generate("s", "p", {"type": "object"}, 50) == ("{}", 10, 7)
    assert seen["model"] == "m" and seen["config"]["response_mime_type"] == "application/json"


def test_full_text_only_from_valid_arxiv_ids():
    class Never:
        def get(self, *a, **kw):
            raise AssertionError("must not fetch")
    assert fulltext.arxiv_full_text(Never(), "http://169.254.169.254/") == ""


def test_monthly_summary_is_not_overwritten(repo):
    pipeline(MockProvider())
    import generate_report
    path = generate_report.generate_monthly("2026-12")
    assert path.with_suffix(".pdf").exists() and "AI usage" in path.read_text()
    assert generate_report.generate_monthly("2026-12") is None


@pytest.mark.skipif(not shutil.which("node"), reason="Node.js not installed")
def test_paper_comparison():
    script = """const {comparePapers}=require('./frontend/js/compare.js');
    const p=(id,m)=>({id,methodology:m,limitations:[],objective:''});
    const r=comparePapers([p('a',['YOLO','survey']),p('b',['yolo'])],new Map());
    let threw=false; try{comparePapers([p('a',[])],new Map())}catch(e){threw=true}
    console.log(JSON.stringify([r.terms[0].shared,r.terms[0].distinct,threw]))"""
    out = subprocess.run(["node", "-e", script], cwd=ROOT, capture_output=True, text=True, encoding="utf-8", check=True).stdout
    assert json.loads(out) == [["yolo"], ["survey"], True]


def test_workflows_share_a_lock_and_hide_the_key():
    for name in ("daily-research.yml", "weekly-report.yml"):
        assert "group: research-data" in (ROOT / ".github/workflows" / name).read_text()
    daily = (ROOT / ".github/workflows/daily-research.yml").read_text()
    assert "${{ secrets.GEMINI_API_KEY }}" in daily
    assert not any("GEMINI" in p.read_text() for p in (ROOT / "frontend").rglob("*.js"))
