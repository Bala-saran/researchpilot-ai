#!/usr/bin/env python3
"""Blocking production gate run on the BUILT website (never skipped, independent of the test suite).

  python scripts/verify_site.py SITE_DIR

Fails (exit 1, one line per problem) when the output is not safe or complete to publish:
required files missing or unparsable, curated catalogue changed, private files or secret-looking text in public output,
or an invalid freshness file.
"""
import json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))   # the repository root always wins, whatever the working directory or PYTHONPATH
for _name in [m for m in sys.modules if m == "agents" or m.startswith("agents.")]:
    _file = getattr(sys.modules[_name], "__file__", None) or ""
    if not str(Path(_file).resolve()).startswith(str(ROOT)):    # a foreign package called "agents" must not shadow ours
        del sys.modules[_name]


def load_engine():
    """Import the curated-baseline checker. A failure is reported as a verification problem, never skipped."""
    try:
        from agents.discovery import engine
        return engine
    except ImportError as exc:
        import agents
        here = ROOT / "agents" / "discovery"
        raise RuntimeError(f"cannot import agents.discovery ({exc}); expected {here} (directory present: {here.is_dir()}, "
                           f"__init__.py present: {(here / '__init__.py').is_file()}); 'agents' resolved to "
                           f"{getattr(agents, '__file__', None) or list(getattr(agents, '__path__', []))}. "
                           f"The checkout is incomplete (is agents/discovery committed?) or another package shadows it") from exc

SECRETS = re.compile(r"AIza[0-9A-Za-z_-]{30,}|ghp_[0-9A-Za-z]{30,}|github_pat_\w{20,}|x-goog-api-key|GEMINI_API_KEY|AI_ENABLED|prompt_version|input_tokens|output_tokens", re.I)
PRIVATE = ("data/usage", "data/source-health", "data/analyses/cache.json", "data/discovery/rejected.json", "data/discovery/status.json",
           "schemas", "config", "agents", "worker")
REQUIRED = ("index.html", "data/ideas/ideas.json", "data/papers/papers.json", "data/metadata/last_updated.json",
            "data/metadata/freshness.json", "data/discovery/public.json", "frontend/js/app.js")
STATES = {"awaiting", "current", "failed"}


def problems(site):
    site, out = Path(site), []
    for rel in REQUIRED:
        if not (site / rel).is_file():
            out.append(f"missing {rel}")
    data = {}
    for rel in REQUIRED:
        if rel.endswith(".json") and (site / rel).is_file():
            try:
                data[rel] = json.loads((site / rel).read_text(encoding="utf-8"))
            except ValueError:
                out.append(f"unparsable {rel}")
    for rel in PRIVATE:
        if (site / rel).exists():
            out.append(f"private path published: {rel}")
    fr = data.get("data/metadata/freshness.json")
    if fr is not None and (fr.get("state") not in STATES or not fr.get("site_built_at")):
        out.append("freshness.json invalid")
    ideas = data.get("data/ideas/ideas.json")
    if isinstance(ideas, list):
        try:
            engine = load_engine()
        except RuntimeError as exc:
            return out + [str(exc)]
        drift = engine.check_curated()
        if drift:
            out.append(f"curated projects changed since baseline: {sorted(drift)[:3]}")
        base = json.loads((ROOT / "data/discovery/curated_baseline.json").read_text(encoding="utf-8"))
        have = {i["id"] for i in ideas if i.get("origin", "curated") == "curated"}
        want = {k if k.startswith("IDEA-") else "IDEA-" + k for k in base["ids"]}
        if not want <= have:
            out.append(f"curated projects missing from site: {sorted(want - have)[:3]}")
        if any(i.get("origin") in ("on-demand", "community") for i in ideas):
            out.append("generated ideas found in the static catalogue (community projects live in the Worker store, not in the built site)")
    elif "data/ideas/ideas.json" in data:
        out.append("ideas.json is not a list")
    for p in site.rglob("*"):
        if p.is_file() and p.suffix.lower() not in (".pdf", ".png", ".ico", ".woff2"):
            m = SECRETS.search(p.read_text(encoding="utf-8", errors="ignore"))
            if m:
                out.append(f"secret-looking text in {p.relative_to(site)}")
    return out


if __name__ == "__main__":
    found = problems(sys.argv[1])
    for line in found:
        print("VERIFY FAILED:", line)
    print("Site verified" if not found else f"{len(found)} problem(s)")
    sys.exit(1 if found else 0)
