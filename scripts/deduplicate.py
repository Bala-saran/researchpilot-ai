#!/usr/bin/env python3
"""Report likely duplicate papers and projects in stored data. Read-only: history is not deleted."""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from agents import storage
from agents.common import jaccard
from agents.literature_agent import DuplicateIndex
from agents.quality_agent import fingerprint

def find():
    state, index, pairs = storage.load(), DuplicateIndex(), []
    for paper in state["papers"]:
        match = index.find(paper)
        if match:
            pairs.append((match["id"], paper["id"]))
        else:
            index.add(paper)
    projects = state["projects"]
    pairs += [(a["id"], b["id"]) for i, a in enumerate(projects) for b in projects[i + 1:]
              if jaccard(fingerprint(a), fingerprint(b)) >= 0.75]
    return pairs

if __name__ == "__main__":
    found = find()
    print("\n".join(f"possible duplicate: {a} ~ {b}" for a, b in found) or "No duplicates found.")
