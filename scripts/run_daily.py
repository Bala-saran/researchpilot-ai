#!/usr/bin/env python3
"""Run the daily research cycle. Exit code 1 when no source could be reached."""
import argparse, json, logging, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from agents.orchestrator import run_daily

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--topics", nargs="*", help="topic ids from config/topics.json")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    result = run_daily(only_topics=args.topics)
    print(json.dumps(result, indent=1))
    sys.exit(1 if result["status"] == "failed" else 0)
