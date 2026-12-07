# Data schema

## Existing data (unchanged)
| Path | Content |
|---|---|
| `config/topics.json` | 30 problem areas with a project blueprint each (also the curated projects' base text) |
| `config/ideas.json` | Curated project metadata keyed by topic id (difficulty, months, budget, skills, datasets, links) |
| `data/papers/archive/YYYY-MM.json`, `papers.json` | Collected papers (`paper.schema.json`) |
| `data/analyses/` | Per-paper AI analyses, insights, cache |
| `data/research_gaps/gaps.json`, `data/projects/projects.json` | Gaps and project proposals from the research pipeline |
| `data/metadata/` | Runs and `last_updated.json` |
| `data/usage/` | AI request counts |
The 30 curated projects are `IDEA-<topic id>`. Their fingerprints are in `data/discovery/curated_baseline.json`.

## New: `data/discovery/`
Common fields on every record: stable `id`, `created_at` (or `date`), origin, status.
| File | Records |
|---|---|
| `generated.json` | AI-discovered projects: full idea record (`schemas/idea.schema.json`) plus `origin: "ai-generated"`, `validation_status`, `publication_status`, `created_at`, `discovery_source[]`, `discovery{date, run_id, scores, total, confidence, evidence_quality, sources[], source_checks}` |
| `updates.json` | Update history (`schemas/update.schema.json`): `idea_id`, `kind` (reference, repository, dataset, technology, application, limitation, improvement, opportunity), `text`, `origin` (`rule-matched` or `ai-suggested`), `reason`, `quote`, `source{id,title,url,kind}`, `date`, `run_id` |
| `evidence.json` | Collected evidence: `id`, `kind`, `title`, `url`, `summary`, `source`, `published`, `topic_ids`, `collected_at`, `first_seen`, `last_seen` |
| `rejected.json` | Internal only: proposal, `reasons[]`, gate results, scores |
| `runs.json` | One record per run: collectors health, counts, `status` (success / partial / failed), errors |
| `status.json` | `last_attempt`, `last_success`, `last_success_date`, `last_status`, AI state |
| `curated_baseline.json` | Fingerprints of the 30 curated projects |

A generated project's id is `IDEA-ai-<hash of its normalised title>`; update ids are hashes of project + evidence (+ suggestion), so repeats are ignored. Curated projects get `origin: "curated"`, `updates[]` and `last_update` added at build time from `updates.json`; their original fields are never rewritten.
Public site: `data/ideas/ideas.json` (projects with updates) and `data/discovery/public.json` (sanitised status, run counts, signals). Rejected proposals, `status.json` details and error text are not published.

## Generated idea (on-demand)
Defined by `schemas/generated-idea.schema.json`; returned by the Worker, stored only in browser `localStorage` key `rp-generated-ideas` as `{id, query, savedAt, idea}`. Never written to `data/`. Evidence items carry ids P/R/D that must correspond to sources the backend searched.

## Freshness (`data/metadata/freshness.json`, public, built at deploy time)
`state` (`awaiting|current|failed`), `stale_after_hours`, `site_built_at`, `last_checked`, `last_published`, `last_attempt`, `latest_source_date`, `last_run{date,status,new_research_items,new_gaps,proposals_accepted,project_updates,sources_checked,sources_unavailable[],nothing_new}`. Counts and friendly source names only; no errors, logs or model details. Produced by `agents/freshness.py`.
