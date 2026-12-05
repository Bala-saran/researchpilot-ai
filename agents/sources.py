"""Clients for free public APIs. Each returns normalised records and raises SourceError on failure."""
from __future__ import annotations

import os
import re
import xml.etree.ElementTree as ET

from .common import clean, safe_url

ATOM = {"a": "http://www.w3.org/2005/Atom", "x": "http://arxiv.org/schemas/atom",
        "os": "http://a9.com/-/spec/opensearch/1.1/"}


class SourceError(RuntimeError):
    pass


def _check(response, name):
    if response is None:
        raise SourceError(f"{name}: unreachable or rate limited")
    if response.status_code != 200:
        raise SourceError(f"{name}: HTTP {response.status_code}")
    return response


def _json(response, name):
    try:
        return _check(response, name).json()
    except ValueError as exc:
        raise SourceError(f"{name}: invalid JSON") from exc


def record(source, title, authors, date, abstract, doi, url, venue="", source_id=""):
    doi = re.sub(r"^https?://(dx\.)?doi\.org/", "", str(doi or "").strip(), flags=re.I).lower()
    return {"title": clean(title), "authors": [clean(a) for a in authors if clean(a)][:25],
            "publication_date": date or "", "abstract": clean(abstract)[:3000], "doi": doi,
            "url": safe_url(url) or (f"https://doi.org/{doi}" if doi else ""),
            "venue": clean(venue), "source": source, "source_id": source_id}


def _arxiv_parse(response):
    try:
        root = ET.fromstring(_check(response, "arXiv").content)
    except ET.ParseError as exc:
        raise SourceError("arXiv: invalid XML") from exc
    out = []
    for e in root.findall("a:entry", ATOM):
        url = (e.findtext("a:id", "", ATOM) or "").replace("http://", "https://")
        if "/abs/" not in url:
            continue
        arxiv_id = re.sub(r"v\d+$", "", url.split("/abs/")[1])
        out.append(record("arXiv", e.findtext("a:title", "", ATOM),
                          [a.findtext("a:name", "", ATOM) for a in e.findall("a:author", ATOM)],
                          e.findtext("a:published", "", ATOM)[:10], e.findtext("a:summary", "", ATOM),
                          e.findtext("x:doi", "", ATOM), f"https://arxiv.org/abs/{arxiv_id}",
                          "arXiv preprint", arxiv_id))
    return out


def arxiv_search(http, query, since, limit):
    words = " AND ".join(f"all:{w}" for w in query.split()[:3])
    window = f"submittedDate:[{since.replace('-', '')}0000 TO 999912312359]"
    return _arxiv_parse(http.get("https://export.arxiv.org/api/query", params={
        "search_query": f"{words} AND {window}", "sortBy": "relevance", "max_results": limit}))


def arxiv_by_ids(http, ids):
    found = _arxiv_parse(http.get("https://export.arxiv.org/api/query",
                                  params={"id_list": ",".join(ids), "max_results": len(ids)}))
    return {r["source_id"]: r for r in found}


def _openalex_params(extra):
    # A free key is optional; without it OpenAlex allows a smaller daily budget.
    if os.environ.get("OPENALEX_API_KEY"):
        extra["api_key"] = os.environ["OPENALEX_API_KEY"]
    return extra


def _inverted(index):
    if not index:
        return ""
    words = sorted((pos, word) for word, positions in index.items() for pos in positions)
    return " ".join(word for _, word in words)


def openalex_search(http, query, since, limit):
    data = _json(http.get("https://api.openalex.org/works", params=_openalex_params({
        "search": query, "filter": f"from_publication_date:{since}", "per-page": limit})), "OpenAlex")
    out = []
    for w in data.get("results") or []:
        loc = w.get("primary_location") or {}
        out.append(record("OpenAlex", w.get("display_name"),
                          [(a.get("author") or {}).get("display_name") for a in w.get("authorships") or []],
                          w.get("publication_date"), _inverted(w.get("abstract_inverted_index")),
                          w.get("doi"), loc.get("landing_page_url") or w.get("doi") or w.get("id"),
                          (loc.get("source") or {}).get("display_name"), w.get("id", "")))
    return out


def openalex_count(http, query):
    data = _json(http.get("https://api.openalex.org/works", params=_openalex_params(
        {"filter": f"title_and_abstract.search:{query}", "per-page": 1})), "OpenAlex")
    return int((data.get("meta") or {}).get("count", 0))


def _date_parts(item):
    for key in ("published", "published-online", "published-print", "issued"):
        parts = ((item.get(key) or {}).get("date-parts") or [[None]])[0]
        if parts and parts[0]:
            y, m, d = (list(parts) + [1, 1])[:3]
            return f"{y:04d}-{m:02d}-{d:02d}"
    return ""


def _crossref_record(item):
    return record("Crossref", (item.get("title") or [""])[0],
                  [f"{a.get('given', '')} {a.get('family', a.get('name', ''))}" for a in item.get("author") or []],
                  _date_parts(item), item.get("abstract", ""), item.get("DOI"), item.get("URL"),
                  (item.get("container-title") or [""])[0], item.get("DOI", ""))


def crossref_search(http, query, since, limit):
    data = _json(http.get("https://api.crossref.org/works", params={
        "query.bibliographic": query, "rows": limit,
        "filter": f"from-pub-date:{since},has-abstract:true,type:journal-article"}), "Crossref")
    return [_crossref_record(i) for i in data.get("message", {}).get("items", [])]


def crossref_by_doi(http, doi):
    """Record, or None when Crossref does not hold this DOI."""
    response = http.get(f"https://api.crossref.org/works/{doi}")
    if response is not None and response.status_code == 404:
        return None
    return _crossref_record(_json(response, "Crossref").get("message", {}))


def semantic_scholar_search(http, query, since, limit):
    key = os.environ.get("SEMANTIC_SCHOLAR_API_KEY")
    data = _json(http.get("https://api.semanticscholar.org/graph/v1/paper/search", retries=2,
                          headers={"x-api-key": key} if key else None, params={
        "query": query, "limit": limit, "year": f"{since[:4]}-",
        "fields": "title,authors,publicationDate,abstract,externalIds,url,venue"}), "Semantic Scholar")
    return [record("Semantic Scholar", p.get("title"), [a.get("name") for a in p.get("authors") or []],
                   p.get("publicationDate"), p.get("abstract"), (p.get("externalIds") or {}).get("DOI"),
                   p.get("url"), p.get("venue"), p.get("paperId", "")) for p in data.get("data") or []]


def github_repos(http, query):
    headers = {"Accept": "application/vnd.github+json"}
    if os.environ.get("GITHUB_TOKEN"):
        headers["Authorization"] = f"Bearer {os.environ['GITHUB_TOKEN']}"
    data = _json(http.get("https://api.github.com/search/repositories", headers=headers, retries=2,
                          params={"q": query, "per_page": 5}), "GitHub search")
    return {"count": int(data.get("total_count", 0)), "query": query, "examples": [
        {"name": r["full_name"], "url": safe_url(r["html_url"]), "stars": r.get("stargazers_count", 0)}
        for r in data.get("items", [])]}


def zenodo_datasets(http, query):
    terms = " AND ".join(query.split())
    data = _json(http.get("https://zenodo.org/api/records", retries=2,
                          params={"q": terms, "type": "dataset", "size": 5}), "Zenodo")
    hits = data.get("hits", {})
    return {"count": int(hits.get("total", 0)), "query": terms, "examples": [
        {"name": clean(h.get("metadata", {}).get("title", h.get("title", ""))),
         "url": safe_url((h.get("links") or {}).get("self_html") or h.get("doi_url"))}
        for h in hits.get("hits", [])]}


SEARCHERS = {"arxiv": arxiv_search, "openalex": openalex_search,
             "crossref": crossref_search, "semantic_scholar": semantic_scholar_search}
