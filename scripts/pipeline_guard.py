#!/usr/bin/env python3
"""Decisions the daily workflow makes before spending time or quota. Read-only: it never writes data.

  python scripts/pipeline_guard.py should-run     -> prints run=, research=, discovery= (true|false)
  python scripts/pipeline_guard.py site-stale URL -> prints stale=true|false (is the live site older than the committed data?)

This is NOT the lock. Mutual exclusion comes from the workflow's `concurrency: research-data` group (cancel-in-progress false):
GitHub starts a queued run only after the running one has finished, and that run then checks out the commit the first run pushed,
so this guard reads the first run's result. The guard only decides whether the work is still needed.
Manual runs always run (research and discovery), because a person asked for them.
"""
import json, os, sys, urllib.request
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from agents.common import read_json, repo_root, today_ist

DONE = ("success", "partial")


def research_needed(runs, event, day):
    """Scheduled runs skip an IST day whose research already completed; a failed day is retried."""
    return event != "schedule" or not any(r.get("date") == day and r.get("status") in DONE for r in runs)


def discovery_needed(disc_runs, event, day, enabled=True):
    """Discovery is judged separately, so a failed discovery step is retried by a later run without repeating research."""
    if not enabled:
        return False
    return event != "schedule" or not any(r.get("date") == day and r.get("status") in DONE for r in disc_runs)


def plan(runs, disc_runs, event, day, discovery_enabled=True):
    research, discovery = research_needed(runs, event, day), discovery_needed(disc_runs, event, day, discovery_enabled)
    return {"run": research or discovery, "research": research, "discovery": discovery}


should_run = research_needed  # kept name used by earlier tests


def site_is_stale(runs, live):
    """True when the live site is missing/unreadable or was built before the newest committed run finished."""
    latest = max((r.get("finished_at", "") for r in runs), default="")
    if not latest:
        return False
    built = live.get("site_built_at", "") if isinstance(live, dict) else ""
    return not built or built < latest


def fetch_json(url, timeout=20):
    try:
        with urllib.request.urlopen(url, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8"))
    except Exception:
        return None


def main(argv):
    root = repo_root()
    runs = read_json(root / "data/metadata/runs.json", [])
    disc = read_json(root / "data/discovery/runs.json", [])
    if argv[0] == "should-run":
        p = plan(runs, disc, os.environ.get("EVENT_NAME", ""), today_ist(), os.environ.get("DISCOVERY_ENABLED", "") != "false")
        for k, v in p.items():
            print(f"{k}={'true' if v else 'false'}")
    elif argv[0] == "site-stale":
        print(f"stale={'true' if site_is_stale(runs + disc, fetch_json(argv[1].rstrip('/') + '/data/metadata/freshness.json')) else 'false'}")
    else:
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:] or ["?"]))
