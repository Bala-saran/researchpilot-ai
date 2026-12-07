#!/usr/bin/env python3
"""Validate every JSON file, record schema, unique ids and cross-references."""
import json, os, re, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from agents import storage
from agents.common import read_json, repo_root

SECRET = re.compile(r"AIza[0-9A-Za-z_-]{35}|AQ\.[0-9A-Za-z_-]{30,}")

def main() -> int:
    root = repo_root()
    try:
        for folder in ("data", "config", "schemas"):
            for path in root.glob(f"{folder}/**/*.json"):
                json.loads(path.read_text(encoding="utf-8"))
        state = storage.load()
        for kind in storage.SCHEMAS:
            storage.validate(kind, state[kind])
        ids = {p["id"] for p in state["papers"]}
        for rec in state["projects"] + state["gaps"]:
            missing = set(rec["references"]) - ids
            if missing:
                raise ValueError(f"{rec['id']} cites unknown papers: {sorted(missing)}")
        from agents.ai.analysis import load_analyses
        storage.validate_records("analysis", load_analyses())
        storage.validate_records("usage", read_json(root / "data/usage/usage.json", []))
        from agents.finder import build_ideas
        storage.validate_records("idea", build_ideas(root))
        from agents.discovery import store as dstore
        storage.validate_records("update", dstore.load("updates"))
        for rec in dstore.load("rejected"):
            if not rec["reasons"]:
                raise ValueError(f"rejected {rec['id']} has no recorded reason")
        for rec in dstore.load("runs"):
            if rec["status"] not in ("success", "partial", "failed"):
                raise ValueError(f"discovery run {rec['id']} has no final status")
        key = os.environ.get("GEMINI_API_KEY", "")
        for folder in ("data", "reports", "literature-reviews", "references"):
            for path in (root / folder).rglob("*"):
                if path.is_file() and path.suffix != ".pdf":
                    text = path.read_text(encoding="utf-8", errors="ignore")
                    if SECRET.search(text) or (len(key) > 8 and key in text):
                        raise ValueError(f"possible API key in {path.name}")
    except (ValueError, KeyError) as exc:
        print(f"INVALID: {exc}", file=sys.stderr)
        return 1
    print("Valid:", ", ".join(f"{len(state[k])} {k}" for k in storage.SCHEMAS))
    return 0

if __name__ == "__main__":
    sys.exit(main())
