#!/usr/bin/env python3
"""Daily project discovery. Run after scripts/run_daily.py. Exit code 1 only when the run failed."""
import argparse, json, logging, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from agents.common import Http
from agents.discovery import engine

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true", help="collect, ask, validate and print; no discovery data is written")
    parser.add_argument("--force", action="store_true", help="run again even if today already completed")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    result = engine.run(Http(), force=args.force, dry_run=args.dry_run)
    print(json.dumps({k: v for k, v in result.items() if k != "collectors"}, indent=1))
    sys.exit(1 if result["status"] == "failed" else 0)
