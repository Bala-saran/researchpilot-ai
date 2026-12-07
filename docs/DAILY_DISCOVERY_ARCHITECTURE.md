# Daily discovery architecture

Daily discovery adds a second stage after the existing research pipeline. It never edits the 30 curated projects.

```
Daily (intended 07:00 IST; several scheduled attempts, GitHub may start them hours late)  GitHub Actions (daily-research.yml)
  1. scripts/run_daily.py        existing: collect papers, verify, analyse (OpenAlex, arXiv, Semantic Scholar, optional AI)
  2. scripts/run_discovery.py    new:
       collectors  -> evidence (papers, reported limitations, GitHub repos, Zenodo datasets, feed announcements)
       rule match  -> updates for existing projects (no AI)
       Gemini      -> up to 5 proposals (one request) + suggested additions (one request)
       validation  -> gates + 5-part score; duplicates become updates; failures go to the rejected log
       commit      -> all-or-nothing write of data/discovery/*.json
  3. validate_data.py, trial build, verify_site.py, commit only if files changed; deploy if a commit was made or the live site is older than the data
```

## Code
| File | Role |
|---|---|
| `agents/discovery/collectors.py` | Five collectors; each failure is isolated. Stable ids, de-duplication, timestamps, `merge()` keeps old evidence. |
| `agents/discovery/generate.py` | Prompts. The model sees numbered evidence and may cite only those ids. URLs always come from our records. |
| `agents/discovery/validate.py` | Gates, scoring, duplicate check. |
| `agents/discovery/engine.py` | The run: idempotency, publishing, updates, history, failure handling. |
| `agents/discovery/store.py` | Atomic writes, backups, recovery, append-only guard. |
| `agents/discovery/public.py` | Sanitised public status and signals. |
| `agents/finder.py` | `build_ideas()` = curated + generated, with updates attached in a separate field. |
| `config/discovery.json` | Target, limits, feeds, gates, claim patterns, vocabulary. |
| `schemas/ai/discovery.schema.json`, `updates.schema.json` | Structured output the model must return. |

## Evidence sources (all official APIs or public feeds)
OpenAlex, arXiv, Semantic Scholar (existing pipeline, rate-limited, optional keys); GitHub search API; Zenodo records API; RSS/Atom feeds listed in `config/discovery.json` (robots.txt is checked first; only title, link and a 400-character snippet are kept). No page scraping, no login or access-control bypass.

## Publication rules
A proposal is published only if every gate passes: `sources_exist`, `minimum_evidence`, `grounded_quotes`, `text_quality`, `supported_claims`, `feasibility`, `technology_relevance`, `sources_available`, `score`. A proposal that duplicates an existing project (title similarity ≥ 0.6 or problem+solution similarity ≥ 0.5) is turned into an update of that project instead. Failures are written to `rejected.json` with reasons. The daily target of 5 is a ceiling, never a quota.

## Scoring (0–5 each, total 25, publish at ≥ 15 with every dimension ≥ 2)
- **Evidence**: number and variety of sources, a paper or reported limitation present, grounded quotes.
- **Relevance**: share of the problem's words found in the cited evidence, named users.
- **Feasibility**: fewer months, lower difficulty, no special hardware, free tools.
- **Opportunity**: documented limitations of existing approaches. An estimate only; it is never called novel or original.
- **Usefulness**: applications, outcomes, metrics, project type.

## What stays private
Rejected proposals, error text, model name and request counts remain in the repository files only. The website receives counts and generic status text (see `public.py`).

## Combined platform overview
Three capabilities, one codebase: (1) **Curated catalogue** (30 projects, fingerprinted in `data/discovery/curated_baseline.json`, never altered); (2) **Daily discovery** (GitHub Actions, writes dated discovery/update records to the repo, public); (3) **On-demand generator** (browser → Cloudflare Worker → Gemini, results private to the visitor's browser). The Finder labels them Curated / Daily AI Discovery / On-demand idea and keeps the third out of all public statistics. Details: ON_DEMAND_GENERATOR.md, SECURE_BACKEND_SETUP.md.
