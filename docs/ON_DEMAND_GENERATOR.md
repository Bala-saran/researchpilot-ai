# On-Demand AI Project Idea Generator

Located in **Project Finder → AI Project Generator**. It is separate from the daily discovery engine and from the curated catalogue.

## How a visitor uses it
1. Type a topic. The 30 curated projects (plus published daily discoveries) are searched first, locally in the browser, with synonym and related-technology matching. Typing never calls AI.
2. Matching projects are shown. If none match, or the visitor wants something different, the button **Generate a New Project Idea with AI** (or "Generate a different idea") is offered. Only a click sends a request.
3. The idea appears with 24 structured sections. Every section is labelled one of: **Verified evidence** (papers, repositories, datasets the backend actually found), **AI-generated suggestion**, **Estimate**, or **Not yet verified**. References, datasets and GitHub repositories appear only when verified.
4. Controls: Generate, Regenerate (asks for a different idea), Refine query, Copy project details, Save locally, Remove saved, Clear search, Return to search results.
5. Saved ideas live only in that browser's `localStorage` (`rp-generated-ideas`), appear under **Saved Ideas**, are never added to the public catalogue, statistics or dashboard, and are never labelled curated. No secret is ever stored in the browser.

States handled: loading with progress, success, empty, error with retry, quota/limit messages, duplicate warning (generated idea resembles an existing project) and similar-project recommendations.

## What the backend does (per request)
Validate input (length, size, JSON) → origin check → rate limits → cache lookup → collect real evidence (OpenAlex, GitHub, Zenodo; short timeouts, failures tolerated) → Gemini call with a JSON schema → schema + quality validation (invalid output is rejected, not shown) → keep only evidence ids that were actually searched → duplicate check against the published catalogue → return. Errors are generic; no key, model name or internal detail is returned.

## Source of truth
`schemas/generated-idea.schema.json` (Python and JS validators are cross-tested). Limits: `config/generator.json` (synced into the Worker by `python scripts/sync_worker.py`, checked with `--check`).

## Not in scope / honest limits
Generated ideas are suggestions, not research results. Budget appears only when it can be estimated. Nothing here has been run against live Gemini yet (see FINAL_PRODUCTION_AUDIT_REPORT.md).

Saved ideas are re-validated when loaded: corrupted storage, tampered or outdated rows are dropped rather than rendered, and text is always inserted as text, never HTML.

## Automatic publishing (community repository)

Ideas that pass every automated check and are new are published automatically to the shared community repository and shown to all visitors. The response keeps "idea generated" and "published" separate (`publication.status`: generated, validated, published, duplicate, failed_to_publish). Architecture, storage trade-offs, limits and the deploy checklist: `docs/COMMUNITY_PUBLISHING.md`.
