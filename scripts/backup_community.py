#!/usr/bin/env python3
"""Download the public list of community projects to a dated JSON file (no secret needed: the data is public).
Usage: python scripts/backup_community.py [--out FILE] [--endpoint URL]
Restore: POST the file to the Worker's /admin/import with the ADMIN_TOKEN bearer token (see docs/COMMUNITY_PUBLISHING.md)."""
import argparse, json, re, sys, urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ID = re.compile(r"^COM-[0-9a-f]{12}$")


def projects_url(endpoint):
    if not endpoint.startswith("https://") and not endpoint.startswith("http://127.0.0.1"):
        raise ValueError("endpoint must be an https URL")
    return re.sub(r"/generate$", "/projects", endpoint)


def fetch(endpoint, timeout=20):
    with urllib.request.urlopen(urllib.request.Request(projects_url(endpoint), headers={"accept": "application/json"}), timeout=timeout) as r:
        body = json.loads(r.read().decode("utf-8"))
    if body.get("ok") is not True or not isinstance(body.get("projects"), list):
        raise ValueError("unexpected response from the Worker")
    rows = [p for p in body["projects"] if isinstance(p, dict) and ID.match(str(p.get("id", "")))]
    if len(rows) != len(body["projects"]):
        raise ValueError("response contains records that are not valid community projects")
    if body.get("count") != len(rows):
        raise ValueError("count does not match the number of records")
    return rows


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--endpoint", default=json.loads((ROOT / "config/generator.json").read_text(encoding="utf-8"))["endpoint"])
    ap.add_argument("--out", default=f"community-backup-{datetime.now(timezone.utc):%Y-%m-%d}.json")
    a = ap.parse_args(argv)
    rows = fetch(a.endpoint)
    Path(a.out).write_text(json.dumps({"saved": datetime.now(timezone.utc).isoformat(), "count": len(rows), "projects": rows}, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"saved {len(rows)} community projects to {a.out}")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # no traceback noise, never prints secrets (there are none involved)
        print(f"backup failed: {exc}", file=sys.stderr)
        sys.exit(1)
