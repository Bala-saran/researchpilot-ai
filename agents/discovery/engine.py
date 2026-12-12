"""Daily discovery: collect evidence, ask the model, validate, publish, update existing projects, record history."""
from __future__ import annotations

import dataclasses
import hashlib
import json
import os
import re
from datetime import date, timedelta

import jsonschema

from .. import finder, storage
from ..ai import config as ai_config
from ..ai.service import AIInvalid, AIPaused, AIService
from ..common import CODE_ROOT, log, norm_title, now_utc, read_json, repo_root, short_hash, today_ist
from . import collectors, community, generate, store, validate


def config():
    return read_json(CODE_ROOT / "config/discovery.json", {})


def curated_fingerprints():
    ideas = read_json(CODE_ROOT / "config/ideas.json", {})
    topics = {t["id"]: t for t in read_json(CODE_ROOT / "config/topics.json", {})["topics"]}
    return {"IDEA-" + k: hashlib.sha256(json.dumps([v, topics[k]], sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:16]
            for k, v in ideas.items()}


def check_curated():
    """Every baseline project must still exist. Returns the ids whose hand-written content has since been edited."""
    base = read_json(CODE_ROOT / "data/discovery/curated_baseline.json", {"ids": {}})["ids"]
    now = curated_fingerprints()
    lost = [i for i in base if "IDEA-" + i not in now and i not in now]
    if lost:
        raise store.StoreError(f"curated projects missing from config: {lost[:3]}")
    return [i for i, h in base.items() if now.get(i, now.get("IDEA-" + i)) != h]


def to_idea(p, result, by_id, papers_by_id, day, run_id):
    """Convert a validated proposal into a catalogue record (same shape as curated ideas) plus provenance."""
    items = [by_id[i] for i in result["evidence_ids"]]
    arch = p["architecture"]
    roles = arch[:3] + ["; ".join(arch[3:] + ["Evaluation and documentation"])]
    refs = [papers_by_id[e["id"]] for e in items if e["id"] in papers_by_id]
    refs += [papers_by_id[e["paper_id"]] for e in items if e.get("paper_id") in papers_by_id]
    refs = list({r["id"]: r for r in refs}.values())
    scores, total = result["scores"], result["total"]
    quality = validate.quality_label(scores)
    months = [p["months_min"], p["months_max"]]
    tech = finder.technologies(p["technologies"]) or []
    return {
        "id": "IDEA-ai-" + short_hash(norm_title(p["title"])), "title": p["title"], "domains": [p["domain"]], "problem": p["problem"],
        "why": p["why_it_matters"], "users": p["target_users"], "difficulty": p["difficulty"], "months": months, "budget": p["budget"],
        "cost_estimate": "Estimate pending review", "categories": p["categories"], "skills": p["skills"],
        "individual_ok": p["difficulty"] != "Advanced", "featured": False, "subdomain": p["subdomain"], "applications": p["applications"],
        "future": p["future_scope"], "summary": p["short_description"], "technologies": tech or p["technologies"][:6],
        "docs": [{"name": t, "url": finder.TECH[t][1]} for t in tech if t in finder.TECH and finder.TECH[t][1]],
        "complexity": finder.complexity(p["difficulty"], months, arch, not validate.NO_HARDWARE.match(p["hardware"].strip())),
        "outcomes": p["expected_outcomes"], "repositories": [{"name": e["title"], "url": e["url"], "stars": e.get("stars", 0)}
                                                            for e in items if e["kind"] == "repository"][:5],
        "stack": p["technologies"], "existing_approaches": p["existing_solutions"], "solution": p["proposed_solution"],
        "different": " ".join(p["limitations_of_existing"]) or "See limitations of existing approaches.",
        "modules": arch, "team_roles": roles, "database": [], "datasets": [f"{e['title']} ({e['source']})" for e in items if e["kind"] == "dataset"]
        or ["No dataset identified yet: plan your own collection."],
        "dataset_links": [{"name": e["title"], "url": e["url"]} for e in items if e["kind"] == "dataset"],
        "data_collection": "Confirm each dataset's licence and fitness before use; collect your own data with consent where needed.",
        "existing_limitations": p["limitations_of_existing"], "hardware": p["hardware"], "metrics": p["evaluation_metrics"],
        "risks": p["limitations_of_existing"][:3] + ["AI-drafted from collected evidence: verify every claim before relying on it."],
        "novelty": {"label": "Needs further investigation", "method": "AI-estimated opportunity",
                    "reason": "Estimated from collected evidence only; this is not a verified claim of originality.",
                    "validation": "Human validation required"},
        "evidence": {"papers": len(refs), "quotes": len(result["quotes"]), "level": quality},
        "similar_research": [], "limitations": [{"paper_id": by_id[q["evidence_id"]].get("paper_id") or q["evidence_id"], "quote": q["quote"],
                                                  "source": "AI-extracted quote"} for q in result["quotes"]
                             if (by_id[q["evidence_id"]].get("paper_id") or q["evidence_id"]) in papers_by_id],
        "ai_insights": [], "gap_ids": [], "project_ids": [],
        "references": [{k: r[k] for k in ("id", "title", "authors", "publication_date", "url")} | {"status": r["verification"]["status"]}
                       for r in refs[:10]],
        "added": day, "updated": day,
        "origin": "ai-generated", "validation_status": "passed", "publication_status": "published",
        "created_at": now_utc(), "discovery_source": sorted({e["source"] for e in items}),
        "discovery": {"date": day, "run_id": run_id, "scores": scores, "total": total, "max_total": 25, "confidence": round(total / 25, 2),
                      "evidence_quality": quality, "status": "Published automatically after validation; not manually reviewed",
                      "sources": [{"id": e["id"], "kind": e["kind"], "title": e["title"], "url": e["url"], "source": e["source"],
                                   "collected": e["collected_at"][:10]} for e in items],
                      "source_checks": result["url_checks"]},
    }


def match_updates(ideas, evidence, day, cfg, known):
    """Rule-based: evidence tagged with an idea's problem area, newest first, never repeated for the same idea."""
    out, new_ids = [], {e["id"] for e in evidence if e.get("first_seen") == day}
    for idea in ideas:
        topic = idea["id"].removeprefix("IDEA-")
        found = [e for e in evidence if e["id"] in new_ids and topic in e["topic_ids"] and e["kind"] != "limitation"
                 and f"UPD-{short_hash(idea['id'] + '|' + e['id'])}" not in known
                 and e["id"] not in {r["id"] for r in idea.get("references", [])}]
        out += [(idea, e) for e in found[:cfg["limits"]["updates_per_idea_per_run"]]]
    return out


KIND_OF = {"paper": ("reference", "New related paper"), "repository": ("repository", "Related GitHub repository (automated search, not reviewed)"),
           "dataset": ("dataset", "Public dataset to evaluate (check the licence)"), "announcement": ("technology", "Technology announcement")}


def update_record(idea, e, run_id, day, origin="rule-matched", kind=None, text=None, quote=None):
    k, label = KIND_OF.get(e["kind"], ("reference", "Source"))
    return {"id": "UPD-" + short_hash(idea["id"] + "|" + e["id"] + ("|" + kind + (quote or "") if kind else "")), "idea_id": idea["id"],
            "kind": kind or k, "text": text or f"{label}: {e['title']}", "origin": origin,
            "reason": (f"The evidence is tagged to this project's problem area ({idea['id'].removeprefix('IDEA-')})."
                       if origin == "rule-matched" else "AI-generated suggestion, grounded in the quoted source text."),
            "quote": quote or "", "source": {"id": e["id"], "title": e["title"], "url": e["url"], "kind": e["kind"], "origin": e["source"]},
            "created_at": now_utc(), "date": day, "run_id": run_id, "status": "published"}


def run(http, day=None, ai=None, force=False, dry_run=False, only=None):
    """One discovery run. Nothing is written (except the attempt record) unless every step before it succeeded."""
    cfg, day = config(), day or today_ist()
    if os.environ.get("DISCOVERY_ENABLED", "").strip().lower() == "false":
        return {"id": None, "date": day, "status": "disabled", "message": "DISCOVERY_ENABLED is false"}
    st = store.load_all()
    status = st["status"]
    if status.get("last_success_date") == day and not force and not dry_run:
        return {"id": None, "date": day, "status": "skipped", "message": "Already completed today"}
    run_id = f"DISC-{day}-{short_hash(now_utc() + str(os.getpid()))[:6]}"
    rec = {"id": run_id, "date": day, "started_at": now_utc(), "status": "running", "collectors": {}, "evidence_total": 0, "new_evidence": 0,
           "candidates": 0, "published": 0, "rejected": 0, "converted_to_updates": 0, "community_check": "not run", "community_duplicates": 0, "updates": 0, "ai": "not used", "errors": [], "dry_run": dry_run}
    if not dry_run:
        store.commit({"status": {**status, "last_attempt": rec["started_at"], "last_attempt_date": day}})
    try:
        edited = check_curated()
        if edited:
            rec["errors"].append(f"curated content edited since baseline: {edited[:3]}")
        s = storage.load()
        papers, topics = s["papers"], read_json(CODE_ROOT / "config/topics.json", {})["topics"]
        analyses = [a for f in sorted((repo_root() / "data/analyses").glob("20*.json")) for a in read_json(f, [])]
        ideas = finder.build_ideas()  # curated + generated, with updates attached
        fresh, health = collectors.collect(http, cfg, topics, papers, analyses, day, only)
        rec["collectors"] = health
        evidence = collectors.merge(st["evidence"], fresh, day, cfg["limits"]["evidence_retention_days"],
                                    {x["id"] for g in st["generated"] for x in g["discovery"]["sources"]})
        rec["evidence_total"], rec["new_evidence"] = len(evidence), len({e["id"] for e in evidence} - {e["id"] for e in st["evidence"]})
        if not any(h["ok"] for h in health.values()):
            raise RuntimeError("no evidence collector could be reached")
        by_id = {e["id"]: e for e in evidence}
        papers_by_id = {p["id"]: p for p in papers}

        base = ai_config.load()
        # Discovery has its own daily allowance, counted separately from the paper analysis and from on-demand generation.
        cap_text = os.environ.get("DISCOVERY_MAX_REQUESTS_PER_DAY", "").strip()
        cap = int(cap_text) if cap_text.isdigit() else cfg["limits"]["requests_per_day"]
        used = status.get("requests", {}).get("count", 0) if status.get("requests", {}).get("date") == day else 0
        allowed = max(0, min(cfg["limits"]["requests_per_run"], cap - used))
        service = ai or AIService(dataclasses.replace(base, max_requests_per_day=base.max_requests_per_day + cap), day=day)
        service.s = dataclasses.replace(service.s, max_requests_per_run=min(service.s.max_requests_per_run, allowed))
        generated, updates, rejected = list(st["generated"]), list(st["updates"]), list(st["rejected"])
        known_updates = {u["id"] for u in updates}
        rejected_ids = {r["id"] for r in rejected}
        comm = community.load(http, cfg)   # published community projects: a daily proposal must not duplicate one
        rec["community_check"], rec["community_projects"] = comm["status"], len(comm["items"])
        titles = [i["title"] for i in ideas] + [i["title"] for i in comm["items"]]

        # 1. rule-based updates for existing projects (no AI)
        for idea, e in match_updates(ideas, [x for x in evidence], day, cfg, known_updates):
            u = update_record(idea, e, run_id, day)
            updates.append(u)
            known_updates.add(u["id"])
            rec["updates"] += 1

        # 2. new proposals
        proposals = []
        if len(generated) >= cfg["limits"]["max_generated_total"]:
            rec["ai"] = "catalogue limit reached"
        elif comm["status"] == "unavailable":  # cannot prove uniqueness against community projects: publish nothing today, try again on the next run
            rec["ai"] = "skipped: community duplicate check unavailable"
        elif not service.available:
            rec["ai"] = f"paused: {service.stopped}"
        elif by_id:
            try:
                chosen = generate.pick_evidence(evidence, day, cfg["limits"]["evidence_in_prompt"])
                proposals, meta = generate.proposals(service, chosen, titles, cfg["target_per_day"])
                rec["ai"] = "cached answer" if meta.get("cached") else "ok"
            except AIPaused as exc:
                rec["ai"] = f"paused: {exc}"
            except AIInvalid as exc:
                rec["ai"] = "invalid response"
                rec["errors"].append(str(exc)[:200])
        rec["candidates"] = len(proposals)
        pool = list(ideas) + comm["items"]
        for p in proposals:
            pid = "REJ-" + short_hash(norm_title(p["title"]) + day)
            twin = validate.find_similar(p, pool, cfg)
            if twin and twin.get("community"):  # community projects are not part of this catalogue: record the rejection, publish nothing
                if pid not in rejected_ids:
                    rejected.append({"id": pid, "run_id": run_id, "date": day, "title": p["title"], "status": "rejected", "created_at": now_utc(),
                                     "reasons": [f"unique: too similar to community project {twin['id']}"], "gates": {"unique": False},
                                     "scores": {}, "total": 0, "proposal": p})
                rec["rejected"] += 1
                rec["community_duplicates"] += 1
                continue
            if twin:  # an existing idea can be updated: do not create a duplicate project
                items = [by_id[i] for i in p["evidence_ids"] if i in by_id]
                if items and len(updates) < 10 ** 5:
                    u = update_record(twin, items[0], run_id, day, "ai-suggested", "opportunity", p["short_description"], None)
                    if u["id"] not in known_updates:
                        updates.append(u)
                        known_updates.add(u["id"])
                rec["converted_to_updates"] += 1
                continue
            if sum(1 for g in generated if g["discovery"]["run_id"] == run_id) >= cfg["target_per_day"]:
                break
            result = validate.check(p, by_id, cfg, http)
            if not result["passed"]:
                if pid not in rejected_ids:
                    rejected.append({"id": pid, "run_id": run_id, "date": day, "title": p["title"], "reasons": result["reasons"],
                                     "gates": result["gates"], "scores": result["scores"], "total": result["total"],
                                     "proposal": p, "status": "rejected", "created_at": now_utc()})
                rec["rejected"] += 1
                continue
            idea = to_idea(p, result, by_id, papers_by_id, day, run_id)
            idea_schema_check([idea])
            if idea["id"] in {g["id"] for g in generated}:
                continue
            generated.append(idea)
            pool.append(idea)
            rec["published"] += 1

        # 3. AI-suggested additions for existing projects, grounded in quoted evidence
        if service.available and rec["ai"] in ("ok", "cached answer"):
            matches = []
            for idea in ideas:
                topic = idea["id"].removeprefix("IDEA-")
                items = [e for e in evidence if topic in e["topic_ids"] and e["kind"] in ("paper", "announcement", "limitation")][:4]
                if items:
                    matches.append((idea, items))
            try:
                suggestions, _ = generate.updates(service, matches[:6]) if matches else ([], {})
            except (AIPaused, AIInvalid) as exc:
                suggestions = []
                rec["errors"].append(f"suggestions: {type(exc).__name__}")
            ideas_by_id = {i["id"]: i for i in ideas}
            for s_ in suggestions:
                e, idea = by_id.get(s_["evidence_id"]), ideas_by_id.get(s_["idea_id"])
                if e and idea and validate.grounded({"quote": s_["quote"], "text": ""}, validate.squash(validate.evidence_text(e))) \
                        and not any(re.search(p_, s_["text"], re.I) for p_ in cfg["unsupported_claim_patterns"]):
                    u = update_record(idea, e, run_id, day, "ai-suggested", s_["kind"], s_["text"], s_["quote"])
                    if u["id"] not in known_updates:
                        updates.append(u)
                        known_updates.add(u["id"])
                        rec["updates"] += 1

        if rec["ai"].startswith(("paused", "skipped")) or rec["ai"] == "invalid response" or any(not h["ok"] for h in health.values()):
            rec["status"] = "partial"
        else:
            rec["status"] = "success"
        rec["finished_at"] = now_utc()
        if dry_run:
            rec["preview"] = [g["title"] for g in generated[len(st["generated"]):]]
            return rec
        validate_records(generated)
        storage.validate_records("update", updates)
        new_status = {**status, "last_attempt": rec["started_at"], "last_attempt_date": day, "last_status": rec["status"],
                      "schedule": cfg["schedule"], "ai": rec["ai"].split(":")[0], "evidence_total": len(evidence),
                      "collectors": {k: v["ok"] for k, v in health.items()},
                      "requests": {"date": day, "count": used + service.run_requests, "daily_limit": cap}}
        if rec["status"] == "success":
            new_status.update(last_success=rec["finished_at"], last_success_date=day)
        store.commit({"evidence": evidence, "generated": generated, "updates": updates, "rejected": rejected,
                      "runs": st["runs"] + [rec], "status": new_status})
        service.save()
        return rec
    except Exception as exc:
        log.exception("Discovery failed")
        rec.update(status="failed", finished_at=now_utc(), errors=rec["errors"] + [f"{type(exc).__name__}: {str(exc)[:160]}"])
        if not dry_run:
            fresh_state = store.load_all()  # the failure is recorded; no catalogue file is touched
            store.commit({"runs": fresh_state["runs"] + [rec], "status": {**fresh_state["status"], "last_attempt": rec["started_at"],
                          "last_attempt_date": day, "last_status": "failed"}})
        return rec


def idea_schema_check(rows):
    storage.validate_records("idea", rows, "generated idea")


def validate_records(rows):
    idea_schema_check(rows)  # also rejects duplicate ids
