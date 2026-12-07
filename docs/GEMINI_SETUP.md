# Gemini setup

Discovery works without Gemini (it still collects evidence and attaches rule-matched updates). Gemini adds new proposals and suggested additions.

## One-time setup (exact steps)
1. Create a key in Google AI Studio (https://aistudio.google.com/apikey). Use the free tier. Do not enable billing.
2. GitHub repository → **Settings → Secrets and variables → Actions → Secrets → New repository secret**. Name `GEMINI_API_KEY`, value = your key.
3. Same page → **Variables → New repository variable**:
   - `AI_ENABLED` = `true`
   - `GEMINI_MODEL` = a model listed in `config/ai.json` (optional; default `gemini-3.5-flash`)
   - `DISCOVERY_ENABLED` = `true` (set `false` to switch discovery off)
   - optional `AI_MAX_REQUESTS_PER_DAY` (default 20); discovery adds at most 3 requests on top
4. **Settings → Pages → Source: GitHub Actions**.
5. **Actions → Daily research → Run workflow** once to test. Tick "Run project discovery again" if you want to rerun the same day.

The key is read only inside the workflow. It is never written to files, logs or the website; `validate_data.py` scans for key patterns before every commit.

## Safe verification (I could not call Gemini from my environment)
Locally, with Python 3.12 and `pip install -r requirements.txt`:
```
export GEMINI_API_KEY=...   AI_ENABLED=true
python scripts/run_daily.py          # optional: fill papers first
python scripts/run_discovery.py --dry-run
```
`--dry-run` collects, calls Gemini, validates and prints the summary and titles; it writes no discovery data (the AI usage counter and answer cache are still updated). Check: `ai` is `ok`, `candidates` > 0, and each rejected one has a reason. Then run without `--dry-run`, open `data/discovery/generated.json`, and read the sources behind each published project.
If `ai` shows `paused: ...`, the model name, key or daily limit needs attention; the run is still safe.

## Turning things off
- Discovery only: variable `DISCOVERY_ENABLED=false`.
- Gemini only: `AI_ENABLED=false` (collection and rule-matched updates continue).
- Everything scheduled: Actions → Daily research → ⋯ → Disable workflow.

## Key reuse for the on-demand generator
The generator Worker uses the same `GEMINI_API_KEY` value (copied once by the `Deploy generator backend` workflow into a Worker secret). Features are separate but share the model list and key. Daily discovery: `DISCOVERY_MAX_REQUESTS_PER_DAY` (default 3, own counter in `data/discovery/status.json`). Generator: own counters in Worker KV. Both draw on the same Google project quota; see API_COST_AND_LIMITS.md. See SECURE_BACKEND_SETUP.md.

## What has and has not been verified live
The existing SDK-based research pipeline did run against Gemini on 2026-12-05 (run records show AI `status: ok`, 7-8 papers analysed with the configured model), which shows the key and model name work for that path. The generator uses the REST endpoint with a JSON schema; that path, and the discovery proposal schemas, have **not** been called live. Treat them as unverified until the first real run.
