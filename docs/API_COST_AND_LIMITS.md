# API cost and limits

Free tier only. Nothing here enables billing or switches to a paid model; a model not listed in `config/ai.json` disables AI.

| Limit | Default | Where |
|---|---|---|
| Discovery requests per run | 3 (normally 2 used) | `config/discovery.json` `limits.requests_per_run` |
| Requests per day (shared with the paper analysis) | 20 + 3 | `AI_MAX_REQUESTS_PER_DAY`, `config/ai.json` |
| Input / output tokens per request | 12,000 / 8,192 | `AI_MAX_INPUT_TOKENS`, `AI_MAX_OUTPUT_TOKENS` |
| Evidence items per prompt | 45 | `limits.evidence_in_prompt` |
| URL checks per proposal | 3 | `limits.url_checks_per_proposal` |
| GitHub search | token from the workflow, 4 repos per topic, 5 topics per run | `evidence` block |
| Zenodo | 3 datasets per topic; paced at 2 s | `common.Http` |
| Semantic Scholar | paced at 3 s; optional key | `common.Http` |

**Reuse:** identical prompts are answered from the cache (`data/analyses/cache.json`) with no request. Evidence is kept 60 days and not re-collected unseen.
**Stopping:** on HTTP 429, 403 or repeated failure the service pauses for the rest of the run; discovery records `paused` and keeps what it collected. Retries stop at 3 attempts.
**Monitoring:** token counts and an estimated list-price figure per day are in `data/usage/usage.json` (prices in `config/ai.json`, last checked 2026-12-05; on the free tier the real charge is zero). The website shows only a generic AI status.

## On-demand generator limits (separate from discovery)
| Limit | Default |
|---|---|
| Per IP | 3 per 10 min, 8 per day |
| Per session | 6 per day |
| Global | 40 per day (kill switch `GENERATOR_ENABLED`) |
| Query length / body | 200 chars / 4 KB |
| Output tokens / timeout | 6000 / 40 s |
| Cache | 24 h for identical queries |

Discovery uses its own allowance (3 requests/day, 1 per run default). Neither raises the other silently; raising any limit is an explicit config edit. Both share one Gemini project quota, so heavy generator use can exhaust the free allowance the daily run needs — keep the global cap modest. The actual free-tier daily limit for the chosen model is not known from here; check Google AI Studio. Worst case at defaults: 40 generator + 3 discovery = 43 Gemini requests/day. Cloudflare Worker free plan: 100,000 requests/day, ~1,000 KV writes/day. No paid service is needed.

## Retries and quota accounting
- Generator Worker: exactly one Gemini request per generation; no automatic retry (earlier version retried once, which could have doubled usage; removed and tested). Worst case is the 40/day cap = 40 requests.
- Discovery / research pipeline: every attempt, including retries after a 429/5xx, is counted against the per-run and per-day budgets before it is sent (max 3 attempts).
- Catch-up cron runs are skipped when the day is already complete, so they add no requests.
- Both features draw on one Google project quota; the counters are separate, the quota is shared.
