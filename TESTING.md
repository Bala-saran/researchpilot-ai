# Testing report (5 December 2026, public interface release)

## Automated: 28 passed (offline, synthetic data, mock AI; no live requests)
Pipeline, AI layer (mock provider and stand-in SDK), public build (no operational terms or private folders in output, report and PDF paths resolve), credit link attributes, no secret or provider strings in frontend, every navigation link has a route, relevance rules.

## Browser (Chromium) on a production build of the repository's real data
- All 14 sections at 1366, 820 and 375 px: no horizontal overflow, console errors, raw URLs or "[object" text.
- Pagination, domain filter, sort, search, clear filters, paper comparison, gap/project/report detail views, mobile menu.
- Blocked data requests show a friendly unavailable message.
- Clicking the credit opens a new tab and leaves the site open. The portfolio page itself could not be loaded from the test environment.

## Seen live in the repository before this release
Gemini ran in GitHub Actions on 5 December: 9 requests, 2 failed, 7 papers analysed. arXiv and Crossref succeeded; OpenAlex had 2 of 5 queries fail on the latest run; Semantic Scholar mostly failed.

## Not tested
- This release in GitHub Actions or on the deployed site.
- The new AI relevance field and 8192 output limit with real Gemini.
- Full-text retrieval, screen readers, other browsers, physical devices, large data volumes.
- Visual review of every page in dark mode.

## Known limitations
- Relevance is mostly keyword-based; some loosely related papers remain.
- Gaps are screening hypotheses from abstracts. Existing gaps are not recalculated until their topic is searched again.
- Report text mentioning paper titles is third-party content and may name any product.
- The repository itself is public.
- Workspace is stored per browser. Comparison matches exact wording.
- No licence file is included.
