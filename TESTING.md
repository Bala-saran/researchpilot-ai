# Testing report (5 December 2026)

## Passed here (offline)

Automated tests (`tests/test_pipeline.py`, synthetic fixtures in `tests/fakes.py`):
- Full seven-agent run produces schema-valid, cross-referenced records.
- Second run adds no duplicate papers or projects and keeps the earlier report.
- Total source outage leaves research data unchanged and records the failure.
- A corrupt history file stops the run without overwriting it.
- Duplicate detection by DOI, title and arXiv id; duplicate project rejection.
- Invalid sources flagged; overclaiming and incomplete proposals rejected.
- Gap labels, whole-word matching, HTTP retry, weekly PDF creation.

Browser check (Chromium, synthetic data in a temporary copy): all sections open, author search, combined domain/status/date filters, custom date range, clear filters, paper/gap/project detail views, daily report view, no horizontal overflow at 375 px on the pages checked, no console errors.

Workflow files parse as YAML.

## NOT yet tested

Do these after pushing:

| Check | How |
|---|---|
| Real arXiv, OpenAlex, Crossref, Semantic Scholar, GitHub, Zenodo responses | Run "Daily research"; read the Source health section of the report |
| GitHub Actions runs and commits | Actions tab and commit history |
| GitHub Pages deployment | Open the site |
| Relevance of collected papers | Read a sample; tune `query` and `must` in `config/topics.json` |
| Accuracy of verification labels | Spot-check several DOIs and links by hand |
| Tablet layout, screen readers, large data volumes | Manual testing |

The build environment could not reach the research APIs, so the clients are written to their documented formats and have not run against live services.

## Known limitations

- Abstracts only. No full text is read.
- A missing mention in an abstract is weak evidence of a gap. Long search phrases can return few matches and make a topic look less crowded than it is.
- No patent or commercial product search.
- Objective, limitation and method extraction uses English keyword patterns and will miss or mis-pick sentences.
- Project proposals are pre-written blueprints, not newly invented ideas. Costs, roadmap and feasibility are planning estimates. The roadmap is the same outline for every project.
- Semantic Scholar without a key is often rate limited, which marks a run "partial".
- OpenAlex has a limited daily budget without a key.
- Feasibility rarely drops below Medium with the shipped blueprints.
- Search is substring matching in the browser; it will slow down with tens of thousands of records.
- The PDF may not render non-Latin scripts correctly.
- Abstracts are third-party text. arXiv metadata is CC0; review the terms of other sources before redistributing at scale. No licence file is included for your code; choose one.
