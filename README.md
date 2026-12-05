# ResearchPilot AI

A research discovery dashboard that runs on GitHub alone: Python agents, GitHub Actions for scheduling, JSON/Markdown/PDF files as storage and GitHub Pages for hosting. No LLM, no database, no required API key.

**The repository ships with no research data.** The first workflow run collects real records. No sample research is included.

## What the "agents" are

They are independent Python modules using rules, text matching and public metadata. They do not reason like an LLM.

| Agent | File | What it does |
|---|---|---|
| Orchestrator | `agents/orchestrator.py` | Runs the cycle, handles failures, validates, publishes |
| Discovery | `agents/discovery_agent.py` | Rotates 5 problem areas a day; queries arXiv, OpenAlex, Crossref, Semantic Scholar |
| Literature | `agents/literature_agent.py` | De-duplicates; quotes objective and limitation sentences from abstracts |
| Verification | `agents/verification_agent.py` | Checks arXiv ids, DOIs and URLs; assigns status |
| Novelty | `agents/novelty_agent.py` | Finds aspects rarely mentioned in screened abstracts; checks OpenAlex, GitHub, Zenodo |
| Project | `agents/project_agent.py` | Fills **pre-written blueprints** (`config/topics.json`) with gap evidence |
| Quality | `agents/quality_agent.py` | Rejects incomplete, duplicate or overclaiming proposals |

An LLM could later be added inside `literature_agent.analyse` or `project_agent.build`; keep the Quality Agent checks after it.

## Setup and deployment

1. Create a **public** GitHub repository with default branch `main`.
2. Unzip the project and push it. Use git, because drag-and-drop upload can miss the hidden `.github` folder.
   ```bash
   cd ResearchPilot
   git init -b main
   git add .
   git commit -m "Initial ResearchPilot AI"
   git remote add origin https://github.com/<you>/<repo>.git
   git push -u origin main
   ```
3. **Settings → Pages → Build and deployment → Source: GitHub Actions.**
4. **Settings → Actions → General:** allow actions to run. The workflows request their own minimum permissions.
5. **Actions → Daily research → Run workflow.** This is the first real collection.
6. Open `https://<you>.github.io/<repo>/`.

If the first "Deploy website" run failed because Pages was not yet enabled, re-run it.

## GitHub Actions

| Workflow | Schedule | Manual | Permissions |
|---|---|---|---|
| `daily-research.yml` | 06:47 IST daily | yes | `contents: write` for the research job |
| `weekly-report.yml` | Sunday 18:17 IST | yes | `contents: write` for the report job |
| `pages.yml` | on push to `main`, and called by the two above | yes | `pages: write`, `id-token: write` |

- GitHub may start scheduled runs late. It can also disable schedules in inactive public repositories; re-enable them in the Actions tab.
- If `main` is protected against direct pushes, the commit step will fail.
- Optional: secret `OPENALEX_API_KEY` (free key, larger daily budget); variable `RP_CONTACT_EMAIL` (sent in the User-Agent to the research APIs; no email is ever sent).

## Run locally

```bash
pip install -r requirements.txt -r requirements-dev.txt
python -m pytest -q
python scripts/run_daily.py                  # or: --topics crop-advisory phishing
python scripts/generate_report.py
python scripts/validate_data.py
python scripts/deduplicate.py
python -m http.server 8000                   # open http://localhost:8000
```

## Data layout

- `data/papers/archive/YYYY-MM.json`: the full paper history, by month collected.
- `data/papers/papers.json`: the newest 600, loaded first by the website. Older shards load when search, filters or detail views need them.
- `data/projects/`, `data/research_gaps/`, `data/topics/`: current records.
- `data/metadata/`: run history, totals and file index.
- `reports/`, `literature-reviews/`: dated files, never overwritten.
- `references/references.bib`: BibTeX for all papers.
- `schemas/`: JSON Schemas enforced before every write.

Gap records are updated when reassessed; earlier versions remain in git history.

## Labels

**Verification** covers metadata only, never the soundness of a paper.
- *Verified metadata*: title confirmed by arXiv, or by Crossref with a compatible year.
- *Partially verified*: a DOI or URL resolves, but no registry match was made.
- *Source unavailable*: the URL is gone and no DOI resolves.
- *Requires manual verification*: missing fields, a mismatch, or checks that could not run.

**Novelty** is a screening result:
- *Research gap unclear*: fewer than 6 papers (no gap record is created below this).
- *Existing research is crowded*: many OpenAlex matches or repositories.
- *Potentially differentiated*: rarely mentioned, a quoted limitation relates to it, and prior-art lookups worked.
- *Hypothesis requiring further validation*: everything else.

Thresholds are in `config/scoring.json`.

## Customising

Add problem areas in `config/topics.json` (query, required term groups, blueprint) and aspects in `config/aspects.json`. There is one proposal per problem area and at most two per day, so **new proposals stop once the 14 shipped areas are covered**. Add areas to get more.

See [TESTING.md](TESTING.md) for what was tested and the known limitations.
