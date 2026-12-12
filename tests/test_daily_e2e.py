"""Daily AI project end to end. MOCKED: fake evidence sources, fake Gemini, fake Worker. No live Gemini, web or Cloudflare.
Proves: generated daily project -> validated -> deduplicated against curated AND community projects -> stored in the daily catalogue ->
built into the public site -> visible in the Project Explorer for every visitor."""
import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT), str(ROOT / "scripts"), str(ROOT / "tests")]

import test_ai  # noqa: E402
from fakes import Response  # noqa: E402
from test_ai import repo, service  # noqa: E402,F401
from test_discovery import DAY, Disc, DiscHttp, cfg_patch, cite, good, prepare  # noqa: E402
from agents import finder, storage  # noqa: E402
from agents.discovery import community, engine, public, store  # noqa: E402

PROJECTS_URL = "https://researchpilot-generator.researchpilot-ai.workers.dev/projects"
UNIQUE = "Leaf screening checklist app for smallholder farms"
CURATED_DUP = "Explainable on-device scam warning for code-mixed messages"
COMMUNITY_TITLE = "Village water quality dashboard for school science clubs"
COMMUNITY_PROBLEM = "Rural school science clubs cannot cheaply track drinking water quality over a school year."
COMMUNITY_SOLUTION = "A low-cost sensor kit and web dashboard that logs turbidity readings and explains trends to students."


def community_record(title=COMMUNITY_TITLE, problem=COMMUNITY_PROBLEM, solution=COMMUNITY_SOLUTION, rid="COM-0123456789ab"):
    return {"id": rid, "source_type": "Community Generated", "publication_status": "published", "references": [],
            "idea": {"title": title, "problem": problem, "proposed_solution": solution}}


class CommunityHttp(DiscHttp):
    """Fake evidence sources plus a fake Worker /projects endpoint. `mode` selects what the Worker does."""
    def __init__(self, mode="ok", records=(), **kw):
        super().__init__(**kw)
        self.mode, self.records, self.worker_calls = mode, list(records), 0

    def get(self, url, params=None, **kw):
        if not url.endswith("/projects"):
            return super().get(url, params, **kw)
        self.worker_calls += 1
        if self.mode == "down":
            return None
        if self.mode == "http500":
            return Response(status=500)
        if self.mode == "old-worker":
            return Response(status=404)
        if self.mode == "garbage":
            return Response(text="<html>not json</html>")
        if self.mode == "no-store":
            return Response(body={"ok": True, "available": False, "count": 0, "projects": []})
        if self.mode == "count-mismatch":
            return Response(body={"ok": True, "available": True, "count": 5, "projects": self.records})
        return Response(body={"ok": True, "available": True, "publishing": "on", "count": len(self.records), "projects": self.records})


def community_on(monkeypatch, **over):
    cfg = cfg_patch(monkeypatch, **over)
    cfg["community_check"] = {"enabled": True, "max_records": 600}
    return cfg


def go(provider, http):
    return engine.run(http, day=DAY, ai=service(provider))


def mixed(by):
    return [good(UNIQUE, **cite(by)),
            good(CURATED_DUP, **cite(by)),
            good(COMMUNITY_TITLE, problem=COMMUNITY_PROBLEM, proposed_solution=COMMUNITY_SOLUTION, **cite(by))]


def start(repo_, monkeypatch):
    test_ai.pipeline(test_ai.MockProvider(), day=DAY)
    return community_on(monkeypatch)


# ---------------------------------------------------------------------------------------------------------------------------------
def test_one_run_validates_deduplicates_against_curated_and_community_and_stores_the_rest(repo, monkeypatch):
    start(repo, monkeypatch)
    http = CommunityHttp(records=[community_record()])
    before = finder.build_ideas()
    curated_before = {i["id"]: i["title"] for i in before if i["origin"] == "curated"}
    result = go(Disc(mixed), http)
    assert http.worker_calls == 1
    assert result["status"] == "success" and result["community_check"] == "ok" and result["community_projects"] == 1
    assert (result["published"], result["converted_to_updates"], result["community_duplicates"], result["rejected"]) == (1, 1, 1, 1)
    generated = store.load("generated")
    assert [g["title"] for g in generated] == [UNIQUE]                                  # only the unique, validated proposal is public
    g = generated[0]
    assert g["origin"] == "ai-generated" and g["validation_status"] == "passed" and g["publication_status"] == "published"
    assert g["discovery"]["total"] >= 15 and set(g["discovery"]["scores"]) and g["discovery"]["sources"]
    updates = [u for u in store.load("updates") if u["origin"] == "ai-suggested"]
    assert [u["idea_id"] for u in updates] == ["IDEA-phishing"]                         # the curated duplicate became an update
    assert not any(u["idea_id"].startswith("COM-") for u in store.load("updates"))      # nothing attached to a community project
    rej = store.load("rejected")
    assert len(rej) == 1 and rej[0]["gates"] == {"unique": False} and "COM-0123456789ab" in rej[0]["reasons"][0]
    assert {i["id"]: i["title"] for i in finder.build_ideas() if i["origin"] == "curated"} == curated_before   # curated untouched
    storage.validate_records("idea", finder.build_ideas())


def test_community_duplicate_by_content_with_a_different_title_is_not_published(repo, monkeypatch):
    start(repo, monkeypatch)
    http = CommunityHttp(records=[community_record()])
    same_content = lambda by: [good("Student science club tool for monitoring drinking water quality", problem=COMMUNITY_PROBLEM,
                                    proposed_solution=COMMUNITY_SOLUTION, **cite(by))]
    result = go(Disc(same_content), http)
    assert result["published"] == 0 and result["community_duplicates"] == 1 and not store.load("generated")


def test_a_different_proposal_is_not_blocked_by_an_unrelated_community_project(repo, monkeypatch):
    start(repo, monkeypatch)
    result = go(Disc(lambda by: [good(UNIQUE, **cite(by))]), CommunityHttp(records=[community_record()]))
    assert result["published"] == 1 and result["community_duplicates"] == 0 and len(store.load("generated")) == 1


def test_the_model_is_told_about_community_titles_so_it_avoids_them(repo, monkeypatch):
    start(repo, monkeypatch)
    seen = []

    class Spy(Disc):
        def generate(self, system, prompt, schema, max_tokens):
            seen.append(prompt)
            return super().generate(system, prompt, schema, max_tokens)

    go(Spy(lambda by: []), CommunityHttp(records=[community_record()]))
    assert any(COMMUNITY_TITLE in p for p in seen)


@pytest.mark.parametrize("mode", ["down", "http500", "garbage", "count-mismatch"])
def test_if_community_projects_cannot_be_checked_nothing_new_is_published_and_the_run_is_retried(repo, monkeypatch, mode):
    start(repo, monkeypatch)
    ai = Disc(lambda by: [good(UNIQUE, **cite(by))])
    result = go(ai, CommunityHttp(mode=mode, records=[community_record()]))
    assert result["community_check"] == "unavailable" and result["published"] == 0 and ai.calls == 0   # no quota spent either
    assert result["status"] == "partial" and not store.load("generated")
    st = store.load("status")
    assert st.get("last_success_date") != DAY                                             # not marked complete, so the next cron tries again
    assert any("duplicate check" in n for r in public.build(DAY)["runs"] for n in r["notes"])
    assert len(store.load("evidence")) > 0                                                # evidence collection and rule-based updates still happened
    # the next run on the same day, with the Worker back, publishes
    again = engine.run(CommunityHttp(records=[]), day=DAY, ai=service(Disc(lambda by: [good(UNIQUE, **cite(by))])))
    assert again["status"] == "success" and again["published"] == 1 and len(store.load("generated")) == 1


@pytest.mark.parametrize("mode", ["old-worker", "no-store"])
def test_an_older_worker_or_a_worker_without_a_store_means_no_community_projects_exist(repo, monkeypatch, mode):
    start(repo, monkeypatch)
    result = go(Disc(lambda by: [good(UNIQUE, **cite(by))]), CommunityHttp(mode=mode))
    assert result["community_check"] == "off" and result["published"] == 1 and result["status"] == "success"


def test_the_check_can_be_switched_off_and_then_the_worker_is_never_called(repo, monkeypatch):
    test_ai.pipeline(test_ai.MockProvider(), day=DAY)
    cfg = cfg_patch(monkeypatch)
    cfg["community_check"] = {"enabled": False}
    http = CommunityHttp(mode="down")
    result = go(Disc(lambda by: [good(UNIQUE, **cite(by))]), http)
    assert http.worker_calls == 0 and result["published"] == 1 and result["community_check"] == "off"


def test_malformed_community_records_are_ignored_not_trusted(repo, monkeypatch):
    start(repo, monkeypatch)
    bad = [None, 5, {}, {"id": "nope", "idea": {}}, {"id": "COM-0123456789ab", "idea": {"title": 5}}, community_record(rid="COM-aaaaaaaaaaaa", title=COMMUNITY_TITLE)]
    result = go(Disc(lambda by: [good(UNIQUE, **cite(by))]), CommunityHttp(records=bad))
    assert result["community_projects"] == 1 and result["published"] == 1


def test_projects_url_is_derived_only_from_the_configured_https_endpoint():
    assert community.projects_url() == PROJECTS_URL
    assert community.as_pool_item(community_record())["community"] is True


def test_daily_workflow_and_guard_are_unchanged_by_the_community_check():
    wf = (ROOT / ".github/workflows/daily-research.yml").read_text(encoding="utf-8")
    assert "scripts/run_discovery.py" in wf and "scripts/verify_site.py" in wf and "concurrency" in wf and "cancel-in-progress: false" in wf
    for secret in ("ADMIN_TOKEN", "ctl:publish"):
        assert secret not in wf


# ---------------------------------------------------------------------------------------------------------------------------------
def build_public_site(tmp_path):
    import build_site
    out = tmp_path / "site"
    build_site.build(out)
    return out


def test_new_daily_project_reaches_the_public_static_site_and_nothing_private(repo, monkeypatch, tmp_path):
    start(repo, monkeypatch)
    result = go(Disc(mixed), CommunityHttp(records=[community_record()]))
    assert result["published"] == 1
    out = build_public_site(tmp_path)
    ideas = json.loads((out / "data/ideas/ideas.json").read_text(encoding="utf-8"))
    daily = [i for i in ideas if i["origin"] == "ai-generated"]
    assert [d["title"] for d in daily] == [UNIQUE] and len([i for i in ideas if i["origin"] == "curated"]) == 30 and len(ideas) == 31
    assert not list(out.rglob("rejected*")) and "REJ-" not in "".join(p.read_text(errors="ignore") for p in (out / "data/discovery").glob("*.json"))
    assert COMMUNITY_TITLE not in json.dumps(ideas)                                       # rejected-as-community-duplicate proposals stay private
    import verify_site
    assert verify_site.problems(str(out)) == []


def test_valid_data_gate_accepts_the_new_run_and_rejection_records(repo, monkeypatch):
    start(repo, monkeypatch)
    go(Disc(mixed), CommunityHttp(records=[community_record()]))
    import validate_data
    assert validate_data.main() == 0          # the repository's own data gate accepts the new run, generated and rejection records


@pytest.mark.skipif(not shutil.which("node"), reason="Node.js not installed")
def test_browser_a_new_daily_project_is_visible_to_every_visitor_in_the_project_explorer(repo, monkeypatch, tmp_path):
    start(repo, monkeypatch)
    assert go(Disc(lambda by: [good(UNIQUE, **cite(by))]), CommunityHttp(records=[])).get("published") == 1
    out = build_public_site(tmp_path)
    new_id = store.load("generated")[0]["id"]
    rec = subprocess.run(["node", "--input-type=module", "-e", """
      import { toRecord } from './worker/src/publish.js'; import { idea } from './worker/test/fixtures.mjs';
      const { evidence_ids, ...x } = idea();
      console.log(JSON.stringify(await toRecord({ idea: { ...idea({ title: 'Village water quality dashboard for school clubs', domain: 'Environmental Technology' }), evidence_ids: [] },
        references: [{ id: 'P1', kind: 'paper', title: 'A paper', url: 'https://doi.org/10.1/a', source: 'OpenAlex', year: 2025, reachable: true }], score: 90, components: {}, now: '2026-12-12T09:00:00.000Z' })));"""],
        cwd=ROOT, capture_output=True, text=True, encoding="utf-8", check=True).stdout
    comm_file = tmp_path / "community.json"
    comm_file.write_text(rec, encoding="utf-8")
    run = subprocess.run(["node", "tests/e2e/daily_visibility.mjs", str(out), new_id, UNIQUE, str(comm_file)], cwd=ROOT,
                         capture_output=True, text=True, encoding="utf-8", timeout=250)
    if run.returncode == 77:
        pytest.skip("Playwright/Chromium not installed; the browser test was NOT run")
    assert run.returncode == 0, run.stdout[-3000:] + run.stderr[-800:]
    assert "FAIL" not in run.stdout and "checks passed" in run.stdout
