# ResearchPilot AI — Final Production Audit Report

Base: origin/main `53f84ec` (re-fetched at packaging time; it advanced from `0a13a82` by one bot-generated weekly report, which does not touch any file in this change, and everything was re-tested on top of it). Nothing committed, pushed, merged, deployed or triggered; no secrets touched; no Actions or Cloudflare action taken.

## Verdict
**READY FOR USER-APPROVED DEPLOYMENT**, with these honest conditions: everything below marked NOT VERIFIED can only be confirmed by the first real runs after you deploy (section 9), and the exact reason the live site showed yesterday's update could not be proven from here (section 2).

## 1. Verified and passed (actually executed here)
| Check | Result |
|---|---|
| Python tests (pytest, all) | **97 passed, 0 failed** (78 earlier + 18 daily-publication/guard/gate tests + 1 Node-summary-parser test) |
| Worker tests (node:test, mocked) | **30 passed** (28 earlier + 2 new; one existing test updated, see 3) |
| Production build | OK, atomic; site has 30 ideas, all 30 curated |
| Browser, mocked backend, 1366 / 820 / 375 px | generator suite 117 checks passed; storage/duplicate/outage suite 24 passed; freshness-panel suite 53 passed; Finder regression 12 idea pages x 3 widths, no errors; 0 problems |
| Curated fingerprints | `engine.check_curated()` returns no drift; `config/ideas.json` diff vs origin = 0 lines |
| `validate_data.py`, `sync_worker.py --check` | pass |
| Secret scan (source, built site, patch, ZIPs) | clean (only `__pycache__` bytecode of a test fake key, excluded from all packages) |
| Patch on a fresh checkout of `53f84ec` | applies; tests pass there (see section 8) |

## 2. Why the website showed yesterday's update
Data flow: sources -> `run_daily.py` + `run_discovery.py` -> validate -> commit to `main` -> `pages.yml` build -> Pages deploy -> `freshness.json` shown. **Evidence from the commit history:** the daily workflow was scheduled for 01:17 UTC and its 12-06 data commit is stamped 09:13 UTC (7 h 56 m late); the weekly workflow was scheduled for 12:47 UTC and its commit (`53f84ec`, appeared on origin during this audit) is stamped 20:56 UTC (8 h 09 m late). So scheduled runs fire but GitHub starts them about 8 hours late; a 07:00 IST run lands mid-afternoon, which explains a site that still shows yesterday's update in the morning. Actions logs were not accessible (GitHub API denied), so this is strongly indicated but **NOT VERIFIED**; the delay may vary day to day. Concrete defects found in the actual workflow that can produce exactly this symptom, all fixed:
1. `pytest` ran as a hard gate before the data run: any failing test silently stopped the daily update. The full suite is now non-blocking, but (a) it fails the run at the last step so it is visible, and (b) production safety is carried by blocking gates on the real data and output: `validate_data.py`, trial build, and the new `scripts/verify_site.py` (required files, curated fingerprints and presence of all 30, no private paths, no secret-looking text, no generated ideas in the catalogue, valid freshness file), run before the commit and again in `pages.yml` before upload.
2. A single cron with no safety net, on a platform that starts it ~8 h late. The same workflow now has five crons (16:30, 19:30, 22:30, 01:30 and 07:30 UTC = 22:00, 01:00, 04:00, 07:00 and 13:00 IST). The first run that starts in a new IST day and completes wins; later runs exit at the guard (no duplicate Gemini use). **A morning update is likely but not guaranteed, and exactly 07:00 IST is not claimed**: with GitHub's observed ~8 h delay the 16:30 and 19:30 UTC runs land at about 06:00 and 09:00 IST.
3. Deploy ran only when new data was committed, so a failed deployment was never retried. Now also deploys when the live site's `site_built_at` is older than the newest committed run.
4. No confirmation the live site matches the build. `pages.yml` now checks the live `freshness.json`.
5. The header said "Research updated" from one timestamp, hiding the difference between checked and published.
6. Unbuildable data could have been committed, making every later deploy fail. A trial build now precedes the commit.

## 3. Other issues found and fixed (with regression tests)
- Worker retried a failed Gemini call once, so one generation could consume 2 requests against the "40/day" cap. Retry removed (test: 5xx and network error -> exactly 1 call). The older test that pinned retry-once was updated to the new rule.
- Evidence text from OpenAlex/GitHub/Zenodo was not explicitly marked untrusted to the model; system prompt and user prompt now label topic and evidence as untrusted data (test).
- Saved ideas from `localStorage` were only filtered, not re-validated: tampered rows now go through the same normaliser, bad rows are dropped (browser test with corrupt JSON, `idea:{}`, string, null, markup in titles).
- `build_site.py` deleted the output folder before building; now builds beside it and swaps on success (test: failed build leaves the previous site intact).
- Generator deploy workflow: a wrong confirmation used to make the job silently skip; now it fails with a clear message; also refuses to deploy while the KV placeholder id remains. `.gitignore` gained `worker/.dev.vars`.

## 4. Security findings
- Frontend/public files contain no Gemini key, no endpoint secret; the only external origin is the Worker URL added to CSP `connect-src` at build. No key in browser storage (tested), logs, errors (tested with the key echoed in a mocked upstream error), ZIPs or patch.
- Key path: Actions secret -> env of one step -> `printf | wrangler secret put ... >/dev/null`; never echoed, never written to a file. Worker reads it only as `env.GEMINI_API_KEY`.
- CORS: browser requests need an allowed origin (`https://bala-saran.github.io`). Requests with no Origin header (curl, scripts) are not blocked by CORS, only by the limits below; that is inherent.
- Validation: body size 4 KB, query 200 chars, JSON only, schema validation of output, quality rules, evidence ids restricted to those actually searched, 24 h cache, 25 s source timeouts, 40 s Gemini timeout.
- Prompt injection: topic and evidence are labelled untrusted and passed as JSON data; output is schema-validated and cannot add links or evidence not searched. Residual risk: a model can still be influenced in free-text fields; the UI labels all generated content as AI suggestions.
- **Rate limits are best-effort, not atomic**: Cloudflare KV is read-then-write, so a burst of parallel requests can slip past per-IP/session/global counters. Hard guarantees would need Durable Objects (not implemented). The global cap is also bounded by Google's own quota.
- Public freshness data exposes only counts, timestamps and friendly source names (tested to exclude errors/model names).

## 5. Daily research publishing architecture
**Lock vs guard.** The lock is the workflow `concurrency: research-data` group (shared with the weekly report, `cancel-in-progress: false`): GitHub runs one job at a time; a queued run starts only after the earlier one finishes and checks out what it pushed. The guard (`pipeline_guard.py should-run`, first step after checkout, before tests, collection and any Gemini request) is read-only and decides per part whether research and/or discovery are still needed for the IST day. It is not an atomic lock by itself. Tests show two overlapping scheduled runs serialise and the second makes zero source requests; a failed day is retried; a failed discovery step is retried without repeating research.

Schedule `30 1 * * *` UTC = **07:00 IST** (GitHub cron has no timezone). Other crons: see section 2. Manual run supported (always runs). Steps: guard -> full tests (non-blocking, run turns red at the last step if they failed) -> research pipeline -> discovery (continue-on-error) -> validate -> trial build -> `verify_site.py` (blocking) -> commit scoped to `data reports literature-reviews references` -> deploy via `pages.yml` (single mechanism, called with `workflow_call`; pushes by `GITHUB_TOKEN` do not trigger it) -> confirm live. The live-site check compares the live `site_built_at` with the newest committed research **or** discovery run. A run that adds no content still commits a small run record (needed so "last checked" is truthful); no content is fabricated. Atomic writes and backups in the discovery store; the research pipeline validates all data before writing any file.

## 6. What the website displays (IST)
Header: "Checked <time> IST · Last published <time>" or the stale/failed/awaiting message. Panel "Daily research update" (home and Finder -> Discovery status): last successful check, last published, newest source publication date, new items, project updates, proposals accepted, sources checked, sources not reachable, site build time. States: current, quiet ("No qualifying new research was found"), failed (keeps last successful time), stale (>36 h, judged in the browser), awaiting.

## 7. Mocked versus live
Mocked and executed: all collectors, Gemini (both paths), Worker/KV, daily pipeline (new research published, no-new day, failed collection leaves data byte-identical, failed build keeps old site, timestamps move only after content changes, scheduled guard, stale-site detection), workflow YAML structure, browser flows with a mocked backend.
Live evidence that exists: the earlier SDK pipeline ran against Gemini on 2026-12-05 (run records: AI status ok). Nothing else was called live.
**NOT VERIFIED**: GitHub scheduled runs actually firing, `GITHUB_TOKEN` push permitted by branch protection, the new workflow YAML executing on GitHub, Pages deployment and the confirm step, Gemini REST `responseJsonSchema` with this schema, discovery proposals against live Gemini, live arXiv/OpenAlex/Semantic Scholar/GitHub/Zenodo/RSS (the five feed URLs may not exist; failures are recorded and skipped), Cloudflare deployment, KV free-tier behaviour, real Gemini free-tier daily quota (shared by daily research, discovery and the generator).

## 8. Packaging checks
Patch applies to a fresh checkout of `53f84ec` (and was earlier tested against `0a13a82`); full pytest passes in that checkout. Changed-files ZIP lists every changed/added file (no generated data except `data/discovery/curated_baseline.json`). Backup ZIP is `git archive origin/main`, untouched. No `__pycache__`, `.pytest_cache`, `.bak`, `.dev.vars` or secrets in any package.

## 9. Still required from you
Cloudflare (only for the generator): free account, KV namespace id into `worker/wrangler.toml`, Actions secrets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, run "Deploy generator backend" typing `DEPLOY`, set `endpoint` in `config/generator.json`, push. GitHub: existing secret `GEMINI_API_KEY`; optional `OPENALEX_API_KEY`, `SEMANTIC_SCHOLAR_API_KEY`; variables `RP_CONTACT_EMAIL`, `AI_*`, `DISCOVERY_ENABLED` (optional, `false` disables discovery), `DISCOVERY_MAX_REQUESTS_PER_DAY` (optional). Settings: Pages source = GitHub Actions; Actions allowed; if `main` is branch-protected, allow the Actions bot to push. No new paid service is required.

## 10. Deployment instructions
1. Review `daily-discovery-and-generator-final.patch` (GitHub Desktop: apply, review diff). 2. Commit and push yourself. 3. Actions -> Daily research -> Run workflow once; watch for green, then open the site and check the "Daily research update" panel shows today's IST time. 4. Next morning confirm a run for that IST day produced a commit before or around 07:00 IST (check its start time to see GitHub's actual delay). 5. Generator: follow `SECURE_BACKEND_SETUP.md`. 6. If anything misbehaves: `DISCOVERY_ENABLED=false`, `GENERATOR_ENABLED=false`, or revert the commit; the backup ZIP is the pre-upgrade source.

## 11. Known limitations
Best-effort limits (above); one shared Gemini quota; generator disabled until Cloudflare is set up; "Last published" reflects content included in the build, so if a deploy fails the site keeps the older value (correct, and it is then redeployed by the next run); a `partial` research or discovery day counts as done for scheduled runs (rerun manually to complete it); GitHub's start delay is outside our control and may exceed 8 h on some days; the staleness notice on the site is the backstop.

## 12. Windows test fixes (follow-up)
Three failures reported on a Windows checkout under `C:\\Users\\...\\ドキュメント\\Github Repository\\...`:
- `test_vocabulary_matches_the_frontend` and `test_frontend_origin_filter_and_updated_sort` embedded the absolute repository path inside JavaScript passed to `node -e`. Fixed: Node now runs with `cwd=ROOT` and requires `./frontend/js/finder-core.js` relatively; no absolute path is embedded anywhere in the tests (the same pattern in `test_freshness_frontend_logic` was fixed too). Assertions unchanged.
- `test_worker_test_suite_passes` expected the TAP line `# fail 0`, but newer Node prints `ℹ fail 0`. Fixed: the Node exit code is checked first, then a parser accepts `# `, `ℹ ` and ANSI-coloured forms and requires `fail == 0` and `pass == tests >= 28`. A new test, `test_worker_summary_parser_handles_every_node_output_format`, covers TAP, spec, ANSI and CRLF output, reports failures as failures and rejects output without a summary.
- All test subprocess calls that read Node output now decode as UTF-8 explicitly (Windows would otherwise use the locale code page).
Verified here (Linux) by running the full suite from `/tmp/ドキュメント/Github Repository/researchpilot-ai` (Japanese characters and a space): 97 passed, Worker 30 passed. **Not run on Windows itself**; please confirm on your machine with `set PYTHONUTF8=1` then `python -m pytest tests/ -v`.

## 13. Git audit follow-up (consistency fixes)
- Removed the outdated `docs/IMPLEMENTATION_REPORT.md` (it still said base `0a13a82`, 78/28 tests); this report supersedes it. The one reference to it in `ON_DEMAND_GENERATOR.md` now points here.
- Finder "Discovery status" page: removed the computed "Next scheduled" card and the "daily at 07:00 IST, a few minutes late" text; it now says "Scheduled daily; GitHub may start it hours late."
- README and the architecture diagram now say "daily, with several scheduled attempts; intended 07:00 IST", and the diagram's deploy step matches the workflow.
- Files that changed in this step: `frontend/js/finder.js`, `frontend/js/freshness.js` (panel footer also claimed "daily at 07:00 IST"; now "Updated daily; GitHub may start scheduled runs hours late"), `README.md`, `docs/DAILY_DISCOVERY_ARCHITECTURE.md`, `docs/ON_DEMAND_GENERATOR.md`, this report, and the removal above. `frontend/js/finder.js` and `frontend/js/freshness.js` are Windows-relevant (it is exercised by the Node-based tests), so **repeat the Windows verification**.

## 14. CI failures after the first push (follow-up)
**Failure 1, Daily research: `ModuleNotFoundError: No module named 'yaml'`.** Root cause: the new workflow tests (`tests/test_daily_publication.py`) import PyYAML to read the workflow files, but PyYAML was installed only on the development machine and was not listed in any requirements file, so the clean CI environment could not collect the tests. Reproduced exactly in a clean Python 3.12 virtualenv. Fix: `PyYAML>=6,<7` added to `requirements-dev.txt` (the workflow already installs `-r requirements.txt -r requirements-dev.txt` before `pytest`; a test now asserts that order). Regression test: every third-party module imported by `scripts/`, `tests/` and `agents/` must be declared in a requirements file. Also added `actions/setup-node` (Node 22) to the daily workflow because the test suite runs Node-based tests and should not depend on the runner image.

**Failure 2, Pages: `No module named 'agents.discovery'` in `scripts/verify_site.py`.** Root cause not proven. The code as packaged already inserted the repository root into `sys.path`, and the exact Pages steps (`pip install -r requirements.txt`, `build_site.py _site`, `verify_site.py _site`) succeed in a clean Python 3.12 environment built from a fresh clone of only the tracked files, from any working directory. The error therefore points at the checked-out repository itself: `agents/discovery/` (or the files that import it, since `build_site.py` imports the same package and must have run first) not being present or not matching on the remote, or another package named `agents` shadowing ours. **Please check on GitHub that `agents/discovery/` with all 7 files and the updated `scripts/build_site.py` are in the commit that failed.** What I changed so this class of problem is robust and diagnosable: `verify_site.py` now pins the repository root first on `sys.path`, evicts any foreign pre-imported `agents` package, and if `agents.discovery` cannot be imported it fails the gate with a precise message (expected path, whether the directory and `__init__.py` exist, what `agents` resolved to) instead of a bare traceback. The import is not skipped or hidden. Regression tests: runs from another working directory with a shadowing `agents` package on `PYTHONPATH`; reports an unimportable package as a failure; no required Python file is git-ignored.

Files changed in this step: `requirements-dev.txt`, `scripts/verify_site.py`, `tests/test_daily_publication.py`, `.github/workflows/daily-research.yml`, this report. Results: 101 Python tests (97 + 4 new), 30 Worker tests, all passing; the exact CI commands were run in clean Python 3.12 environments for both jobs.
