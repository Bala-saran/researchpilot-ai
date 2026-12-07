# ResearchPilot AI

A research discovery dashboard that runs on GitHub alone: Python agents, GitHub Actions for scheduling, JSON/Markdown/PDF files as storage and GitHub Pages for hosting. No database and no required API key. Optional AI analysis uses the Google Gemini API; collection works fully without it.

**The repository ships with no research data.** The first workflow run collects real records. No sample research is included.

## What the "agents" are

They are independent Python modules. Discovery and Verification are always rule-based. Literature, Novelty, Project and Quality add Gemini analysis (`agents/ai/`) when enabled.

| Agent | File | What it does |
|---|---|---|
| Orchestrator | `agents/orchestrator.py` | Runs the cycle, handles failures, validates, publishes |
| Discovery | `agents/discovery_agent.py` | Rotates 5 problem areas a day; queries arXiv, OpenAlex, Crossref, Semantic Scholar |
| Literature | `agents/literature_agent.py` | De-duplicates; quotes objective and limitation sentences from abstracts |
| Verification | `agents/verification_agent.py` | Checks arXiv ids, DOIs and URLs; assigns status |
| Novelty | `agents/novelty_agent.py` | Finds aspects rarely mentioned in screened abstracts; checks OpenAlex, GitHub, Zenodo |
| Project | `agents/project_agent.py` | Fills **pre-written blueprints** (`config/topics.json`) with gap evidence |
| Quality | `agents/quality_agent.py` | Rejects incomplete, duplicate or overclaiming proposals |

The provider interface is `generate(system, prompt, schema, max_output_tokens)`; another provider can be added beside `agents/ai/gemini.py`.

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

## Enabling Gemini (optional)

1. In [Google AI Studio](https://aistudio.google.com/apikey), create an API key **in a project with no billing account linked**, and check that its plan is not marked "Paid". The code cannot detect billing: a key from a billed project will be charged.
2. Repository **Settings → Secrets and variables → Actions → Secrets → New repository secret**: name `GEMINI_API_KEY`.
3. Same page, **Variables** tab: add `AI_ENABLED` = `true`.
4. Run **Actions → Daily research**. Then run `python scripts/owner_status.py` in your clone after `git pull`.

Never put the key in a file, commit or issue. The website has no way to call Gemini.

Google states that free-tier content is used to improve its products. This pipeline sends only public paper text and the project's own topic descriptions.

### Environment variables (set as Actions Variables, except secrets)

| Name | Default | Meaning |
|---|---|---|
| `GEMINI_API_KEY` | none | **Secret.** |
| `AI_ENABLED` | off | Must be `true` |
| `AI_PROVIDER` | `gemini` | Only `gemini` is implemented |
| `GEMINI_MODEL` | `gemini-3.5-flash` | Must be listed in `config/ai.json` |
| `AI_MAX_REQUESTS_PER_RUN` | 12 | Includes retries |
| `AI_MAX_REQUESTS_PER_DAY` | 20 | Counted by this repository, by IST date |
| `AI_MAX_PAPERS_PER_RUN` | 8 | Also limited to requests per run minus 3 |
| `AI_MAX_INPUT_TOKENS` | 12000 | Approximate: 4 characters per token |
| `AI_MAX_OUTPUT_TOKENS` | 8192 | Includes thinking; raise it if responses are rejected |
| `AI_FULL_TEXT` | off | `true` reads arXiv HTML full text when available |
| `SEMANTIC_SCHOLAR_API_KEY` | none | Optional **secret** |
| `OPENALEX_API_KEY` | none | Optional **secret** |

Your actual Google quota is shown in AI Studio and may be lower than these defaults. On a rate limit the run pauses AI, keeps papers queued (`data/usage/queue.json`) and carries on.

**Models:** `config/ai.json` lists models that had a free tier on Google's pricing page on 5 December 2026, with list prices for estimates. Before adding a newer one, confirm its free tier and price on that page.

**Evidence rules:** each extracted statement needs a quote found in the analysed text, and its numbers must appear there, or it is dropped. This does not prove the summary is right. AI gaps are always hypotheses and AI proposals always need manual review.

**Manual validation notes:** edit `data/validation_notes.json`:
```json
{"GAP-0123456789ab": {"status": "Checked, still open", "note": "...", "reviewer": "Name", "date": "2026-12-10"}}
```

## Public website and owner monitoring

The website is built by `scripts/build_site.py`, which copies only an allow-list of research fields. Usage records, the AI cache, queues, model names, run errors and schemas are not published. The build also strips operational sections from reports and rebuilds report PDFs.

There is no owner web page. Monitor with `git pull && python scripts/owner_status.py` and the Actions tab.

**This only protects the website.** In a public repository, anyone can still read the code, data files and Actions logs. Hiding those requires a private repository, and GitHub Pages from a private repository needs a paid GitHub plan.

Pages must use **Source: GitHub Actions**. "Deploy from a branch" would publish the raw files.

Preview the public site locally:
```bash
python scripts/build_site.py _site
python -m http.server 8000 --directory _site
```

## Run locally

```bash
pip install -r requirements.txt -r requirements-dev.txt
python -m pytest -q
python scripts/run_daily.py                  # or: --topics crop-advisory phishing
python scripts/generate_report.py
python scripts/validate_data.py
python scripts/deduplicate.py
python scripts/owner_status.py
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

Add problem areas in `config/topics.json` (query, required term groups, blueprint) and aspects in `config/aspects.json`. Without AI there is one blueprint proposal per problem area (16 shipped) and at most two per day. With AI there can be one more per area, at most one per run. Website domains are listed in `data/domains.json`; the saved workspace stays in each visitor's browser.

See [TESTING.md](TESTING.md) for what was tested and the known limitations.

## Project Finder

Pages: `#/finder` (landing), `#/finder/browse`, `#/finder/guide`, `#/idea/<id>`, `#/plan/<id>`.

- `config/ideas.json`: student metadata for each problem area in `config/topics.json` (same keys). Add an idea by adding both entries.
- `agents/finder.py`: attaches collected papers, quoted limitations and gaps when the site is built. It makes no AI requests; it reuses stored analyses and falls back to rule-extracted quotes.
- `schemas/idea.schema.json`: checked by `validate_data.py` and the build. A reference to an unknown paper stops the build.
- `data/ideas/ideas.json` exists only in the built site, so it is never committed or stale.

Novelty labels are rule-based: **Limited evidence** (fewer than 3 related papers), **Potential research opportunity** (a gap backed by quoted limitations, or quotes from at least 2 papers), **Existing work found** (8 or more related papers or a crowded gap), otherwise **Needs further investigation**. Every idea shows "Human validation required" until you add a note, keyed by idea id, in `data/validation_notes.json`.

Verify dataset links and licences periodically.


## Daily project discovery
Daily, with several scheduled attempts; intended 07:00 IST, the workflow also runs `scripts/run_discovery.py`: it collects fresh evidence, optionally asks Gemini for up to five new project proposals, publishes only those that pass every validation gate, and attaches new references, datasets and suggestions to existing projects without changing their original text. See `docs/` (architecture, Gemini setup, data schema, workflow, limits, recovery).
