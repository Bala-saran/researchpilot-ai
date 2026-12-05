"""Verification Agent: re-checks records against registries. Nothing is verified without a check."""
from __future__ import annotations

from . import sources
from .common import jaccard, log, now_utc

VERIFIED, PARTIAL = "Verified metadata", "Partially verified"
UNAVAILABLE, MANUAL = "Source unavailable", "Requires manual verification"
GONE = (404, 410)


def check_url(http, url):
    """True = reachable, False = gone, None = could not tell (blocked, rate limited, timeout)."""
    if not url:
        return False
    response = http.get(url, retries=2, stream=True)
    if response is None:
        return None
    status = response.status_code
    getattr(response, "close", lambda: None)()
    if status < 400:
        return True
    return False if status in GONE else None


def check_doi(http, paper):
    """Return (resolves, registry_match). Each is True, False or None (not checked)."""
    doi = paper.get("doi")
    if not doi:
        return None, None
    try:
        found = sources.crossref_by_doi(http, doi)
    except sources.SourceError:
        found, crossref_down = None, True
    else:
        crossref_down = False
    if found:
        years = (found["publication_date"][:4], paper["publication_date"][:4])
        close = not all(years) or abs(int(years[0]) - int(years[1])) <= 1
        return True, jaccard(found["title"], paper["title"]) >= 0.8 and close
    # Not in Crossref (e.g. DataCite): ask the DOI handle service.
    response = http.get(f"https://doi.org/api/handles/{doi}", retries=2)
    if response is None or (response.status_code not in (200, 404)):
        return None, None
    return response.status_code == 200, None if crossref_down else None


def decide(paper, url_ok, doi_ok, registry_match):
    missing = [f for f in ("title", "authors", "publication_date", "abstract", "url") if not paper.get(f)]
    flags = [f"Missing {f.replace('_', ' ')}" for f in missing]
    if url_ok is False:
        flags.append("Source URL not found")
    if url_ok is None:
        flags.append("Source URL could not be checked automatically")
    if doi_ok is False:
        flags.append("DOI does not resolve")
    if registry_match is False:
        flags.append("Registry title or year differs from record")
    essential = {"title", "authors", "publication_date"} & set(missing)
    if url_ok is False and doi_ok is not True:
        status = UNAVAILABLE
    elif essential or registry_match is False or doi_ok is False:
        status = MANUAL
    elif registry_match and url_ok is not False:
        status = VERIFIED
    elif url_ok or doi_ok:
        status = PARTIAL
    else:
        status = MANUAL
    confidence = {VERIFIED: "High", PARTIAL: "Medium", MANUAL: "Low", UNAVAILABLE: "Low"}[status]
    return status, confidence, flags


def verify(http, papers: list[dict]) -> None:
    """Set paper['verification'] in place."""
    ids = [p["arxiv_id"] for p in papers if p.get("arxiv_id")]
    registry, arxiv_checked = {}, set()
    for start in range(0, len(ids), 40):
        batch = ids[start:start + 40]
        try:
            registry.update(sources.arxiv_by_ids(http, batch))
            arxiv_checked.update(batch)
        except sources.SourceError as exc:
            log.warning("Verification: %s", exc)
    for paper in papers:
        aid = paper.get("arxiv_id")
        if aid and aid in arxiv_checked:
            found = registry.get(aid)
            url_ok = True if found else False
            doi_ok, match = None, (jaccard(found["title"], paper["title"]) >= 0.8) if found else None
            method = "arXiv record re-queried by identifier"
        else:
            doi_ok, match = check_doi(http, paper)
            url_ok = check_url(http, paper.get("url"))
            method = "DOI lookup and URL request"
        status, confidence, flags = decide(paper, url_ok, doi_ok, match)
        if aid:
            flags.append("Preprint: metadata check does not imply peer review")
        paper["verification"] = {"status": status, "confidence": confidence, "flags": flags, "method": method,
                                 "checks": {"url": url_ok, "doi": doi_ok, "registry_match": match},
                                 "checked_at": now_utc()}
    log.info("Verification: checked %d records", len(papers))
