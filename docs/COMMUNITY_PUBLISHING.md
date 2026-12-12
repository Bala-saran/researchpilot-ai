# Community publishing: architecture and storage trade-offs

Status: implemented locally and tested with mocks. **Not deployed, not tested against live Cloudflare or Gemini.**

## What it does

A visitor generates an idea with the Gemini generator and has seen the notice that accepted, unique ideas may be published publicly. The Worker then:

1. Validates the idea against the full schema and the existing quality rules (unchanged).
2. Compares it with the **curated** and **daily-research** projects (`data/ideas/ideas.json`, fetched by the Worker) and with every **community** project already stored (checked inside the authoritative store).
3. Validates references (at least 2 kept, at least 1 paper, at least 1 reachable URL) and screens the text for personal data.
4. Computes an explainable quality score; publishes automatically if every mandatory check passes and the score reaches `publishing.min_score`. No manual approval.
5. Returns a `publication` object. "Idea generated" (`ok: true`) and "published" (`publication.status === "published"`) are separate.

Statuses: `generated` (idea made, not eligible or not requested; `reasons` say why), `validated` (all checks passed, publishing paused by the operator), `published`, `duplicate` (with the matching projects), `failed_to_publish` (eligible, but storage failed or a safety cap was hit). Only `published` changes any count.

## Storage options considered

| Option | Atomic publish | Concurrent safe | Public read | Backups | Verdict |
|---|---|---|---|---|---|
| **KV only** | No. `get` then `put` can interleave; no compare-and-swap; reads are eventually consistent (up to ~60 s) | No: two similar ideas can both pass the duplicate check | Good | Manual | Rejected as the authority. Fine as a cache |
| **GitHub API commit** (Worker writes `ideas.json`) | Yes per commit (sha check) | Retries needed on 409 | Needs a rebuild/deploy before visitors see it (minutes) | Git history | Needs a write token on the Worker (larger blast radius), triggers Pages rebuilds, slow. Not chosen |
| **Durable Object (one instance, SQLite-backed)** | Yes: one instance processes publishes one at a time, storage writes in one `put` are atomic | Yes: duplicate check and write happen in the same serialised section | Via Worker + KV cache | Export endpoint + public JSON backup script | **Chosen as the authority** |
| D1 | Yes (transactions) | Yes | Via Worker | Built-in export | Also valid. A DO needs no schema or SQL migrations and keeps the duplicate check and write in one place. Revisit if records need querying |

### Chosen design

```
Browser ──POST /generate (publish:true)──▶ Worker ──▶ Gemini (1 call)
                                            │ validate, quality, catalogue check, references, PII screen, score
                                            ▼
                                  ProjectRegistry (Durable Object, single instance)
                                  serialised: duplicate check vs community records ─▶ one atomic put
                                            │ then refreshes the KV read cache (inside the same serialised section)
                                            ▼
Browser ◀──GET /projects──── Worker ◀── KV `public:projects` (cache, 10 min TTL) ◀── DO list on a miss
```

* **Authority:** `ProjectRegistry` Durable Object (`REGISTRY` binding, SQLite-backed class, migration `v1`). Records are keys `p:<id>`; the public count is derived from the stored records, never a separate counter, so it cannot drift.
* **Concurrency:** all writes pass through one in-class promise queue, so correctness does not rely on Cloudflare's input gates. Two simultaneous ideas with the same or similar content: exactly one is published, the other gets `duplicate`.
* **Idempotency:** id = `COM-` + first 12 hex of SHA-256 of the normalised title. Re-submitting the same title returns the existing record (`published`, `existing: true`) and does not change any count.
* **Atomicity and recovery:** a publish is a single `storage.put` of one record, so a crash leaves either the full record or nothing. The KV cache is rebuilt from the DO on any miss, so a failed cache refresh never loses data.
* **Public read:** `GET /projects` serves the KV cache, falling back to the DO. Public data only: no queries, IPs, sessions or keys are stored in records.
* **Backup and restore:** `scripts/backup_community.py` downloads the public list to a dated JSON file (no secret needed). `POST /admin/import` (needs the optional `ADMIN_TOKEN` secret; returns 404 if unset) re-inserts records from a backup, validating each one and skipping existing ids.
* **Caps:** `publishing.max_per_day` and `publishing.max_total` bound abuse and payload size. `GET /projects` returns full records, which is fine up to the cap; the scale-up path is paging plus a per-project endpoint.

### Privacy screening, URL safety and restore limits (review fixes)

* **Privacy.** Before any outbound request the Worker screens every string of the idea (all fields, nested lists and objects), every reference field (id, kind, title, url, source, year) and the visitor's topic. It screens the exact public record again before saving, and the Durable Object screens the complete record a third time (every value and every key, including ids, dates and the verification text) on publish and on restore. Patterns: email addresses, phone numbers, credentials or tokens in links, API-key shapes (Google, OpenAI-style, GitHub, AWS, Slack), bearer tokens and JWTs, private-key blocks. A hit blocks publishing and names only the *kind* found, never the value. This is best-effort pattern matching. It does not detect names, addresses, free-text confidential content or secrets in unknown formats, and the site notice says so.
* **URL safety.** `safeUrl()` runs before every outbound reference check: https only, no credentials, no explicit port, no IP literals of any kind (decimal, octal, hex and IPv6 forms are normalised by the URL parser and refused), no `localhost`, single-label or internal suffixes (`.local`, `.internal`, `.lan`, `.corp`, `.home.arpa`, ...), no public wildcard-DNS names that map to private IPs (nip.io, sslip.io, ...). Redirects are followed by hand (at most 3), and each `Location` goes through the same check *before* it is requested. Unsafe references are never requested and never published. The store also refuses records whose reference links are not safe.
* **Restore capacity.** `max_total` applies to existing plus imported records together. A backup with more than `max_total` entries is refused whole; otherwise new records are accepted in order until the limit is reached and the remainder is reported as `over_capacity`. Already stored ids are `skipped` (idempotent). The registry can never exceed `max_total` through publishing or restore. Restores are written in batches of 100 because storage accepts at most 128 keys per write; each batch is atomic and an interrupted restore is completed by running it again.

### Known limits

* The catalogue (curated + daily) is fetched from the published site and cached for an hour. A daily project published in the last hour might not be seen by the check; the DO still prevents community duplicates exactly.
* Reference "reachable" checks depend on third-party sites; some block automated requests, so the rule is "at least one reachable", and the threshold is configurable.
* Similarity is keyword based (Jaccard on title and on problem+solution), the same method already used for the catalogue. It catches near-duplicates, not every paraphrase.
* The DO is one global instance: fine at this volume (a few dozen generations per day, capped), not designed for thousands of writes per second.
* URL safety cannot see DNS: a public-looking hostname that resolves to a private address (DNS rebinding) is not detected by the Worker itself. Cloudflare Workers cannot reach private networks, which is the real protection, but that was not tested here.
* Redirect handling uses `redirect: "manual"`; the behaviour of the live Workers runtime with it was not tested here (mocks only).
* Screening is pattern based (see above); it is not a guarantee that no confidential information is published.
* Not verified: a real deploy, live DO migration, KV propagation timing, live Gemini output passing every check.

## The publishing switch (verified in code and tests)

* Read by `publishingMode(env)` in `worker/src/index.js` **on every request**; nothing is cached inside the Worker.
* Publishing is **on only if** the KV key `ctl:publish` (namespace `GEN_KV`) is exactly the string `on`. Missing, any other value, or a KV error means **off** (fail closed). The shipped `wrangler.toml` does not set it.
* Environment variable `PUBLISH_ENABLED="false"` is a hard override that forces it off. Because the existing variables live in `wrangler.toml`, changing a variable needs a redeploy (and a dashboard edit would be overwritten by the next deploy). That is why the everyday switch is the KV key.
* Turn on: `npx wrangler kv key put --binding GEN_KV --remote "ctl:publish" "on"` (check the flag spelling with `npx wrangler kv key put --help` for your wrangler version), or add the key in the Cloudflare dashboard under the KV namespace. Turn off: put `off` or delete the key.
* KV is eventually consistent: a flip can take up to about a minute to be seen everywhere. No Worker redeploy is involved.
* While off: ideas are still generated and checked; the response status is `validated` (or `generated` with reasons). Already published projects stay public and counted. `GET /projects` reports `"publishing": "on" | "off"` and the generator page says publishing is paused.

## Recommended first deployment: publishing OFF, then verify, then enable

1. Review the diff, then deploy the Worker (your approval). The migration `v1` creates the Durable Object class; the registry instance is created on first use. Publishing is off because `ctl:publish` is not set.
2. Verify with publishing off: `GET /projects` returns `ok:true, count:0, publishing:"off"` (this also creates the registry); the site dashboard shows Community generated 0 and Total 30; generate one idea and expect "Idea generated, not published" (`validated`) with nothing added; the existing generator still works.
3. Deploy the frontend (GitHub Pages) and check Browse, the dashboard and the generator page notice ("Publishing is currently paused").
4. Enable: set `ctl:publish` to `on`. Generate one idea; expect "Successfully published", then `GET /projects` count 1, dashboard Total 31, Community 1, Browse shows it, repeating the same idea shows "Already in the public repository" with no count change.
5. Take a first backup: `python scripts/backup_community.py`.
6. Rollback at any time: set `ctl:publish` to `off`. Published records stay; to remove one, use the Durable Object storage tools (no delete endpoint exists by design).

## Deploy checklist (needs your approval; nothing was done)

1. `wrangler.toml` now declares the `REGISTRY` Durable Object binding and migration `v1`. A normal `wrangler deploy` applies it. Review the diff first.
2. Optional: `wrangler secret put ADMIN_TOKEN` (only for restore).
3. After deploying, test: `GET /projects`, then generate an idea on the site and watch `publication.status`.
4. Publishing stays off until you set `ctl:publish` (see above).
