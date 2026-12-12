"""MOCK tests only: no network and no Gemini requests. All records are synthetic test fixtures."""
import copy
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from datetime import date, timedelta
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT), str(ROOT / "scripts"), str(ROOT / "tests")]

import test_ai  # noqa: E402
from fakes import FakeHttp, Response  # noqa: E402
from test_ai import repo, service  # noqa: E402,F401
from agents import finder, storage  # noqa: E402
from agents.discovery import collectors, engine, public, store, validate  # noqa: E402

QUOTE = test_ai.QUOTE
def FEED():
    when = (date.fromisoformat(DAY) - timedelta(days=2)).strftime("%a, %d %b %Y")
    return f"""<rss><channel><item><title>New crop leaf disease detection tool released</title><link>https://feed.example/post-1</link>
<pubDate>{when} 10:00:00 GMT</pubDate><description>A tool for crop leaf disease detection.</description></item></channel></rss>"""


def day_for(topic_id):
    topics = [t["id"] for t in json.loads((ROOT / "config/topics.json").read_text())["topics"]]
    d = date(2026, 12, 1)
    while topics[d.toordinal() % len(topics)] != topic_id:  # rotation with one topic per run
        d += timedelta(days=1)
    return d.isoformat()


DAY = day_for("crop-advisory")


class DiscHttp:
    def __init__(self, down=(), robots_block=False):
        self.down, self.robots_block, self.urls = set(down), robots_block, []

    def get(self, url, params=None, **kw):
        self.urls.append(url)
        if any(d in url for d in self.down):
            return None
        if url.endswith("robots.txt"):
            return Response(text="User-agent: *\nDisallow: /" if self.robots_block else "User-agent: *\nAllow: /")
        if "api.github.com" in url:
            return Response(body={"items": [{"full_name": "test-org/leaf-app", "html_url": "https://github.com/test-org/leaf-app",
                "description": "Synthetic crop leaf disease detector", "pushed_at": "2026-12-01T00:00:00Z", "stargazers_count": 12,
                "license": {"spdx_id": "MIT"}}]})
        if "zenodo.org/api" in url:
            return Response(body={"hits": {"hits": [{"metadata": {"title": "Synthetic crop leaf images", "description":
                "Synthetic images of crop leaf disease for tests", "publication_date": "2026-11-30"}, "links": {"self_html": "https://zenodo.org/records/1"}}]}})
        if "feed.example/rss" in url:
            return Response(text=FEED())
        return Response(status=404 if "dead" in url else 200)


def cfg_patch(monkeypatch, **over):
    cfg = engine.config()
    cfg["evidence"]["topics_per_run"] = 1
    cfg["feeds"] = [{"name": "Test Feed", "url": "https://feed.example/rss"}]
    cfg["community_check"] = {"enabled": False}   # community duplicate checks have their own tests (tests/test_daily_e2e.py)
    for k, v in over.items():
        cfg[k] = v
    monkeypatch.setattr(engine, "config", lambda: cfg)
    return cfg


def good(title="Leaf screening checklist app for smallholder farms", ev=("paper", "repository"), **over):
    p = {"title": title, "short_description": "An app that guides a farmer through a leaf disease check and stores photos on the phone.",
         "domain": "Agriculture Technology", "subdomain": "Plant health",
         "problem": "Farmers need crop leaf disease detection that works with little connectivity, and offline use was not studied in related work.",
         "why_it_matters": "Late detection of leaf disease can reduce yields for small farms.",
         "existing_solutions": ["Convolutional neural networks for crop leaf disease detection"],
         "limitations_of_existing": ["Offline use was not studied", "Models were tested on a small set of images"],
         "proposed_solution": "A phone application that runs a small leaf disease model offline and explains its confidence to the farmer.",
         "architecture": ["Photo capture", "On-device model", "Confidence explanation", "Local history"], "technologies": ["Python", "ONNX"],
         "difficulty": "Intermediate", "months_min": 3, "months_max": 4, "budget": "Free / Open Source",
         "expected_outcomes": ["A tested prototype", "A written evaluation"], "applications": ["Farm advisory visits", "Agriculture college field work"],
         "future_scope": ["More crops"], "skills": ["Python", "Machine Learning"], "categories": ["AI/ML Model"],
         "target_users": ["Smallholder farmers"], "evaluation_metrics": ["Accuracy on field photos", "Task time"], "hardware": "None beyond existing phones.",
         "evidence_ids": [], "evidence_quotes": []}
    p.update(over)
    return p


class Disc:
    """Mock model for discovery. `make(evidence_by_kind)` returns the proposals list."""
    def __init__(self, make=None, updates=None, errors=(), bad=False):
        self.make, self.upd, self.errors, self.bad, self.calls = make, updates, list(errors), bad, 0

    def generate(self, system, prompt, schema, max_tokens):
        self.calls += 1
        if self.errors:
            raise test_ai.Err(self.errors.pop(0))
        if self.bad:
            return "not json", 3, 3
        rows = [json.loads(l) for l in prompt.splitlines() if l.startswith('{"id"')]
        by = {}
        for r in rows:
            by.setdefault(r["kind"], []).append(r["id"])
        if "proposals" in schema["properties"]:
            return json.dumps({"proposals": self.make(by) if self.make else []}), 200, 80
        return json.dumps({"updates": self.upd(by, prompt) if self.upd else []}), 100, 40


def cite(by, kinds=("paper", "repository")):
    ids = [by[k][0] for k in kinds if by.get(k)]
    return {"evidence_ids": ids, "evidence_quotes": [{"evidence_id": by["paper"][0], "quote": QUOTE}]}


def prepare(repo_, monkeypatch, **over):
    cfg = cfg_patch(monkeypatch, **over)
    test_ai.pipeline(test_ai.MockProvider(), day=DAY)
    return cfg


def run(provider, http=None, **kw):
    return engine.run(http or DiscHttp(), day=DAY, ai=service(provider), **kw)


def curated_snapshot():
    return {i["id"]: {k: v for k, v in i.items() if k not in ("updates", "last_update")} for i in finder.build_ideas() if i["origin"] == "curated"}


# ---- collectors ----------------------------------------------------------------------------------------------

def test_collectors_normalise_deduplicate_and_timestamp(repo, monkeypatch):
    cfg = prepare(repo, monkeypatch)
    items, health = collectors.collect(DiscHttp(), cfg, json.loads((ROOT / "config/topics.json").read_text())["topics"],
                                       storage.load()["papers"], [], DAY)
    kinds = {i["kind"] for i in items}
    assert {"paper", "repository", "dataset", "announcement"} <= kinds
    assert all(h["ok"] for h in health.values())
    assert len({i["id"] for i in items}) == len(items) and all(i["collected_at"] and i["url"].startswith("https://") for i in items)
    again, _ = collectors.collect(DiscHttp(), cfg, json.loads((ROOT / "config/topics.json").read_text())["topics"], storage.load()["papers"], [], DAY)
    assert sorted(i["id"] for i in again) == sorted(i["id"] for i in items)


def test_collector_failure_keeps_earlier_evidence_and_other_collectors(repo, monkeypatch):
    prepare(repo, monkeypatch)
    assert run(Disc()).get("status") in ("success", "partial")
    before = {e["id"] for e in store.load("evidence")}
    assert before
    result = engine.run(DiscHttp(down=("github.com", "zenodo.org", "feed.example")), day=DAY, ai=service(Disc()), force=True)
    assert result["status"] == "partial" and not result["collectors"]["repositories"]["ok"] and result["collectors"]["papers"]["ok"]
    assert before <= {e["id"] for e in store.load("evidence")}  # nothing earlier was lost


def test_robots_txt_is_respected(repo, monkeypatch):
    cfg = prepare(repo, monkeypatch)
    ctx = {"http": DiscHttp(robots_block=True), "cfg": cfg, "day": DAY, "all_topics": [], "papers": [], "analyses": []}
    with pytest.raises(collectors.CollectorError):
        collectors.announcements(ctx)
    assert not any(u.endswith("/rss") for u in ctx["http"].urls)  # the feed itself was never requested


def test_feed_with_entity_declaration_is_rejected():
    with pytest.raises(collectors.CollectorError):
        collectors._feed_items(b'<!DOCTYPE x [<!ENTITY a "b">]><rss></rss>')


# ---- publication, validation, rejection ------------------------------------------------------------------------

OTHER = dict(problem="Students in remote colleges struggle to find timetable updates because notices are spread over many chat groups and boards.",
             proposed_solution="A web portal that gathers published notices in one searchable page and shows how old every notice is to readers.")


def make_mixed(by):
    return [
        good(**cite(by, ("paper", "repository", "dataset"))),
        good("Invented source project for leaf scanning", **OTHER, evidence_ids=["EV-doesnotexist", by["paper"][0]],
             evidence_quotes=[{"evidence_id": by["paper"][0], "quote": QUOTE}]),
        good("First-ever perfect leaf disease detector", **cite(by), **{**OTHER, "problem": "Pharmacies lose track of expiring stock because shelf records are written by hand on loose paper slips every single week."}, short_description="The first-ever detector, a breakthrough for crop leaf disease detection."),
        good("Leaf disease app with a made-up quote", **{**OTHER, "problem": "Hostel managers cannot see which rooms use the most electricity because meter readings are noted on paper once each month.", "proposed_solution": "A dashboard that records readings and flags unusual days for hostel staff to inspect after every weekend period."}, evidence_ids=[by["paper"][0], by["repository"][0]],
             evidence_quotes=[{"evidence_id": by["paper"][0], "quote": "this sentence is not in the source"}]),
        good("Explainable on-device scam warning for code-mixed messages", **cite(by)),
    ]


def test_valid_proposals_publish_and_failures_are_logged_with_reasons(repo, monkeypatch):
    prepare(repo, monkeypatch)
    before = curated_snapshot()
    result = run(Disc(make_mixed))
    assert result["status"] == "success" and result["published"] == 1 and result["rejected"] == 3 and result["converted_to_updates"] == 1
    generated = store.load("generated")
    assert len(generated) == 1
    g = generated[0]
    assert g["origin"] == "ai-generated" and g["publication_status"] == "published" and g["validation_status"] == "passed"
    assert g["id"].startswith("IDEA-ai-") and g["created_at"] and g["discovery"]["run_id"] == result["id"]
    assert g["novelty"]["method"] == "AI-estimated opportunity" and "not a verified claim" in g["novelty"]["reason"]
    assert set(g["discovery"]["scores"]) == set(validate.DIMENSIONS) and g["discovery"]["total"] >= 15
    assert all(s["url"].startswith("http") for s in g["discovery"]["sources"])
    storage.validate_records("idea", finder.build_ideas())
    rejected = store.load("rejected")
    assert len(rejected) == 3 and all(r["reasons"] and r["status"] == "rejected" and r["proposal"] for r in rejected)
    joined = " ".join(" ".join(r["reasons"]) for r in rejected)
    assert "sources_exist" in joined and "supported_claims" in joined and "grounded_quotes" in joined
    assert curated_snapshot() == before  # the curated projects did not change


def test_dead_source_url_blocks_publication(repo, monkeypatch):
    prepare(repo, monkeypatch)

    class Dead(DiscHttp):
        def get(self, url, params=None, **kw):
            return Response(status=404) if "github.com/test-org" in url else super().get(url, params, **kw)

    result = engine.run(Dead(), day=DAY, ai=service(Disc(lambda by: [good(**cite(by))])))
    assert result["published"] == 0 and result["rejected"] == 1
    assert "sources_available" in " ".join(store.load("rejected")[0]["reasons"])


def test_nothing_is_published_just_to_reach_the_target(repo, monkeypatch):
    prepare(repo, monkeypatch)
    result = run(Disc(lambda by: [good(**cite(by))]))
    assert result["published"] == 1 and len(store.load("generated")) == 1  # target is 5, only 1 qualified


def test_every_dimension_is_scored_and_low_scores_are_rejected():
    by = {"E1": {"id": "E1", "kind": "paper", "title": "t", "summary": "s", "url": "https://x.org", "source": "x"}}
    result = validate.check(good(evidence_ids=["E1"], evidence_quotes=[{"evidence_id": "E1", "quote": "s"}]), by, engine.config())
    assert not result["passed"] and "minimum_evidence" in " ".join(result["reasons"])
    assert set(result["scores"]) == set(validate.DIMENSIONS)


# ---- duplicates, updates, preservation -------------------------------------------------------------------------------

def test_duplicate_of_existing_project_becomes_an_update_not_a_new_project(repo, monkeypatch):
    prepare(repo, monkeypatch)
    dup = lambda by: [good("Explainable on-device scam warning for code-mixed messages", **cite(by))]
    result = run(Disc(dup))
    assert result["published"] == 0 and result["converted_to_updates"] == 1
    ups = [u for u in store.load("updates") if u["origin"] == "ai-suggested"]
    assert ups and ups[0]["idea_id"] == "IDEA-phishing" and ups[0]["source"]["url"].startswith("http")
    assert not store.load("generated")


def test_rule_matched_updates_keep_original_content_and_history(repo, monkeypatch):
    prepare(repo, monkeypatch)
    before = curated_snapshot()
    run(Disc())
    ups = [u for u in store.load("updates") if u["idea_id"] == "IDEA-crop-advisory"]
    assert ups and all(u["date"] == DAY and u["created_at"] and u["source"]["url"] and u["reason"] for u in ups)
    assert {"repository", "dataset", "technology"} & {u["kind"] for u in ups}
    after = {i["id"]: i for i in finder.build_ideas()}
    assert after["IDEA-crop-advisory"]["updates"] and after["IDEA-crop-advisory"]["last_update"] == DAY
    assert curated_snapshot() == before  # original text is untouched; updates live in a separate field
    storage.validate_records("update", store.load("updates"))


def test_ai_suggested_updates_need_a_grounded_quote(repo, monkeypatch):
    prepare(repo, monkeypatch)

    def updates(by, prompt):
        p = by["paper"][0]
        return [{"idea_id": "IDEA-crop-advisory", "kind": "limitation", "text": "Offline use is not covered in recent work.", "evidence_id": p, "quote": QUOTE},
                {"idea_id": "IDEA-crop-advisory", "kind": "application", "text": "Unsupported idea.", "evidence_id": p, "quote": "not in the paper"},
                {"idea_id": "IDEA-crop-advisory", "kind": "improvement", "text": "This is a breakthrough.", "evidence_id": p, "quote": QUOTE}]

    run(Disc(lambda by: [], updates))
    texts = [u["text"] for u in store.load("updates") if u["origin"] == "ai-suggested"]
    assert texts == ["Offline use is not covered in recent work."]


def test_curated_projects_are_preserved_and_baseline_matches():
    edited = engine.check_curated()
    assert edited == []  # all 30 curated fingerprints equal the baseline taken before discovery existed
    base = json.loads((ROOT / "data/discovery/curated_baseline.json").read_text())
    assert base["count"] == 30 and len(finder.build_ideas(ROOT)) >= 30


def test_pipeline_never_writes_to_config(repo, monkeypatch):
    prepare(repo, monkeypatch)
    digest = lambda: [hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted((ROOT / "config").glob("*.json"))]
    before = digest()
    run(Disc(lambda by: [good(**cite(by))]))
    assert digest() == before


def test_missing_curated_project_stops_the_run(repo, monkeypatch):
    prepare(repo, monkeypatch)
    monkeypatch.setattr(engine, "curated_fingerprints", lambda: {"IDEA-crop-advisory": "x"})
    result = run(Disc())
    assert result["status"] == "failed" and "missing" in " ".join(result["errors"])


# ---- AI failures --------------------------------------------------------------------------------------------------

def test_invalid_model_output_publishes_nothing_and_keeps_evidence(repo, monkeypatch):
    prepare(repo, monkeypatch)
    result = run(Disc(bad=True))
    assert result["status"] == "partial" and result["ai"] == "invalid response" and result["published"] == 0
    assert store.load("evidence") and not store.load("generated")


@pytest.mark.parametrize("code", [429, 503, 403])
def test_api_failures_and_quota_pause_ai_without_losing_the_run(repo, monkeypatch, code):
    prepare(repo, monkeypatch)
    result = run(Disc(errors=[code] * 5))
    assert result["status"] == "partial" and result["ai"].startswith("paused") and result["published"] == 0
    assert store.load("evidence") and store.load("status")["last_attempt"]
    assert "last_success" not in store.load("status")  # a paused run is not recorded as a success


def test_ai_disabled_still_collects_and_updates(repo, monkeypatch):
    prepare(repo, monkeypatch)
    result = engine.run(DiscHttp(), day=DAY, ai=test_ai.AIService(test_ai.config.load({}), sleep=lambda s: None, day=DAY))
    assert result["status"] == "partial" and "paused" in result["ai"] and result["updates"] > 0


# ---- idempotency, atomic writes, recovery ---------------------------------------------------------------------------

def test_second_run_on_the_same_day_is_skipped_and_forced_rerun_adds_no_duplicates(repo, monkeypatch):
    prepare(repo, monkeypatch)
    maker = lambda by: [good(**cite(by))]
    first = run(Disc(maker))
    assert first["status"] == "success" and store.load("status")["last_success_date"] == DAY
    assert run(Disc(maker))["status"] == "skipped"
    again = run(Disc(maker), force=True)
    assert again["published"] == 0 and len(store.load("generated")) == 1
    ids = [u["id"] for u in store.load("updates")]
    assert len(ids) == len(set(ids))


def test_dry_run_writes_nothing(repo, monkeypatch):
    prepare(repo, monkeypatch)
    result = run(Disc(lambda by: [good(**cite(by))]), dry_run=True)
    assert result["published"] == 1 and result["preview"]
    assert not any((repo / "data/discovery").glob("*.json"))


def test_failed_run_leaves_the_catalogue_untouched_and_records_the_failure(repo, monkeypatch):
    prepare(repo, monkeypatch)
    run(Disc(lambda by: [good(**cite(by))]))
    snapshot = {n: json.dumps(store.load(n), sort_keys=True) for n in ("generated", "updates", "rejected", "evidence")}
    monkeypatch.setattr(collectors, "collect", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("boom")))
    result = engine.run(DiscHttp(), day=DAY, ai=service(Disc()), force=True)
    assert result["status"] == "failed"
    assert {n: json.dumps(store.load(n), sort_keys=True) for n in snapshot} == snapshot
    assert store.load("runs")[-1]["status"] == "failed" and store.load("status")["last_status"] == "failed"
    assert store.load("status")["last_success_date"] == DAY  # an earlier success is not erased


def test_commit_is_all_or_nothing(repo, monkeypatch):
    store.commit({"generated": [], "updates": [], "evidence": [{"id": "A"}]})
    real = os.replace
    calls = []

    def flaky(src, dst):
        calls.append(dst)
        if len(calls) == 2:
            raise OSError("disk full")
        return real(src, dst)

    monkeypatch.setattr(os, "replace", flaky)
    with pytest.raises(OSError):
        store.commit({"evidence": [{"id": "A"}, {"id": "B"}], "status": {"x": 1}})
    monkeypatch.setattr(os, "replace", real)
    assert store.load("evidence") == [{"id": "A"}] and store.load("status") == {}
    assert not list((repo / "data/discovery").glob("*.tmp"))


def test_corrupt_file_is_restored_from_backup_and_double_corruption_stops(repo):
    store.commit({"generated": [{"id": "IDEA-ai-1"}]})
    store.commit({"generated": [{"id": "IDEA-ai-1"}, {"id": "IDEA-ai-2"}]})
    p = store.path("generated")
    p.write_text("{broken")
    assert [g["id"] for g in store.load("generated")] == ["IDEA-ai-1"]  # recovered from the previous generation
    p.write_text("{broken")
    p.with_name(p.name + ".bak").write_text("{also broken")
    with pytest.raises(store.StoreError):
        store.load("generated")


def test_history_cannot_shrink(repo):
    store.commit({"updates": [{"id": "UPD-1"}, {"id": "UPD-2"}]})
    with pytest.raises(store.StoreError):
        store.commit({"updates": [{"id": "UPD-1"}]})
    assert len(store.load("updates")) == 2


# ---- public data and site -------------------------------------------------------------------------------------------

def test_public_view_has_counts_only(repo, monkeypatch):
    prepare(repo, monkeypatch)
    run(Disc(make_mixed))
    data = json.dumps(public.build(DAY))
    assert '"rejected"' in data and "reasons" not in data and "proposal" not in data and "Traceback" not in data
    assert re.search(r"gemini|api key|quota|token", data, re.I) is None


def test_vocabulary_matches_the_frontend():
    # cwd=ROOT and a relative require: no absolute (possibly non-ASCII, backslashed) path is ever embedded in the JavaScript
    out = subprocess.run(["node", "-e", "const F=require('./frontend/js/finder-core.js');console.log(JSON.stringify(F.OPTIONS))"],
                         cwd=ROOT, capture_output=True, text=True, encoding="utf-8", check=True).stdout
    options, vocab = json.loads(out), engine.config()["vocab"]
    assert all(options[k] == vocab[k] for k in vocab)
    schema = json.loads((ROOT / "schemas/ai/discovery.schema.json").read_text())
    item = schema["properties"]["proposals"]["items"]["properties"]
    assert item["domain"]["enum"] == vocab["domain"] and item["skills"]["items"]["enum"] == vocab["skill"]


def test_public_site_contains_published_projects_but_no_rejected_or_internal_data(repo, monkeypatch, tmp_path):
    import build_site
    prepare(repo, monkeypatch)
    run(Disc(make_mixed))
    out = tmp_path / "site"
    build_site.build(out)
    ideas = json.loads((out / "data/ideas/ideas.json").read_text())
    assert [i["origin"] for i in ideas].count("ai-generated") == 1 and len(ideas) >= 31
    assert not list(out.rglob("rejected*")) and not list(out.rglob("*.bak"))
    blob = "".join(p.read_text(errors="ignore") for p in (out / "data/discovery").glob("*.json"))
    assert "REJ-" not in blob and "reasons" not in blob


def test_frontend_origin_filter_and_updated_sort():
    out = subprocess.run(["node", "-e", f"""const F=require('./frontend/js/finder-core.js');
      const mk=(id,o,u)=>({{id,origin:o,last_update:u,added:'2026-01-01',updated:'2026-01-01',title:id,problem:'p',featured:false,evidence:{{papers:0}},difficulty:'Beginner',domains:['Data Science'],technologies:[],skills:[],categories:['x'],individual_ok:true,months:[1,3],budget:'Free / Open Source',why:'',summary:'',solution:'',stack:[],modules:[],existing_approaches:[],users:[],cost_estimate:'',complexity:'Low'}});
      const d=[mk('a','curated',''),mk('b','ai-generated','2026-02-01'),mk('c','curated','2026-03-01')];
      console.log(JSON.stringify({{ai:F.filterIdeas(d,{{origin:'AI-discovered'}}).map(i=>i.id),cur:F.filterIdeas(d,{{origin:'Curated'}}).map(i=>i.id),
        upd:F.sortIdeas(d,'updated').map(i=>i.id)}}))"""], cwd=ROOT, capture_output=True, text=True, encoding="utf-8", check=True).stdout
    r = json.loads(out)
    assert r == {"ai": ["b"], "cur": ["a", "c"], "upd": ["c", "b", "a"]}


def test_discovery_switch_and_separate_daily_request_allowance(repo, monkeypatch):
    prepare(repo, monkeypatch)
    monkeypatch.setenv("DISCOVERY_ENABLED", "false")
    assert run(Disc())["status"] == "disabled" and not list((repo / "data/discovery").glob("*.json"))
    monkeypatch.delenv("DISCOVERY_ENABLED")
    monkeypatch.setenv("DISCOVERY_MAX_REQUESTS_PER_DAY", "1")
    provider = Disc(lambda by: [good(**cite(by))])
    first = run(provider)
    assert first["published"] == 1 and provider.calls == 1
    assert store.load("status")["requests"] == {"date": DAY, "count": 1, "daily_limit": 1}
    second = engine.run(DiscHttp(), day=DAY, ai=service(provider), force=True)
    assert provider.calls == 1 and second["ai"].startswith("paused")  # the discovery allowance is used up


def test_api_key_never_reaches_stored_or_public_data(repo, monkeypatch):
    secret = "AI" + "zaSyTESTSECRET0000000000000000000000"  # fake
    monkeypatch.setenv("GEMINI_API_KEY", secret)
    prepare(repo, monkeypatch)
    run(Disc(make_mixed))
    blob = " ".join(p.read_text(errors="ignore") for p in (repo / "data").rglob("*") if p.is_file())
    assert secret not in blob and "AIza" not in blob
    assert secret not in json.dumps(public.build(DAY))
