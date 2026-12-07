"""Daily publication flow: collect -> validate -> data -> build -> freshness shown. Mocked sources, no network, synthetic records."""
import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT), str(ROOT / "scripts"), str(ROOT / "tests")]

from fakes import FakeHttp  # noqa: E402
import build_site  # noqa: E402
import pipeline_guard  # noqa: E402
from agents import freshness, storage  # noqa: E402
from agents.orchestrator import run_daily  # noqa: E402

WF = ROOT / ".github/workflows"


@pytest.fixture
def repo(tmp_path, monkeypatch):
    monkeypatch.setenv("RP_ROOT", str(tmp_path))
    for name in ("AI_ENABLED", "GEMINI_API_KEY", "GEMINI_MODEL"):
        monkeypatch.delenv(name, raising=False)
    return tmp_path


def fresh_of(out):
    return json.loads((Path(out) / "data/metadata/freshness.json").read_text())


def run(day, **kw):
    return run_daily(http=FakeHttp(**kw), day=day, only_topics=["crop-advisory"])


# ---- end to end with mocked sources -------------------------------------------------------------------------------

def test_new_research_is_published_and_reaches_the_built_site(repo, tmp_path_factory):
    result = run("2026-12-01")
    out = tmp_path_factory.mktemp("s") / "site"
    build_site.build(out)
    f = fresh_of(out)
    assert result["new_papers"] == 8 and f["state"] == "current"
    assert f["last_checked"] == result["finished_at"] == f["last_published"]
    assert f["last_run"]["new_research_items"] == 8 and f["last_run"]["sources_checked"] >= 1
    assert f["latest_source_date"] >= "2026-01-10"          # real publication dates from the sources, not the run date
    assert len(json.loads((out / "data/papers/papers.json").read_text())) == 8  # the site really carries the new data
    assert not (Path(str(out) + ".building")).exists()


def test_a_day_with_nothing_new_is_checked_but_not_published(repo, tmp_path_factory):
    first = run("2026-12-01")
    papers = (repo / "data/papers/papers.json").read_bytes()
    second = run("2026-12-02")
    assert second["new_papers"] == 0 and second["duplicates_skipped"] == 8  # old articles are not new research
    assert (repo / "data/papers/papers.json").read_bytes() == papers
    f = freshness.compute(storage.load()["runs"], storage.load()["papers"], [], "2026-12-02T10:00:00Z")
    changed_second = second["new_gaps"] + second["new_projects"] > 0
    if changed_second:
        assert f["last_published"] == second["finished_at"]
    else:
        assert f["last_published"] == first["finished_at"] and f["last_run"]["nothing_new"] is True


def test_failed_collection_leaves_data_untouched_and_is_reported(repo, tmp_path_factory):
    good = run("2026-12-01")
    before = {p: p.read_bytes() for p in (repo / "data").rglob("*.json") if p.name != "runs.json" and "metadata" not in p.parts}
    bad = run("2026-12-02", down=True)
    assert bad["status"] == "failed"
    assert before == {p: p.read_bytes() for p in before}
    out = tmp_path_factory.mktemp("s") / "site"
    build_site.build(out)
    f = fresh_of(out)
    assert f["state"] == "failed" and f["last_checked"] == good["finished_at"]  # last good time preserved, failure not hidden
    assert f["last_published"] == good["finished_at"]


def test_failed_build_never_replaces_the_last_working_site(repo, tmp_path_factory, monkeypatch):
    run("2026-12-01")
    out = tmp_path_factory.mktemp("s") / "site"
    build_site.build(out)
    good = (out / "index.html").read_text()

    def boom(work):
        Path(work).mkdir(parents=True, exist_ok=True)
        (Path(work) / "half.txt").write_text("partial")
        raise RuntimeError("build broke")
    monkeypatch.setattr(build_site, "_build", boom)
    with pytest.raises(RuntimeError):
        build_site.build(out)
    assert (out / "index.html").read_text() == good and not (out / "half.txt").exists()
    assert not Path(str(out) + ".building").exists()


# ---- timestamps ---------------------------------------------------------------------------------------------------

def R(date, end, status="success", new=0, gaps=0, projects=0, ok=True):
    return {"date": date, "started_at": end, "finished_at": end, "status": status, "new_papers": new, "new_gaps": gaps,
            "new_projects": projects, "sources": {"arxiv": {"ok": 1 if ok else 0, "failed": 0 if ok else 1}}}


def test_publication_time_moves_only_after_content_changes():
    runs = [R("2026-12-01", "2026-12-01T02:00:00Z", new=5)]
    a = freshness.compute(runs, [], [], "t")
    runs.append(R("2026-12-02", "2026-12-02T02:00:00Z"))                                   # nothing new
    b = freshness.compute(runs, [], [], "t")
    assert b["last_checked"] == "2026-12-02T02:00:00Z" and b["last_published"] == a["last_published"] == "2026-12-01T02:00:00Z"
    assert b["last_run"]["nothing_new"] is True
    runs.append(R("2026-12-03", "2026-12-03T02:00:00Z", status="failed", ok=False))        # failed day
    c = freshness.compute(runs, [], [], "t")
    assert c["state"] == "failed" and c["last_checked"] == "2026-12-02T02:00:00Z" and c["last_published"] == "2026-12-01T02:00:00Z"
    assert c["last_run"]["sources_unavailable"] == ["arXiv"]
    runs.append(R("2026-12-04", "2026-12-04T02:00:00Z", new=2, status="partial"))
    d = freshness.compute(runs, [], [], "t")
    assert d["state"] == "current" and d["last_published"] == d["last_checked"] == "2026-12-04T02:00:00Z"


def test_discovery_changes_count_as_publication_and_empty_history_is_awaiting():
    assert freshness.compute([], [], [], "t")["state"] == "awaiting"
    disc = [{"date": "2026-12-02", "status": "success", "finished_at": "2026-12-02T02:05:00Z", "published": 1, "updates": 2,
             "collectors": {"papers": {"ok": True}, "datasets": {"ok": False}}}]
    f = freshness.compute([R("2026-12-02", "2026-12-02T02:00:00Z")], [], disc, "t")
    assert f["last_published"] == "2026-12-02T02:05:00Z" and f["last_run"]["proposals_accepted"] == 1 and f["last_run"]["project_updates"] == 2
    assert "Public datasets" in f["last_run"]["sources_unavailable"]


def test_freshness_exposes_no_internal_detail():
    run_ = R("2026-12-01", "2026-12-01T02:00:00Z", new=1)
    run_["errors"] = ["secret traceback"]; run_["ai"] = {"model": "gemini-x"}
    text = json.dumps(freshness.compute([run_], [], [], "t"))
    assert "secret" not in text and "gemini" not in text.lower() and "traceback" not in text


# ---- guard --------------------------------------------------------------------------------------------------------

def test_scheduled_catch_up_runs_skip_a_finished_day_but_manual_runs_never_skip():
    runs = [{"date": "2026-12-06", "status": "success"}, {"date": "2026-12-05", "status": "failed"}]
    assert pipeline_guard.should_run(runs, "schedule", "2026-12-06") is False
    assert pipeline_guard.should_run(runs, "schedule", "2026-12-05") is True      # a failed day is retried
    assert pipeline_guard.should_run(runs, "schedule", "2026-12-07") is True
    assert pipeline_guard.should_run(runs, "workflow_dispatch", "2026-12-06") is True


def test_stale_live_site_is_detected():
    runs = [{"finished_at": "2026-12-06T09:00:00Z"}]
    assert pipeline_guard.site_is_stale(runs, None) is True                                     # unreachable -> redeploy
    assert pipeline_guard.site_is_stale(runs, {"site_built_at": "2026-12-05T10:00:00Z"}) is True
    assert pipeline_guard.site_is_stale(runs, {"site_built_at": "2026-12-06T09:30:00Z"}) is False
    assert pipeline_guard.site_is_stale([], None) is False
    # a discovery-only retry newer than the live build also makes the site stale (its data is committed but not yet live)
    both = [{"finished_at": "2026-12-06T09:00:00Z"}, {"finished_at": "2026-12-06T11:00:00Z"}]
    assert pipeline_guard.site_is_stale(both, {"site_built_at": "2026-12-06T10:00:00Z"}) is True


# ---- workflow configuration ---------------------------------------------------------------------------------------

def wf(name):
    d = yaml.safe_load((WF / name).read_text())
    d["on"] = d.pop(True, d.get("on"))
    return d


def steps(job):
    return {s.get("id") or s.get("name"): s for s in job["steps"]}


def test_daily_workflow_schedule_and_safety():
    d = wf("daily-research.yml")
    crons = [c["cron"] for c in d["on"]["schedule"]]
    assert "30 1 * * *" in crons                                      # 07:00 IST = 01:30 UTC
    assert set(crons) == {"30 16 * * *", "30 19 * * *", "30 22 * * *", "30 1 * * *", "30 7 * * *"}   # extra runs offset GitHub's observed ~8 h start delay
    assert all(c.split()[2:] == ["*", "*", "*"] for c in crons)        # daily only
    assert "workflow_dispatch" in d["on"] and "push" not in d["on"]
    assert d["concurrency"] == {"group": "research-data", "cancel-in-progress": False}
    job = d["jobs"]["research"]
    s = steps(job)
    order = [x.get("id") or x.get("name") for x in job["steps"]]
    assert order.index("guard") < order.index("pipeline") < order.index("discovery") < order.index("commit")
    test_step = next(x for x in job["steps"] if x.get("run") == "python -m pytest -q")
    assert test_step["continue-on-error"] is True and test_step["id"] == "tests"        # a failing test must not stop research publishing...
    last = job["steps"][-1]
    assert "steps.tests.outcome == 'failure'" in last["if"] and "always()" in last["if"] and "exit 1" in last["run"]   # ...but it always turns the run red
    install = next(i for i, st in enumerate(job["steps"]) if st.get("run") == "pip install -r requirements.txt -r requirements-dev.txt")
    assert install < order.index("guard") < order.index("tests")                    # dev requirements (PyYAML, pytest) are installed before pytest runs
    assert any(st.get("uses", "").startswith("actions/setup-node") for st in job["steps"][:install])
    assert job["steps"][0]["uses"].startswith("actions/checkout") and job["steps"][0]["with"]["ref"] == "${{ github.ref_name }}"   # guard reads the latest pushed result
    assert s["pipeline"]["if"].endswith("steps.guard.outputs.research == 'true' }}") and "outputs.discovery == 'true'" in s["discovery"]["if"]
    assert s["guard"]["env"]["DISCOVERY_ENABLED"] == "${{ vars.DISCOVERY_ENABLED }}"
    commit = s["commit"]["run"]
    assert commit.index("validate_data.py") < commit.index("build_site.py") < commit.index("verify_site.py") < commit.index("git commit")   # invalid, unbuildable or unsafe output is never committed
    assert "git add data reports literature-reviews references" in commit and "secrets" not in commit
    assert d["jobs"]["deploy"]["uses"] == "./.github/workflows/pages.yml"
    assert "site_stale" in d["jobs"]["deploy"]["if"] and "changed" in d["jobs"]["deploy"]["if"]
    assert d["jobs"]["deploy"]["permissions"] == {"contents": "read", "pages": "write", "id-token": "write"}
    assert job["permissions"] == {"contents": "write"}


def test_single_pages_deployment_mechanism_with_confirmation():
    d = wf("pages.yml")
    assert "workflow_call" in d["on"] and "push" in d["on"]
    uses = [x.get("uses", "") for w in WF.glob("*.yml") for j in yaml.safe_load(w.read_text())["jobs"].values() for x in j.get("steps", [])]
    assert sum(u.startswith("actions/deploy-pages") for u in uses) == 1  # no competing deployment
    job = d["jobs"]["pages"]
    order = [x.get("id") or x.get("name") for x in job["steps"]]
    assert order.index("Build public site") < order.index("Verify the built site (blocking)") < order.index("deploy")
    assert not any(x.get("continue-on-error") for x in job["steps"])
    assert order.index("Build public site") < order.index("deploy") < order.index("Confirm the live site is the one just built")
    assert job["concurrency"]["cancel-in-progress"] is False


def test_generator_deploy_workflow_is_manual_confirmed_and_minimal():
    d = wf("deploy-generator.yml")
    assert list(d["on"].keys()) == ["workflow_dispatch"]
    assert d["permissions"] == {"contents": "read"}
    job = d["jobs"]["deploy"]
    first = job["steps"][0]
    assert 'CONFIRM" != "DEPLOY"' in first["run"] and "exit 1" in first["run"]      # wrong or empty confirmation fails clearly
    assert first["env"]["CONFIRM"] == "${{ inputs.confirm }}"                       # passed via env, never interpolated into the script
    assert "REPLACE_WITH_KV_NAMESPACE_ID" in (WF / "deploy-generator.yml").read_text()
    assert job["steps"].index(next(x for x in job["steps"] if "REPLACE_WITH_KV" in x.get("run", ""))) < job["steps"].index(next(x for x in job["steps"] if "wrangler@4 deploy" in x.get("run", "")))
    text = (WF / "deploy-generator.yml").read_text()
    assert "secrets.GEMINI_API_KEY" in text and "secrets.CLOUDFLARE_API_TOKEN" in text and "secrets.CLOUDFLARE_ACCOUNT_ID" in text
    assert "echo $GEMINI" not in text and 'echo "$GEMINI' not in text
    assert "secret put GEMINI_API_KEY >/dev/null" in text
    assert text.count("secret put") == 1 and "working-directory: worker" in text


def test_freshness_frontend_logic():
    script = """
const F = require('./frontend/js/freshness.js'); const now = Date.parse('2026-12-06T12:00:00Z');
const base = {state:'current', stale_after_hours:36, last_checked:'2026-12-06T02:00:00Z', last_published:'2026-12-05T02:00:00Z', last_run:{nothing_new:false}};
const out = {
 current: F.assess(base, now).state,
 quiet: F.assess({...base, last_run:{nothing_new:true}}, now).state,
 stale: F.assess({...base, last_checked:'2026-12-04T02:00:00Z'}, now).state,
 failed: F.assess({...base, state:'failed'}, now),
 awaiting: F.assess({state:'awaiting', last_checked:''}, now).state,
 line: F.line(base, now), none: F.assess(null, now).state };
console.log(JSON.stringify(out));"""
    out = json.loads(subprocess.run(["node", "-e", script], cwd=ROOT, capture_output=True, text=True, encoding="utf-8", check=True).stdout)
    assert (out["current"], out["quiet"], out["stale"], out["awaiting"], out["none"]) == ("current", "quiet", "stale", "awaiting", "unknown")
    assert out["failed"]["state"] == "failed" and "last successful update" in out["failed"]["headline"]
    assert "IST" in out["line"] and "Last published" in out["line"]


# ---- lock / guard / gates -----------------------------------------------------------------------------------------

def test_guard_plan_is_per_part_so_failed_discovery_is_retried_without_repeating_research():
    ok, bad = {"date": "D", "status": "success"}, {"date": "D", "status": "failed"}
    assert pipeline_guard.plan([ok], [ok], "schedule", "D") == {"run": False, "research": False, "discovery": False}
    assert pipeline_guard.plan([ok], [bad], "schedule", "D") == {"run": True, "research": False, "discovery": True}
    assert pipeline_guard.plan([bad], [ok], "schedule", "D") == {"run": True, "research": True, "discovery": False}
    assert pipeline_guard.plan([], [], "schedule", "D", discovery_enabled=False) == {"run": True, "research": True, "discovery": False}
    assert pipeline_guard.plan([ok], [ok], "workflow_dispatch", "D") == {"run": True, "research": True, "discovery": True}   # manual always runs


def test_overlapping_scheduled_runs_serialise_and_the_second_spends_nothing(repo):
    """The concurrency group runs them one after the other; the second checks out the first's result and finds the day done."""
    wfd = wf("daily-research.yml")
    assert wfd["concurrency"]["group"] == "research-data" and wfd["concurrency"]["cancel-in-progress"] is False
    assert wf("weekly-report.yml")["concurrency"]["group"] == "research-data"      # the weekly job cannot overlap either

    class Counting(FakeHttp):
        calls = 0

        def get(self, *a, **k):
            Counting.calls += 1
            return super().get(*a, **k)
    day = "2026-12-07"
    for n in (1, 2):                                   # two scheduled starts, one after the other
        state = storage.load()
        p = pipeline_guard.plan(state["runs"], [], "schedule", day)
        Counting.calls = 0
        if p["research"]:
            run_daily(http=Counting(), day=day, only_topics=["crop-advisory"])
        if n == 1:
            assert p["research"] and Counting.calls > 0
        else:
            assert not p["research"] and Counting.calls == 0      # no collection, so no Gemini request either


def test_a_failed_run_is_retried_by_the_next_scheduled_run(repo):
    day = "2026-12-07"
    run_daily(http=FakeHttp(down=True), day=day, only_topics=["crop-advisory"])
    assert pipeline_guard.plan(storage.load()["runs"], [], "schedule", day)["research"] is True
    run_daily(http=FakeHttp(), day=day, only_topics=["crop-advisory"])
    assert pipeline_guard.plan(storage.load()["runs"], [], "schedule", day)["research"] is False


import verify_site  # noqa: E402


@pytest.fixture
def built(repo, tmp_path_factory):
    run("2026-12-01")
    out = tmp_path_factory.mktemp("v") / "site"
    build_site.build(out)
    return out


def test_verify_site_accepts_a_good_build_and_blocks_each_unsafe_condition(built):
    assert verify_site.problems(built) == []
    for rel, why in (("data/ideas/ideas.json", "missing"), ("data/metadata/freshness.json", "missing")):
        saved = (built / rel).read_bytes(); (built / rel).unlink()
        assert any(why in p for p in verify_site.problems(built)); (built / rel).write_bytes(saved)
    (built / "data/papers/papers.json").write_text("{broken")
    assert any("unparsable" in p for p in verify_site.problems(built))
    (built / "data/papers/papers.json").write_text("[]")
    (built / "data/usage").mkdir(); (built / "data/usage/usage.json").write_text("{}")
    assert any("private path" in p for p in verify_site.problems(built))
    (built / "data/usage/usage.json").unlink(); (built / "data/usage").rmdir()
    (built / "notes.txt").write_text("key=" + "AI" + "za" + "A" * 35)
    assert any("secret-looking" in p for p in verify_site.problems(built))
    (built / "notes.txt").unlink()
    ideas = json.loads((built / "data/ideas/ideas.json").read_text())
    (built / "data/ideas/ideas.json").write_text(json.dumps(ideas[1:]))
    assert any("curated projects missing" in p for p in verify_site.problems(built))
    (built / "data/ideas/ideas.json").write_text(json.dumps(ideas + [dict(ideas[0], id="GEN-x", origin="on-demand")]))
    assert any("generated ideas" in p for p in verify_site.problems(built))
    fr = json.loads((built / "data/metadata/freshness.json").read_text()); fr["state"] = "bogus"
    (built / "data/metadata/freshness.json").write_text(json.dumps(fr))
    assert any("freshness" in p for p in verify_site.problems(built))


def test_verify_site_command_exits_nonzero_on_problems(built):
    ok = subprocess.run([sys.executable, str(ROOT / "scripts/verify_site.py"), str(built)], capture_output=True, text=True)
    assert ok.returncode == 0 and "Site verified" in ok.stdout
    (built / "index.html").unlink()
    bad = subprocess.run([sys.executable, str(ROOT / "scripts/verify_site.py"), str(built)], capture_output=True, text=True)
    assert bad.returncode == 1 and "VERIFY FAILED" in bad.stdout


# ---- CI environment regressions (missing dependency, package resolution) ---------------------------------------------

def test_verify_site_resolves_the_repository_packages_from_any_directory_and_despite_a_shadowing_agents_package(built, tmp_path):
    shadow = tmp_path / "shadow"
    (shadow / "agents").mkdir(parents=True)
    (shadow / "agents/__init__.py").write_text("")                   # a foreign top-level package named "agents"
    import os
    env = {**os.environ, "PYTHONPATH": str(shadow), "RP_ROOT": os.environ["RP_ROOT"]}
    run_ = subprocess.run([sys.executable, str(ROOT / "scripts/verify_site.py"), str(built)], cwd=tmp_path, env=env, capture_output=True, text=True, encoding="utf-8")
    assert run_.returncode == 0 and "Site verified" in run_.stdout, run_.stdout + run_.stderr


def test_verify_site_reports_an_unimportable_package_as_a_failure_not_a_skip(built, monkeypatch):
    monkeypatch.setitem(sys.modules, "agents.discovery", None)       # makes `from agents.discovery import ...` raise ImportError
    monkeypatch.delitem(sys.modules, "agents.discovery.engine", raising=False)
    found = verify_site.problems(built)
    assert any("cannot import agents.discovery" in p and "agents/discovery" in p for p in found)
    assert subprocess.run([sys.executable, "-c", "import sys; sys.path.insert(0, %r); import verify_site" % str(ROOT / "scripts")]).returncode == 0


def test_every_python_file_the_workflows_need_is_not_git_ignored():
    if not shutil.which("git") or not (ROOT / ".git").exists():
        pytest.skip("not a git checkout")
    files = [str(p.relative_to(ROOT)) for d in ("agents", "scripts", "tests", "worker/src") for p in (ROOT / d).rglob("*.py")]
    ignored = subprocess.run(["git", "check-ignore", *files], cwd=ROOT, capture_output=True, text=True, encoding="utf-8").stdout.split()
    assert not [f for f in ignored if "__pycache__" not in f], ignored
    assert (ROOT / "agents/__init__.py").is_file() and (ROOT / "agents/discovery/__init__.py").is_file()


def test_every_third_party_import_in_scripts_and_tests_is_declared_in_the_requirements_files():
    """Regression for 'No module named yaml' in CI: anything imported by tests/scripts must be installable from requirements*.txt."""
    import ast
    declared = {l.split(">")[0].split("=")[0].split("<")[0].strip().lower().replace("_", "-")
                for f in ("requirements.txt", "requirements-dev.txt") for l in (ROOT / f).read_text().splitlines() if l.strip() and not l.startswith("#")}
    provider = {"yaml": "pyyaml", "google": "google-genai", "jsonschema": "jsonschema", "requests": "requests", "reportlab": "reportlab", "pytest": "pytest"}
    local = {p.stem for d in ("scripts", "tests") for p in (ROOT / d).glob("*.py")} | {"agents"}
    missing = set()
    for path in [*(ROOT / "scripts").glob("*.py"), *(ROOT / "tests").glob("*.py"), *(ROOT / "agents").rglob("*.py")]:
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            mods = [a.name for a in node.names] if isinstance(node, ast.Import) else [node.module] if isinstance(node, ast.ImportFrom) and node.level == 0 and node.module else []
            for m in mods:
                top = m.split(".")[0]
                if top in sys.stdlib_module_names or top in local or top.startswith("_"):
                    continue
                if provider.get(top, top).lower() not in declared:
                    missing.add((top, path.name))
    assert not missing, missing
