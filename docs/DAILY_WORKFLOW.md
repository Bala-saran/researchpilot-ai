# Daily workflow

`.github/workflows/daily-research.yml`. GitHub cron is UTC-only. **Exact publication at 07:00 IST cannot be guaranteed**: GitHub starts scheduled runs late (in this repository ~8 h late, twice observed) and may skip some.

| Cron (UTC) | IST | Role |
|---|---|---|
| `30 16 * * *` | 22:00 (evening before) | safety: if GitHub delays it by 2 h or more it lands in the new IST day |
| `30 19 * * *` | 01:00 | early safety run |
| `30 22 * * *` | 04:00 | early safety run |
| `30 1 * * *` | 07:00 | primary (the intended time) |
| `30 7 * * *` | 13:00 | late catch-up / retry |

Which run wins: the first one that **starts inside a new IST day and completes**. With no delay that is the 01:00 IST run; with GitHub's observed ~8 h delay the evening runs (16:30 and 19:30 UTC) land around 00:30 UTC and 03:30 UTC (06:00 and 09:00 IST) and the 01:30 UTC run lands mid-afternoon. So the morning update is **likely but not guaranteed**; the site's own staleness notice is the backstop. Every later run for that IST day exits at the guard.

## Lock and guard (how duplicates are prevented)
- **The lock is the workflow `concurrency: research-data` group (`cancel-in-progress: false`)**, shared with the weekly report. GitHub runs one job at a time in the group; a queued run starts only after the running one ends. (GitHub keeps one pending run and drops older pending ones, which is safe because each run re-evaluates the day.)
- **The guard is not a lock.** `scripts/pipeline_guard.py should-run` is the first step after checkout, before the tests, any collection or any Gemini request. Because the queued run checks out *after* the first run pushed its result, the guard sees the first run's record. It decides per part: research needed unless today's IST run is `success`/`partial`; discovery needed unless today's discovery run is `success`/`partial` (and `DISCOVERY_ENABLED` is not `false`). A skipped part makes no request, so duplicates spend no Gemini quota.
- **Recovery:** a day is "done" only when a completed record exists. A failed run (all sources down, crash, rejected by the verification gate) leaves no done record, so the next scheduled run retries it. A failed discovery step is retried by the next run without repeating research. Manual runs ignore the guard on purpose.
- Remaining bound on spend regardless of runs: the per-day AI request limits (research `AI_MAX_REQUESTS_PER_DAY`, discovery `DISCOVERY_MAX_REQUESTS_PER_DAY`).

## Gates: what blocks and what does not
| Gate | Blocking? |
|---|---|
| `scripts/validate_data.py` (schemas on all data) | **Blocking**, before commit |
| Trial `build_site.py` into a temp folder | **Blocking**, before commit |
| `scripts/verify_site.py` on the built site: required files and parsable JSON, 30 curated projects present and fingerprints equal to `curated_baseline.json`, no generated or community ideas in the built static catalogue (community projects are served live by the Worker), no private paths, no secret-looking text, valid `freshness.json` | **Blocking**, before commit **and** again in `pages.yml` before upload |
| Pages build, `deploy-pages`, live confirmation | A failed build/deploy never replaces the live site |
| Full `pytest` suite | **Non-blocking** (`continue-on-error`) so a code or test problem cannot silently stop research updates; **but** the last step of the job fails the run (red, `::error`, step summary) whenever the suite failed, so it can never look like a green test run |
The test suite checks the code, using synthetic data; the blocking gates check the real data and the real built output, which is what production safety depends on. Corrupt or unsafe data therefore cannot be published just because pytest is non-blocking. A code change that breaks the verification gate stops publishing loudly (a failed run), not silently.

| Step | Where |
|---|---|
| 1 Trigger | schedule or manual "Run workflow" |
| 2–3 Collect and de-duplicate | `run_daily.py` (papers) and `run_discovery.py` (repos, datasets, announcements) |
| 4–5 Evidence to Gemini, up to five proposals | `engine.run` (one request; second request for suggested additions) |
| 6–7 Validate and publish | `validate.check`, then `store.commit` |
| 8 Update existing projects | rule matching, then grounded AI suggestions |
| 9 Save history | `runs.json`, `status.json` |
| 10 Verify | `validate_data.py`, trial `build_site.py`, `verify_site.py` (all blocking; see Gates) |
| 11 Commit | `git add data reports literature-reviews references`; every completed or failed run adds a run record, so there is normally one small commit per day |
| 12 Deploy | `pages.yml` (the only deployment), when a commit was pushed **or** the live site was built before the newest committed research or discovery run (`pipeline_guard.py site-stale` compares live `site_built_at` with the latest `finished_at`) |
| 13 Confirm | `pages.yml` fetches the live `freshness.json` and checks `site_built_at` equals the build just deployed |

**Concurrency:** group `research-data` with no cancellation, so two runs never overlap.
**Idempotency:** a run that finished with `success` is skipped for the same IST date unless forced. Stable ids mean a forced rerun adds nothing twice. A `partial` run (AI paused or a source down) is not marked successful, so a manual rerun that day can complete it.
**Timeouts:** job 45 min, discovery step 20 min, HTTP 30 s with retries, AI 120 s with retries.
**Failure isolation:** discovery has `continue-on-error`; a failure is recorded in `runs.json` and the research update still commits.
**Tracking:** `last_attempt` is written before work starts; `last_success` only on success.
**Manual run:** Actions → Daily research → Run workflow (optional "force discovery").
**Local:** `python scripts/run_discovery.py [--dry-run] [--force]`.


## How the website gets today's data
1. The job commits new data to `main` using the job's own token (`contents: write` on that job only).
2. A push made with `GITHUB_TOKEN` does **not** trigger other workflows, so the deploy is called directly (`workflow_call`) from this workflow. There is no second deployment mechanism.
3. `pages.yml` builds the site from `main` (atomic: built beside the target and swapped only on success, so a failed build never damages the previous output) and `deploy-pages` publishes it. A failed build or deployment leaves the previous live site in place.
4. The build writes `data/metadata/freshness.json`, which the page header and the **Daily research update** panel read.

## What the website shows (IST)
- **Last successful check**: latest completed run (sources reached). Moves every successful day.
- **Last published**: latest completed run that actually changed content (new papers, gaps, proposals, discovery items, updates). Does not move on quiet days.
- Newest source publication date (real dates from the sources), new items, project updates, proposals accepted, sources checked, sources not reachable, site build time.
- Wording: "No qualifying new research was found" on quiet days; "latest research check failed, showing the last successful update" after a failed run; "has not been refreshed since …" when the last check is older than 36 hours (judged in the visitor's browser, so it works even if the workflow never runs again).

## Why the site could show yesterday's update (investigation)
Repository history shows the bot's daily commit at 09:13 UTC on 12-06 for a 01:17 UTC schedule (7 h 56 m late) and the weekly report at 20:56 UTC for a 12:47 UTC schedule (8 h 09 m late). The most likely cause of the stale morning display is therefore GitHub's scheduled-run delay (the run lands in the afternoon IST), not a missing run; Actions logs were not accessible from here, so this is strongly indicated but **not verified**. Defects found in the workflow and fixed: (a) `pytest` was a hard gate in front of the data run, so any failing test silently stopped all research updates; it is now reported but non-blocking; (b) a single cron with no safety runs meant one late or dropped scheduled run left the morning site stale; (c) a failed deployment was never retried because deploy only ran when new data was committed; (d) no confirmation that the live site matched the build; (e) "updated" conflated checked and published. GitHub also disables scheduled workflows after 60 days without repository activity; the daily bot commits are expected to keep the repository active, but that is not verified.

## Relationship to the generator
The daily workflow is unaffected by the generator: it is deployed separately and manually (`deploy-generator.yml`) and never runs on a schedule.


## Daily projects, community projects and duplicates

Every new daily proposal goes through these steps in one run (`agents/discovery/engine.py`), and nothing is published unless all pass:

1. **Validation:** eight gates (sources exist, minimum evidence, grounded quotes, text quality, supported claims, feasibility, technology relevance, live source URLs) plus a five-dimension score with a minimum total. The result is stored with the project.
2. **Duplicate check against all three sources:** curated and earlier daily projects (a duplicate becomes an *update* to the existing project), and the **published community projects**, read from the Worker's public `GET /projects` (read-only, no secret). A duplicate of a community project is recorded privately as rejected (`unique` gate) and nothing is published or attached to it. The model is also shown the community titles so it avoids them.
3. **Fail-safe:** if the community list cannot be fetched (network error, HTTP 5xx, unusable answer, count mismatch), the run publishes **no new project** and spends no AI quota. Evidence collection and rule-based updates still happen, the run is `partial` (not `success`), and the next scheduled run the same day tries again. The public run history says the duplicate check was unavailable. A Worker without `/projects` (404, not yet redeployed) or without a store means "no community projects exist" and the run proceeds. The check can be turned off with `community_check.enabled = false` in `config/discovery.json`.
4. **Storage and display:** accepted projects are appended to `data/discovery/generated.json`, the site build writes them into `data/ideas/ideas.json` with origin `ai-generated`, and the Project Explorer shows them to every visitor (filter "AI-discovered", dashboard "Daily research"). Tests: `tests/test_daily_e2e.py` and `tests/e2e/daily_visibility.mjs` (mocked services, real browser).
5. The other direction: the Worker's community publishing compares a visitor's idea with the published catalogue (curated and daily), refreshed hourly, so a daily project published in the last hour might not be seen by that check.
