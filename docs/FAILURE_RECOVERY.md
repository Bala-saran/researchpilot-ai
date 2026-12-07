# Failure recovery

| Situation | What happens | What you do |
|---|---|---|
| A source is down or rate limited | That collector is marked not reached; others continue; earlier evidence is kept. Run = `partial` | Nothing; tomorrow retries |
| Gemini quota, key or model problem | AI paused; evidence and rule-based updates still saved; run = `partial`, not "successful" | Check the key, `GEMINI_MODEL`, limits; rerun with "force discovery" |
| Model returns invalid JSON | Rejected as invalid; nothing published | Rerun later |
| Proposal fails validation | Written to `rejected.json` with reasons; never published | Read reasons to tune `config/discovery.json` |
| Exception during a run | Run recorded as `failed`; no catalogue file is touched; earlier success time is kept | Read `runs.json` (`errors`) |
| Write fails part-way | `store.commit` restores every file already replaced; temp files are removed | Rerun |
| A JSON file is corrupt | Reading restores it from `<file>.bak`; if both are corrupt the run stops instead of starting empty | `git checkout` the file from history |
| Fewer records than before | Refused for generated, updates, runs, rejected (append-only guard) | Delete a record by hand only on purpose |
| Curated project missing from config | Run stops with an error | Restore `config/ideas.json` / `topics.json` |
| Same day run twice | Second is skipped | Use "force" only to retry |

**Unpublish a wrong AI project:** remove its record from `data/discovery/generated.json` (and its updates from `updates.json`), commit. **Roll back a bad day:** `git revert` the "research: daily update" commit. `.bak` files are ignored by git; Git history is the durable backup.
**Disable everything:** see `GEMINI_SETUP.md`, "Turning things off".

## Generator failure modes
| Failure | Behaviour |
|---|---|
| Worker/endpoint unset or down | Button disabled/"not available"; search of the catalogue still works |
| Gemini 4xx (502 `upstream_rejected`) | Response carries `upstream_http` and `upstream_reason` (Google error identifiers only); same codes in Workers Logs; diagnose with `node worker/diagnose-gemini.mjs` (see SECURE_BACKEND_SETUP.md) |
| Gemini timeout/error/invalid JSON | Safe generic error, retry offered, no partial idea shown or saved |
| Evidence source down | Generation continues; the idea carries no verified items from that source |
| Rate/daily limit hit | `too_many_requests` message with when to retry |
| KV unavailable | Request refused as not configured rather than running unmetered |
| Need to stop spending | `GENERATOR_ENABLED=false` in Worker vars, or empty `endpoint` and redeploy |

## Daily publication failure modes
| Failure | Behaviour |
|---|---|
| Scheduled run dropped or late | Runs at 16:30, 19:30 and 22:30 UTC (evening before), 01:30 UTC and 07:30 UTC; each skipped if the IST day is already complete; the morning update is likely, not guaranteed |
| Research done, discovery failed | Next run retries discovery only |
| All research sources down | Run recorded `failed`; no data changed; site shows the last successful time and a failed notice |
| One source down | Run `partial`; that source listed as not reachable; others used |
| Tests fail | Research update continues (data gates are validation, trial build and `verify_site.py`), and the run is marked failed at its last step so it is visible |
| Data validation, trial build or `verify_site.py` fails | Nothing is committed; last good data stays on `main`; job fails visibly; next catch-up run retries |
| Pages build fails | Previous live site untouched |
| Deployment fails after a good commit | Next run sees the live site is older than the data (`site-stale`) and redeploys |
| No new research | Checked time moves, published time does not; nothing fabricated |
| Worker Gemini call fails | One request only, never retried automatically; user may press retry |
