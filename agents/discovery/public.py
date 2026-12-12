"""Public view of discovery data: counts and sanitised status only. Rejected proposals, error text and model details stay private."""
from __future__ import annotations

from . import store

AI_STATE = {"ok": "Active", "cached answer": "Active", "paused": "Paused for today", "invalid response": "Temporarily unavailable",
            "catalogue limit reached": "Not needed", "skipped": "Waiting for the duplicate check", "not used": "Not run yet"}
SOURCES = {"papers": "Research papers", "limitations": "Reported limitations", "repositories": "Open-source repositories",
           "datasets": "Public datasets", "announcements": "Technical announcements"}


def build(day):
    st = store.load_all()
    runs = []
    for r in st["runs"][-60:]:
        notes = []
        if any(not h["ok"] for h in r.get("collectors", {}).values()):
            notes.append("Some sources could not be reached")
        if r.get("ai", "").startswith("paused") or r.get("ai") == "invalid response":
            notes.append("AI analysis did not complete")
        if r.get("community_check") == "unavailable":
            notes.append("The duplicate check against community projects was unavailable; no new project was published")
        if r["status"] == "failed":
            notes.append("The run did not complete; the catalogue was left unchanged")
        runs.append({"date": r["date"], "status": r["status"], "sources_collected": r.get("evidence_total", 0),
                     "new_sources": r.get("new_evidence", 0), "generated": r.get("candidates", 0), "published": r.get("published", 0),
                     "rejected": r.get("rejected", 0), "converted_to_updates": r.get("converted_to_updates", 0),
                     "updates": r.get("updates", 0), "notes": notes})
    s = st["status"]
    ai = (s.get("ai") or "not used")
    evidence = sorted(st["evidence"], key=lambda e: (e.get("first_seen", ""), e.get("published", "")), reverse=True)
    pick = lambda kind, n: [{"title": e["title"], "url": e["url"], "source": e["source"], "published": e["published"],
                             "first_seen": e.get("first_seen", "")} for e in evidence if e["kind"] == kind][:n]
    activity = {}
    for e in st["evidence"]:
        activity[e["kind"]] = activity.get(e["kind"], 0) + 1
    return {"generated_for": day, "status": {
        "last_attempt": s.get("last_attempt", ""), "last_success": s.get("last_success", ""), "last_status": s.get("last_status", ""),
        "schedule_time_ist": s.get("schedule", {}).get("time_ist", "07:00"), "ai": AI_STATE.get(ai, "Unavailable"),
        "sources": {SOURCES[k]: v for k, v in (s.get("collectors") or {}).items() if k in SOURCES}, "evidence_total": s.get("evidence_total", 0)},
        "runs": runs, "signals": {"papers": pick("paper", 8), "repositories": pick("repository", 6), "datasets": pick("dataset", 6),
                                  "announcements": pick("announcement", 6), "counts": activity},
        "totals": {"published": len(st["generated"]), "updates": len(st["updates"]), "rejected": len(st["rejected"])}}
