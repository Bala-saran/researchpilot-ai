# Project Finder report (6 December 2026)

## Implemented
- Sidebar item, landing page, search, six combinable filters, 18 ideas covering all 15 domains.
- Idea cards and detail pages with the 15 requested sections.
- Guided finder: domain, difficulty, time, budget, project type and team size are strict; skills rank and must overlap when selected. It explains each match and suggests what to relax when nothing matches.
- Rule-based novelty labels with quoted evidence and paper links.
- Editable project plan (saved in the browser), Markdown export, print to PDF.
- Idea schema, build-time validation, two new problem areas (payment fraud, flaky tests).

## What is written in advance and what comes from research
- **Written in advance (by an AI assistant during development, not reviewed by a domain expert):** idea titles, problems, solutions, difficulty, duration, budget, skills, modules, risks, roadmap outline.
- **From collected data:** related papers, quoted limitations, labels, stored AI observations.
- The project plan is template text. It makes no AI request.

## Tested
35 automated tests passed (synthetic data, mock AI), including schema, search, combined filters, recommendation strictness, no invented references, labels, AI quota exhaustion fallback, build, private-data scan and routes.

Browser (Chromium) on a production build of the repository's data at 1366, 820 and 375 px: Finder and existing pages with no overflow or console errors; filters, empty state, guided matches, detail page, plan editing and persistence, export, print view, global search, mobile menu.

## Not tested
- This release in GitHub Actions or on the live site.
- Any new live Gemini request (Project Finder adds none). The earlier relevance rating has not been checked by me against live output.
- Opening the dataset links in a browser; their addresses came from search results.
- Screen readers, physical devices, other browsers.

## Limitations
- At build time 8 of 18 ideas had no collected papers and show "Limited evidence". Daily runs search 5 areas at a time, so this should fill within days.
- Only a small share of papers have AI analysis; most quotes are rule-extracted and can be generic.
- "Potential research opportunity" can rest on as few as two quoted sentences. Read the papers.
- Comparison with existing solutions covers collected papers and curated notes, not patents or products.
- Some ideas have no confirmed dataset link.
- Java appears in few ideas; some combinations of filters have no result.
- Plans and edits stay in one browser.
