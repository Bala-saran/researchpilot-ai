"""Read-only view of the published community projects (served publicly by the Worker), used so a daily proposal is never
published when it duplicates a community project. Nothing is written to the Worker; no secret is involved."""
from __future__ import annotations

import re
from urllib.parse import urlsplit

from ..common import CODE_ROOT, log, read_json

ID = re.compile(r"^COM-[0-9a-f]{12}$")


def projects_url():
    """The Worker's public list URL derived from the generator endpoint, or None when the generator is not configured."""
    endpoint = (read_json(CODE_ROOT / "config/generator.json", {}).get("endpoint") or "").strip()
    parts = urlsplit(endpoint)
    if not endpoint or parts.scheme != "https" or not parts.hostname or not parts.path.endswith("/generate"):
        return None
    return endpoint[: -len("/generate")] + "/projects"


def as_pool_item(rec):
    """A community record in the shape find_similar() compares. Malformed records are ignored."""
    idea = rec.get("idea") if isinstance(rec, dict) else None
    if not (isinstance(idea, dict) and ID.match(str(rec.get("id", ""))) and all(isinstance(idea.get(k), str) and idea[k]
                                                                                  for k in ("title", "problem", "proposed_solution"))):
        return None
    return {"id": rec["id"], "title": idea["title"], "problem": idea["problem"], "solution": idea["proposed_solution"], "community": True}


def load(http, cfg):
    """Returns {"status": "ok"|"off"|"unavailable", "items": [...]}.
    off         - check disabled, generator not configured, an older Worker without /projects (404) or no community store
    unavailable - the Worker could not be reached or answered something unusable: the caller must not publish new projects blind"""
    settings = cfg.get("community_check", {})
    url = projects_url()
    if not settings.get("enabled", True) or not url:
        return {"status": "off", "items": []}
    response = http.get(url, retries=2)
    if response is None:
        return {"status": "unavailable", "items": []}
    if response.status_code == 404:
        return {"status": "off", "items": []}
    try:
        body = response.json() if response.status_code == 200 else None
    except ValueError:
        body = None
    if not isinstance(body, dict) or body.get("ok") is not True or not isinstance(body.get("projects"), list):
        log.warning("community project list unusable (HTTP %s)", response.status_code)
        return {"status": "unavailable", "items": []}
    if body.get("available") is False:
        return {"status": "off", "items": []}
    items = [i for i in (as_pool_item(r) for r in body["projects"][: settings.get("max_records", 600)]) if i]
    if body.get("count") is not None and body["count"] != len(body["projects"]):
        return {"status": "unavailable", "items": []}
    return {"status": "ok", "items": items}
