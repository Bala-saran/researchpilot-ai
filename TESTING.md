# Testing report (5 December 2026, AI upgrade)

## Live results (from the repository's own run, before this upgrade)
Daily research run of 5 December: arXiv, OpenAlex and Crossref succeeded for all five queries; Semantic Scholar succeeded once and failed four times. 50 papers collected.

## Offline and MOCK tests: 24 passed
No network and **no Gemini requests**. `tests/test_pipeline.py` covers the original pipeline. `tests/test_ai.py` covers settings, grounding, pipeline with AI, rate limit, retry, billing-error stop, request limits, token records, cache, schema rejection, secret leakage, monthly report, paper comparison (Node) and workflow lock configuration.

The Gemini adapter is checked against a stand-in module, not the real SDK.

Browser (Chromium): new and existing pages with the repository's real data and with mock AI data; comparison, workspace save and note, graph, relevance sort; no horizontal overflow at 375 px on the pages checked.

## NOT tested
- **Any real Gemini request.** The `google-genai` SDK could not be installed in the build environment.
- Real structured-output acceptance of the schemas in `schemas/ai/`.
- Full-text retrieval from arXiv.
- This upgrade running in GitHub Actions or on GitHub Pages.
- Two workflows running at the same moment (only the shared concurrency group is checked).
- Tablet layout, screen readers, large data volumes.

## Known limitations
- Gaps are screening leads. AI comparison sees up to 12 papers per problem area, extracts only.
- Grounding checks that quotes exist, not that interpretations follow. Datasets named in AI proposals may be inaccurate.
- Papers rejected by grounding stay pending and are retried (answered from cache) and can occupy the per-run paper limit.
- Conflicting findings are AI suggestions and need reading the papers.
- Paper comparison matches exact wording; it makes no AI call.
- The knowledge graph shows one node's neighbours (up to 24) and matches authors by name.
- Workspace is per browser; export it to keep a copy.
- Relevance sorting is a simple word and verification score.
- Keyword collection can admit off-topic papers; tune `must` terms in `config/topics.json`.
- Daily reports export to PDF through the browser's print dialog; weekly and monthly have PDF files.
- Token limits are approximate. Cost figures are list-price estimates.
- Third-party text: review source terms before redistributing at scale. No licence file is included.
