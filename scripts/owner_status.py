#!/usr/bin/env python3
"""Owner-only summary, run in your own clone. It is not part of the website."""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from agents.common import read_json, repo_root

root = repo_root()
for run in read_json(root / "data/metadata/runs.json", [])[-5:]:
    failed = [f"{n}: {h['last_error']}" for n, h in run.get("sources", {}).items() if h["failed"]]
    print(run["date"], run["status"], "| ai:", run.get("ai", {}), "| problems:", failed + run.get("errors", []))
for u in read_json(root / "data/usage/usage.json", [])[-7:]:
    print(u["date"], u["model"], f"requests={u['requests']} failed={u['failed']} tokens={u['input_tokens']}/{u['output_tokens']} {u['limit_status']}")
print("pending analyses:", len(read_json(root / "data/usage/queue.json", {}).get("pending_paper_ids", [])))
