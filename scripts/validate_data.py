#!/usr/bin/env python3
"""Validate every JSON file, record schema, unique ids and cross-references."""
import json, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from agents import storage
from agents.common import repo_root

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
    except (ValueError, KeyError) as exc:
        print(f"INVALID: {exc}", file=sys.stderr)
        return 1
    print("Valid:", ", ".join(f"{len(state[k])} {k}" for k in storage.SCHEMAS))
    return 0

if __name__ == "__main__":
    sys.exit(main())
