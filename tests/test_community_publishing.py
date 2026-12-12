"""Community publishing tests. UNIT tests of the frontend adapter, static-site safety and backup script. MOCKED only: no live Gemini, Cloudflare or web.
The Worker side (concurrency, failed storage, duplicates, caps, restore) is in worker/test/publish.test.mjs."""
import json
import re
import shutil
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT), str(ROOT / "scripts")]
node = pytest.mark.skipif(not shutil.which("node"), reason="Node.js not installed")

RECORD_JS = """
import { toRecord } from './worker/src/publish.js';
import { idea } from './worker/test/fixtures.mjs';
const { evidence_ids, ...x } = idea();
const refs = [{ id: 'P1', kind: 'paper', title: 'Leaf paper', url: 'https://doi.org/10.1/a', source: 'OpenAlex', year: 2025, reachable: true }, { id: 'D1', kind: 'dataset', title: 'Leaf images', url: 'https://zenodo.org/records/1', source: 'Zenodo', year: null }];
const mk = async (over, n) => toRecord({ idea: { ...idea(over), evidence_ids }, references: refs, score: 88, components: {}, now: `2026-12-${n}T10:00:00.000Z` });
console.log(JSON.stringify([await mk({}, '10'), await mk({ title: 'Phishing tutor', domain: 'Cybersecurity' }, '09')]));
"""


def records():
    out = subprocess.run(["node", "--input-type=module", "-e", RECORD_JS], cwd=ROOT, capture_output=True, text=True, encoding="utf-8", check=True)
    return json.loads(out.stdout)


def finder(script, data):
    code = "const F=require('./frontend/js/finder-core.js');const d=JSON.parse(require('fs').readFileSync(0));" + script
    out = subprocess.run(["node", "-e", code], cwd=ROOT, input=json.dumps(data), capture_output=True, text=True, encoding="utf-8", check=True)
    return json.loads(out.stdout)


@node
def test_community_record_becomes_a_complete_explorer_project():
    recs = records()
    res = finder("""const rows=d.map(F.communityToIdea);
      const f=F.filterIdeas(rows,{origin:'Community'}).length, none=F.filterIdeas(rows,{origin:'Curated'}).length;
      const plan=F.planSections(rows[0]).length, rel=F.related(rows,rows[0]).length, found=F.searchIdeas(rows,'crop leaf').length;
      console.log(JSON.stringify({ids:rows.map(r=>r.id),origin:rows[0].origin,f,none,plan,found,refs:rows[0].references.length,papers:rows[0].evidence.papers,added:rows.map(r=>r.added),sorted:F.sortIdeas(rows,'recent').map(r=>r.added)}))""", recs)
    assert res["origin"] == "community" and res["f"] == 2 and res["none"] == 0 and res["plan"] >= 10 and res["found"] == 1
    assert res["refs"] == 2 and res["papers"] == 1 and res["sorted"] == ["2026-12-10", "2026-12-09"]
    assert all(re.match(r"^COM-[0-9a-f]{12}$", i) for i in res["ids"])


@node
def test_adapter_rejects_malformed_records_and_unsafe_links():
    good = records()[0]
    bad_url = json.loads(json.dumps(good))
    bad_url["references"][0]["url"] = "javascript:alert(1)"
    bad_url["references"][1]["url"] = "http://insecure.example/x"
    res = finder("""const out=[F.communityToIdea(d.a),F.communityToIdea(d.b),F.communityToIdea(null),F.communityToIdea({id:'x'}),F.communityToIdea({...d.a,id:'COM-ZZZ'})];
      console.log(JSON.stringify({ok:!!out[0],refs:out[0].references.length,rest:out.slice(2).map(Boolean)}))""", {"a": good, "b": bad_url})
    assert res == {"ok": True, "refs": 2, "rest": [False, False, False]}
    unsafe = finder("console.log(JSON.stringify(F.communityToIdea(d).references))", bad_url)
    assert unsafe == []                                    # unsafe or non-https links are never rendered


@node
def test_publication_statuses_are_separate_and_unknown_values_are_not_trusted():
    res = finder("""console.log(JSON.stringify(d.map(p=>F.normalizePublication(p).status)))""",
                 [{"status": "published"}, {"status": "duplicate"}, {"status": "failed_to_publish"}, {"status": "validated"}, {"status": "generated"}, {"status": "weird"}, None])
    assert res == ["published", "duplicate", "failed_to_publish", "validated", "generated", "generated", "generated"]
    # "published" without a valid project record never counts as published content
    only = finder("console.log(JSON.stringify(F.normalizePublication(d).project))", {"status": "published", "project": {"id": "nope"}})
    assert only is None


@node
def test_counts_come_from_the_merged_repository_not_a_constant():
    recs = records()
    res = finder("""const base=[{origin:'curated',added:'2026-12-01'},{origin:'ai-generated',added:'2026-12-02'}];
      const rows=d.map(F.communityToIdea); const all=[...base,...rows];
      const by=o=>all.filter(i=>i.origin===o).length; console.log(JSON.stringify({total:all.length,curated:by('curated'),daily:by('ai-generated'),community:by('community')}))""", recs)
    assert res == {"total": 4, "curated": 1, "daily": 1, "community": 2}


def test_static_site_check_rejects_community_entries(tmp_path):
    import verify_site
    site = tmp_path / "site"
    subprocess.run([sys.executable, "scripts/build_site.py", str(site)], cwd=ROOT, check=True, capture_output=True)
    assert verify_site.problems(str(site)) == []
    f = site / "data/ideas/ideas.json"
    rows = json.loads(f.read_text(encoding="utf-8"))
    rows.append({**rows[0], "id": "COM-aaaaaaaaaaaa", "origin": "community"})
    f.write_text(json.dumps(rows), encoding="utf-8")
    assert any("static catalogue" in p for p in verify_site.problems(str(site)))


def test_curated_projects_are_untouched_by_this_feature():
    base = json.loads((ROOT / "data/discovery/curated_baseline.json").read_text(encoding="utf-8"))
    assert len(base["ids"]) == 30
    assert len(json.loads((ROOT / "config/ideas.json").read_text(encoding="utf-8"))) == 30


def test_wrangler_declares_the_registry_and_keeps_existing_values():
    toml = (ROOT / "worker/wrangler.toml").read_text(encoding="utf-8")
    code = re.sub(r"#.*", "", toml)
    assert 'name = "REGISTRY"' in code and 'class_name = "ProjectRegistry"' in code and 'new_sqlite_classes = ["ProjectRegistry"]' in code
    assert 'id = "b30108d53fa747ac9380f8cd38faf35f"' in code and 'binding = "GEN_KV"' in code     # existing KV id preserved
    assert "ADMIN_TOKEN" not in code and "GEMINI_API_KEY" not in code                                # secrets are never in the file
    assert json.loads((ROOT / "config/generator.json").read_text(encoding="utf-8"))["endpoint"].startswith("https://researchpilot-generator.")


def test_publishing_config_is_synced_to_the_worker():
    assert subprocess.run([sys.executable, "scripts/sync_worker.py", "--check"], cwd=ROOT).returncode == 0
    cfg = json.loads((ROOT / "config/generator.json").read_text(encoding="utf-8"))["publishing"]
    assert 0 < cfg["min_score"] <= 100 and cfg["min_references"] >= 1 and cfg["max_per_day"] >= 1 and cfg["max_total"] >= cfg["max_per_day"]


def test_backup_script_downloads_and_validates_the_public_list(tmp_path):
    import backup_community
    rec = {"id": "COM-0123456789ab", "idea": {"title": "t"}}
    payload = {"ok": True, "count": 1, "projects": [rec]}

    class H(BaseHTTPRequestHandler):
        def do_GET(self):
            body = json.dumps(self.server.payload).encode()
            self.send_response(200); self.send_header("content-type", "application/json"); self.end_headers(); self.wfile.write(body)
        def log_message(self, *a):
            pass
    srv = HTTPServer(("127.0.0.1", 0), H); srv.payload = payload
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        url = f"http://127.0.0.1:{srv.server_port}/generate"
        out = tmp_path / "b.json"
        backup_community.main(["--endpoint", url, "--out", str(out)])
        saved = json.loads(out.read_text(encoding="utf-8"))
        assert saved["count"] == 1 and saved["projects"] == [rec]
        srv.payload = {"ok": True, "count": 2, "projects": [rec]}          # count mismatch is refused
        with pytest.raises(ValueError):
            backup_community.fetch(url)
        srv.payload = {"ok": True, "count": 1, "projects": [{"id": "bad"}]}
        with pytest.raises(ValueError):
            backup_community.fetch(url)
    finally:
        srv.shutdown()
    with pytest.raises(ValueError):
        backup_community.projects_url("http://evil.example/generate")


def test_frontend_never_writes_untrusted_text_as_html():
    for f in (ROOT / "frontend/js").glob("*.js"):
        assert "innerHTML" not in f.read_text(encoding="utf-8") and "insertAdjacentHTML" not in f.read_text(encoding="utf-8"), f.name
    assert "document.write" not in (ROOT / "frontend/js/generator.js").read_text(encoding="utf-8")


def test_publishing_is_off_unless_the_operator_turns_it_on():
    code = re.sub(r"#.*", "", (ROOT / "worker/wrangler.toml").read_text(encoding="utf-8"))
    assert "PUBLISH_ENABLED" not in code          # shipping config never forces it on; the KV key "ctl:publish" must be "on" (fail closed)
    index = (ROOT / "worker/src/index.js").read_text(encoding="utf-8")
    assert '"ctl:publish"' in index and '=== "on"' in index


@node
@pytest.mark.skipif(not shutil.which("node"), reason="Node.js not installed")
def test_browser_smoke_test_with_mocked_worker(tmp_path):
    site = tmp_path / "site"
    subprocess.run([sys.executable, "scripts/build_site.py", str(site)], cwd=ROOT, check=True, capture_output=True)
    run = subprocess.run(["node", "tests/e2e/community_smoke.mjs", str(site)], cwd=ROOT, capture_output=True, text=True, encoding="utf-8", timeout=280)
    if run.returncode == 77:
        pytest.skip("Playwright/Chromium not installed; the browser smoke test was NOT run")
    assert run.returncode == 0, run.stdout[-2500:] + run.stderr[-800:]
    assert "FAIL" not in run.stdout and re.search(r"(\d+)/\1 checks passed", run.stdout)
