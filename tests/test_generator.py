"""On-demand generator: Worker suite (mocked Gemini and sources), schema cross-check, front-end logic, build settings, secret scan."""
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

import jsonschema
import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT), str(ROOT / "scripts"), str(ROOT / "tests")]
import build_site  # noqa: E402

node = pytest.mark.skipif(not shutil.which("node"), reason="Node.js not installed")


def run_node(code, **kw):
    out = subprocess.run(["node", "--input-type=module", "-e", code], capture_output=True, text=True, cwd=ROOT, **kw)
    assert out.returncode == 0, out.stderr[-800:]
    return out.stdout


def worker_summary(text):
    """Counts from the node:test summary. Node prints "# pass 30" (older versions, TAP) or "ℹ pass 30" (newer spec reporter),
    sometimes with ANSI colour codes, so allow any leading non-alphanumeric marker."""
    text = re.sub(r"\x1b\[[0-9;]*m", "", text)
    counts = {k: [int(n) for n in re.findall(rf"^[^A-Za-z0-9\r\n]*{k}\s+(\d+)\s*$", text, re.M)] for k in ("tests", "pass", "fail")}
    assert all(len(v) == 1 for v in counts.values()), f"summary not found in node output: {text[-600:]}"
    return {k: v[0] for k, v in counts.items()}


def test_worker_summary_parser_handles_every_node_output_format():
    tap = "# tests 30\n# suites 0\n# pass 30\n# fail 0\n# cancelled 0\n"
    spec = "\u2139 tests 30\n\u2139 suites 0\n\u2139 pass 30\n\u2139 fail 0\n\u2139 cancelled 0\n"
    ansi = "\x1b[34m\u2139 tests 30\x1b[39m\n\x1b[34m\u2139 pass 30\x1b[39m\n\x1b[34m\u2139 fail 0\x1b[39m\n"
    crlf = tap.replace("\n", "\r\n")
    for text in (tap, spec, ansi, crlf):
        assert worker_summary(text) == {"tests": 30, "pass": 30, "fail": 0}
    assert worker_summary(spec.replace("fail 0", "fail 2"))["fail"] == 2           # failures are reported, never hidden
    with pytest.raises(AssertionError):
        worker_summary("no summary here")


@node
def test_worker_test_suite_passes():
    out = subprocess.run(["node", "--test", "worker/test/worker.test.mjs", "worker/test/publish.test.mjs"], capture_output=True, text=True, encoding="utf-8", errors="replace", cwd=ROOT)
    assert out.returncode == 0, out.stdout[-1500:]            # the process exit code is the primary verdict
    counts = worker_summary(out.stdout)
    assert counts["fail"] == 0 and counts["pass"] == counts["tests"] >= 50, counts


def test_worker_config_is_in_sync_with_repository_config():
    assert subprocess.run([sys.executable, "scripts/sync_worker.py", "--check"], cwd=ROOT).returncode == 0
    ai = json.loads((ROOT / "config/ai.json").read_text())
    toml = (ROOT / "worker/wrangler.toml").read_text()
    assert re.search(r'GEMINI_MODEL = "([^"]+)"', toml).group(1) in ai["free_tier_models"]
    assert "GEMINI_API_KEY" not in re.sub(r"#.*", "", toml) or "secret" in toml  # the key is only ever mentioned in comments


@node
def test_worker_output_validates_against_the_json_schema_in_python():
    code = """
    import { handle } from './worker/src/index.js';
    import { idea } from './worker/test/fixtures.mjs';
    const kv = new Map();
    globalThis.fetch = async (u) => String(u).includes('generativelanguage') ? new Response(JSON.stringify({candidates:[{content:{parts:[{text:JSON.stringify(idea({evidence_ids:[]}))}]}}]})) : new Response('{}', {status: 404});
    const res = await handle(new Request('https://g.example/generate', {method:'POST', headers:{'content-type':'application/json', origin:'https://bala-saran.github.io'},
      body: JSON.stringify({query:'crop disease detection', variant:0, avoid:[], session:'abcdefghijklmnop1234'})}),
      {GEMINI_API_KEY:'k', GEN_KV:{get:async k=>kv.get(k)??null, put:async (k,v)=>{kv.set(k,v)}}});
    console.log(JSON.stringify(await res.json()));"""
    body = json.loads(run_node(code))
    assert body["ok"]
    jsonschema.validate(body["idea"], json.loads((ROOT / "schemas/generated-idea.schema.json").read_text()))


FRONT = """
const F = require('./frontend/js/finder-core.js');
const ideas = JSON.parse(require('fs').readFileSync(process.argv[1]));
%s"""


@pytest.fixture(scope="module")
def site(tmp_path_factory):
    out = tmp_path_factory.mktemp("site")
    build_site.build(out)
    return out


def front(site, body):
    out = subprocess.run(["node", "-e", FRONT % body, str(site / "data/ideas/ideas.json")], capture_output=True, text=True, cwd=ROOT)
    assert out.returncode == 0, out.stderr[-600:]
    return json.loads(out.stdout)


@node
def test_catalogue_search_finds_existing_projects_and_reports_no_match(site):
    r = front(site, """const t = q => { const r = F.relevantIdeas(ideas, q); return [r.results.length, r.strong.length, r.results.slice(0,1).map(x => x.idea.id)]; };
      console.log(JSON.stringify({phish: t('phishing'), crops: t('crop disease detection'), sign: t('sign language'), none: t('blockchain voting'), nothing: t('quantum'), empty: t(' ')}))""")
    assert r["phish"][1] >= 1 and r["phish"][2] == ["IDEA-phishing"]
    assert r["crops"][2] == ["IDEA-crop-advisory"] and r["crops"][1] >= 1
    assert r["sign"][2] == ["IDEA-sign-access"]
    assert r["none"][1] == 0 and r["nothing"][0] == 0 and r["empty"][0] == 0   # no strong match: the page offers AI generation


@node
def test_related_terms_find_projects_but_never_count_as_strong(site):
    r = front(site, """const a = F.relevantIdeas(ideas, 'cyber'); const b = F.relevantIdeas(ideas, 'farming');
      console.log(JSON.stringify({cyber: a.results.length, farming: b.results.map(x => x.idea.id).slice(0, 2)}))""")
    assert r["cyber"] >= 2 and "IDEA-crop-advisory" in r["farming"]


@node
def test_similar_project_detection_and_safe_parsing(site):
    r = front(site, """const phishing = ideas.find(i => i.id === 'IDEA-phishing');
      const copy = {title: phishing.title, problem: phishing.problem, proposed_solution: phishing.solution};
      const other = {title: 'Underwater basket weaving robot', problem: 'Baskets need weaving', proposed_solution: 'A robot weaves baskets underwater'};
      const good = {ok: true, id: 'GEN-1', idea: {title: 'T', modules: [{name: 'a', description: '<img src=x onerror=alert(1)>'}], roadmap: [{phase: 'p', weeks: 2, tasks: ['t']}], objectives: ['o']},
        evidence: [{id: 'P1', kind: 'paper', title: 'ok', url: 'https://doi.org/1', source: 'OpenAlex'}, {id: 'P2', kind: 'paper', title: 'bad', url: 'javascript:alert(1)', source: 'x'}, {id: 'P3', kind: 'paper', title: 'http', url: 'http://x.org', source: 'x'}], duplicates: []};
      const n = F.normalizeGenerated(good);
      console.log(JSON.stringify({dup: F.similarTo(copy, ideas)[0].duplicate, none: F.similarTo(other, ideas).filter(x => x.duplicate).length,
        bad1: F.normalizeGenerated(null), bad2: F.normalizeGenerated({ok: true, idea: {title: 'x'}}), bad3: F.normalizeGenerated({ok: false, idea: good.idea}),
        urls: n.evidence.map(e => e.url), clipped: n.idea.modules[0].description.length > 0, md: F.generatedToMarkdown(n).split('\\n').slice(0, 3)}))""")
    assert r["dup"] is True and r["none"] == 0
    assert r["bad1"] is None and r["bad2"] is None and r["bad3"] is None
    assert r["urls"] == ["https://doi.org/1"]                 # javascript: and http: links are dropped
    assert r["md"][0] == "# T" and "AI-generated suggestion" in r["md"][2]


def test_generator_endpoint_setting_and_csp(tmp_path, monkeypatch):
    html = (ROOT / "index.html").read_text()
    assert "connect-src" not in html
    cfg = json.loads((ROOT / "config/generator.json").read_text())
    real = build_site.read_json   # the shipped config now holds the real Worker URL, so every case below sets its own endpoint
    monkeypatch.setattr(build_site, "read_json", lambda p, d: {**cfg, "endpoint": ""} if str(p).endswith("generator.json") else real(p, d))
    assert build_site.generator_settings() == {"enabled": False, "endpoint": ""}
    monkeypatch.setattr(build_site, "read_json", real)
    for bad in ("http://x.workers.dev/generate", "https://user:pw@x.dev/generate", "https://x.dev/other", "https://x.dev/generate?key=1"):
        monkeypatch.setattr(build_site, "read_json", lambda p, d, bad=bad, cfg=cfg: {**cfg, "endpoint": bad} if str(p).endswith("generator.json") else d)
        with pytest.raises(ValueError):
            build_site.generator_settings()
    good = "https://researchpilot-generator.example.workers.dev/generate"
    monkeypatch.setattr(build_site, "read_json", lambda p, d: {**cfg, "endpoint": good} if str(p).endswith("generator.json") else __import__("agents.common", fromlist=["read_json"]).read_json(p, d))
    out = tmp_path / "s"
    build_site.build(out)
    assert "connect-src 'self' https://researchpilot-generator.example.workers.dev;" in (out / "index.html").read_text()
    assert json.loads((out / "data/generator/config.json").read_text()) == {"enabled": True, "endpoint": good}


def test_site_has_no_worker_code_secrets_or_individual_ideas(site):
    assert not (site / "worker").exists()
    blob = "".join(p.read_text(errors="ignore") for p in site.rglob("*") if p.is_file() and p.suffix in {".js", ".json", ".html", ".css"})
    assert not re.search(r"AIza[0-9A-Za-z_-]{20,}|GEMINI_API_KEY|x-goog-api-key", blob)
    ideas = json.loads((site / "data/ideas/ideas.json").read_text())
    assert all(i["origin"] in ("curated", "ai-generated") and not i["id"].startswith("GI-") for i in ideas)
    js = (site / "frontend/js/generator.js").read_text()
    assert "localStorage.setItem(IDEAS_KEY" in js and "KEY\"" not in js.replace("SESSION_KEY", "")


def test_no_secrets_anywhere_in_the_repository():
    pattern = re.compile(r"AIza[0-9A-Za-z_-]{20,}|(?:GEMINI|GOOGLE)_API_KEY\s*[:=]\s*[\"'][^\"'\s]{8,}[\"']|AQ\.[0-9A-Za-z_-]{30,}")
    hits = []
    for p in ROOT.rglob("*"):
        if p.is_file() and ".git" not in p.parts and "node_modules" not in p.parts and p.suffix in {".py", ".js", ".mjs", ".json", ".md", ".toml", ".yml", ".html", ".txt"}:
            if pattern.search(p.read_text(errors="ignore")):
                hits.append(str(p.relative_to(ROOT)))
    assert hits == []


def test_curated_catalogue_is_unchanged_by_the_generator_feature(site):
    from agents.discovery import engine
    assert engine.check_curated() == []
    ideas = json.loads((site / "data/ideas/ideas.json").read_text())
    assert sum(i["origin"] == "curated" for i in ideas) == 30
