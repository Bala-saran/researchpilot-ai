"""SYNTHETIC test fixtures. None of these records are real research."""
import json

TOPICS = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta"]


class Response:
    def __init__(self, status=200, body=None, text=""):
        self.status_code, self._body, self.headers = status, body, {}
        self.content = text.encode()

    def json(self):
        if self._body is None:
            raise ValueError("no json")
        return self._body

    def close(self):
        pass


def work(i):
    title = f"Synthetic test record {TOPICS[i]} on crop leaf disease"
    abstract = (f"We propose a synthetic {TOPICS[i]} method for crop leaf disease detection used only in tests. "
                "It uses a convolutional neural network on made-up images. "
                "A limitation is that offline use was not studied and further work is needed. ") * 2
    index = {}
    for pos, word in enumerate(abstract.split()):
        index.setdefault(word, []).append(pos)
    return {"display_name": title, "publication_date": f"2026-0{i % 8 + 1}-10", "doi": f"https://doi.org/10.0000/test.{i}",
            "id": f"W{i}", "abstract_inverted_index": index,
            "authorships": [{"author": {"display_name": f"Test Author{i}"}}],
            "primary_location": {"landing_page_url": f"https://example.org/{i}", "source": {"display_name": "Test Venue"}}}


class FakeHttp:
    def __init__(self, down=False):
        self.down = down

    def get(self, url, params=None, **kwargs):
        if self.down:
            return None
        params = params or {}
        if url.endswith("api.openalex.org/works"):
            if "filter" in params and params["filter"].startswith("title_and_abstract"):
                return Response(body={"meta": {"count": 3}})
            return Response(body={"results": [work(i) for i in range(8)]})
        if "api.crossref.org/works/" in url:
            i = int(url.rsplit(".", 1)[1])
            w = work(i)
            return Response(body={"message": {"title": [w["display_name"]], "DOI": f"10.0000/test.{i}",
                                              "published": {"date-parts": [[2026, i % 8 + 1, 10]]}}})
        if "api.crossref.org" in url:
            return Response(body={"message": {"items": []}})
        if "arxiv" in url:
            return Response(text='<feed xmlns="http://www.w3.org/2005/Atom"></feed>')
        if "semanticscholar" in url:
            return Response(status=429)
        if "api.github.com" in url:
            return Response(body={"total_count": 1, "items": []})
        if "zenodo" in url:
            return Response(body={"hits": {"total": 1, "hits": [{"metadata": {"title": "Synthetic dataset"},
                                  "links": {"self_html": "https://example.org/data"}}]}})
        return Response(200)
