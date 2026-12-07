"""Public "how fresh is this website" summary, built from the run history at build time.

Definitions (kept deliberately separate so a failed day can never look like a good one):
  last_checked    finish time of the latest run that reached at least one source and completed (success or partial).
  last_published  finish time of the latest completed run that actually changed website content
                  (new papers, gaps or proposals, or discovery proposals/updates). It does not move on days with nothing new.
  site_built_at   when this copy of the website was built. A failed build or deployment never replaces the live site,
                  so this value only ever appears on a site that was really published.
Only counts and friendly source names are exposed: no errors, logs, model names or keys.
"""
from __future__ import annotations

STALE_AFTER_HOURS = 36
OK = ("success", "partial")
NAMES = {"arxiv": "arXiv", "openalex": "OpenAlex", "crossref": "Crossref", "semantic_scholar": "Semantic Scholar",
         "papers": "Research papers", "limitations": "Reported limitations", "repositories": "Open-source repositories",
         "datasets": "Public datasets", "announcements": "Technical announcements", "github": "GitHub", "zenodo": "Zenodo",
         "rss": "Research feeds", "feeds": "Research feeds"}


def _name(key):
    return NAMES.get(key, str(key).replace("_", " ").capitalize())


def _end(run):
    return run.get("finished_at") or run.get("started_at") or ""


def _latest(rows):
    """Latest by finish time; equal times fall back to list order (later entry wins)."""
    return max(enumerate(rows), key=lambda t: (_end(t[1]), t[0]))[1] if rows else None


def _research_changed(r):
    return (r.get("new_papers") or 0) + (r.get("new_gaps") or 0) + (r.get("new_projects") or 0) > 0


def _discovery_changed(r):
    return (r.get("published") or 0) + (r.get("updates") or 0) > 0


def _sources(run):
    """Per-source outcome of one run: checked (answered at least once) and unavailable (never answered)."""
    checked, failed = [], []
    for key, h in (run.get("sources") or {}).items():
        (checked if h.get("ok") else failed).append(_name(key))
    for key, h in (run.get("collectors") or {}).items():
        if isinstance(h, dict):
            (checked if h.get("ok") else failed).append(_name(key))
    return sorted(set(checked)), sorted(set(failed) - set(checked))


def compute(runs, papers, discovery_runs, built_at):
    runs = [r for r in runs if _end(r)]
    discovery_runs = [r for r in discovery_runs if _end(r) and r.get("status") != "running"]
    done = [r for r in runs if r.get("status") in OK]
    disc_done = [r for r in discovery_runs if r.get("status") in ("success", "partial")]
    attempts = sorted(runs + discovery_runs, key=_end)
    checked = max([_end(r) for r in done] + [_end(r) for r in disc_done], default="")
    changed = [_end(r) for r in done if _research_changed(r)] + [_end(r) for r in disc_done if _discovery_changed(r)]
    last = _latest(runs)
    last_ok = _latest(done)
    last_disc = _latest(discovery_runs)
    checked_ok, unavailable = _sources(last) if last else ([], [])
    if last_disc:
        c2, u2 = _sources({"collectors": last_disc.get("collectors")})
        checked_ok, unavailable = sorted(set(checked_ok) | set(c2)), sorted((set(unavailable) | set(u2)) - set(checked_ok) - set(c2))
    if not runs:
        state = "awaiting"
    elif last.get("status") == "failed":
        state = "failed"
    else:
        state = "current"
    newest = max((p.get("publication_date") or "" for p in papers), default="")
    return {
        "state": state, "stale_after_hours": STALE_AFTER_HOURS, "site_built_at": built_at,
        "last_checked": checked, "last_published": max(changed, default=""), "last_attempt": _end(attempts[-1]) if attempts else "",
        "latest_source_date": newest,
        "last_run": {"date": (last or {}).get("date", ""), "status": (last or {}).get("status", ""),
                     "new_research_items": (last_ok or {}).get("new_papers", 0) if last_ok is last else 0,
                     "new_gaps": (last_ok or {}).get("new_gaps", 0) if last_ok is last else 0,
                     "proposals_accepted": ((last_ok or {}).get("new_projects", 0) if last_ok is last else 0) + ((last_disc or {}).get("published", 0) if last_disc and last_disc.get("date") == (last or {}).get("date") else 0),
                     "project_updates": (last_disc or {}).get("updates", 0) if last_disc and last_disc.get("date") == (last or {}).get("date") else 0,
                     "sources_checked": len(checked_ok), "sources_unavailable": unavailable,
                     "nothing_new": bool(last_ok is last and last and not _research_changed(last) and not (last_disc and last_disc.get("date") == last.get("date") and _discovery_changed(last_disc)))},
    }
