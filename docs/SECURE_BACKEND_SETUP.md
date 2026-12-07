# Secure backend setup (one time)

GitHub Pages is static, so it cannot hold a secret. The generator therefore needs a small server-side proxy. **Recommended: a Cloudflare Worker** — the free plan is enough, so **no paid service is required**. If you do not want a Cloudflare account, leave `endpoint` empty: the site then shows the generator as "not available" and nothing else changes. No insecure frontend-only fallback exists by design.

## Why the existing key is reused
The same Gemini key value in the repository secret `GEMINI_API_KEY` is reused; **no new key is created**. GitHub Actions secrets cannot be read by other platforms, so the key has to be copied into the Worker once. The workflow `Deploy generator backend` does that without you ever seeing or pasting the key.

## Steps
1. Create a free Cloudflare account. Note the **Account ID** (dashboard sidebar).
2. Create an API token (My Profile → API Tokens → "Edit Cloudflare Workers" template).
3. Create the KV namespace once (used for rate limits, cache, usage counters):
   `cd worker && npx wrangler kv namespace create GEN_KV` → paste the printed id into `worker/wrangler.toml` (`REPLACE_WITH_KV_NAMESPACE_ID`).
4. In GitHub → Settings → Secrets and variables → Actions add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. `GEMINI_API_KEY` is already there.
5. Actions → **Deploy generator backend** → Run workflow → type `DEPLOY`. It runs the mocked Worker tests, deploys, and stores the key as a Worker secret (never printed, never in a file).
6. Put the printed Worker URL + `/generate` into `config/generator.json` → `endpoint`; commit; the daily/Pages build then injects it and the matching CSP `connect-src`.
7. Check `https://<worker>/health` → `{"ok":true,"enabled":true}`.

Manual alternative to step 5: `cd worker && npx wrangler deploy && npx wrangler secret put GEMINI_API_KEY`.

## Worker settings
Secrets: `GEMINI_API_KEY` (required). Variables (wrangler.toml / dashboard): `GEMINI_MODEL` (must be in the free-tier list), `ALLOWED_ORIGINS`, `GENERATOR_ENABLED` (`false` = kill switch), optional `PER_IP_10MIN`, `PER_IP_DAILY`, `PER_SESSION_DAILY`, `GLOBAL_DAILY_LIMIT`, `MAX_OUTPUT_TOKENS`, `GEMINI_TIMEOUT_MS`, `SITE_BASE`, `IP_SALT`, `ALLOW_LOCALHOST` (local testing only).

## Security properties
Key only as a Worker secret; strict origin allow-list; body-size and query-length caps; per-IP, per-session and global daily limits; timeouts; schema-validated output; generic errors; IPs stored only as salted hashes.

## Local testing
`node --test worker/test/worker.test.mjs` (mocked, no network). For a live local run create `worker/.dev.vars` (git-ignored) containing `GEMINI_API_KEY=...` and `ALLOW_LOCALHOST=true`, then `npx wrangler dev`.

## Known limits
KV is not atomic, so limits are best-effort under bursts (Durable Objects would be stricter but are a heavier setup). Free KV allows about 1,000 writes/day; one generation uses about 4, so plan for roughly 200 generations/day maximum — the default global cap (40/day) stays well inside that. Disabling: set `GENERATOR_ENABLED=false` or clear `endpoint`.

## Troubleshooting: the generator answers 502 "The AI service rejected the request"
That exact message means the Worker reached Gemini and Gemini answered with a 4xx other than 429 (typically 400, 401, 403 or 404). The Worker does not return Google's message, but it now returns Google's **error identifiers** in the response (`upstream_http`, `upstream_reason`, for example `400` and `INVALID_ARGUMENT,API_KEY_INVALID`) and writes the same codes, nothing else, to Workers Logs (`[observability]` is enabled in `wrangler.toml`; without it the dashboard shows an empty trace). To test the exact payload from your own computer without exposing the key: set `GEMINI_API_KEY` in your environment, then run `node worker/diagnose-gemini.mjs`; it prints a small table of HTTP codes and identifiers and a plain-language reading.
| Identifier | Meaning |
|---|---|
| `API_KEY_INVALID` | wrong, rotated or revoked key in the Worker secret: re-run "Deploy generator backend" after fixing the GitHub secret |
| `FAILED_PRECONDITION` | free tier or billing not available for this project, region or model |
| `PERMISSION_DENIED` | key restrictions or the Generative Language API is not enabled |
| `NOT_FOUND` | model name not available to this key: change `GEMINI_MODEL` to another model in `config/ai.json` |
| `INVALID_ARGUMENT` without `API_KEY_INVALID` | the request or structured-output schema was rejected |
