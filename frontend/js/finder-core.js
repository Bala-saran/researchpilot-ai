/* Pure search, filter, recommendation and planning logic. Runs in the browser and in Node tests. */
"use strict";
const Finder = (() => {
  const OPTIONS = {
    domain: ["Artificial Intelligence", "Machine Learning", "Data Science", "Deep Learning", "Natural Language Processing", "Computer Vision",
      "Cybersecurity", "Web Development", "Healthcare Technology", "Agriculture Technology", "FinTech", "IoT", "Cloud Computing", "Software Engineering",
      "Accessibility Technology", "Education Technology"],
    difficulty: ["Beginner", "Intermediate", "Advanced"],
    duration: ["1–3 months", "3–4 months", "4–6 months"],
    budget: ["Free / Open Source", "Low Budget", "Moderate Budget"],
    origin: ["Curated", "AI-discovered", "Community"],
    category: ["Application Development", "Research-Based Project", "AI/ML Model", "Full-Stack Application", "Data Analytics", "Social Impact Project"],
    skill: ["Python", "Java", "SQL", "React", "Machine Learning", "Deep Learning", "NLP", "Computer Vision", "APIs", "Cloud"],
  };
  const ORIGIN_OF = { Curated: "curated", "AI-discovered": "ai-generated", Community: "community" };
  const technologies = ideas => [...new Set(ideas.flatMap(i => i.technologies))].sort();
  const countBy = (ideas, values) => Object.entries(ideas.reduce((a, i) => { for (const v of values(i)) a[v] = (a[v] || 0) + 1; return a; }, {}))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  function sortIdeas(ideas, order, q) {
    const words = (q || "").toLowerCase().split(/\s+/).filter(Boolean);
    const rank = i => words.reduce((n, w) => n + (i.title.toLowerCase().includes(w) ? 4 : 0) + (i.problem.toLowerCase().includes(w) ? 2 : 0), 0)
      + (i.featured ? 1 : 0) + Math.min(i.evidence.papers, 20) / 20;
    const level = i => OPTIONS.difficulty.indexOf(i.difficulty);
    const by = { recent: (a, b) => b.added.localeCompare(a.added) || b.updated.localeCompare(a.updated),
      updated: (a, b) => (b.last_update || "").localeCompare(a.last_update || ""),
      easiest: (a, b) => level(a) - level(b), hardest: (a, b) => level(b) - level(a) }[order] || ((a, b) => rank(b) - rank(a));
    return [...ideas].sort((a, b) => by(a, b) || a.title.localeCompare(b.title));
  }
  /* Shared domains weigh most, then shared technologies and skills. */
  const related = (ideas, idea, n = 3) => ideas.filter(o => o.id !== idea.id).map(o => ({ o,
      score: 3 * o.domains.filter(d => idea.domains.includes(d)).length + o.technologies.filter(t => idea.technologies.includes(t)).length
        + o.skills.filter(s => idea.skills.includes(s)).length }))
    .filter(x => x.score >= 3).sort((a, b) => b.score - a.score || a.o.title.localeCompare(b.o.title)).slice(0, n).map(x => x.o);
  const duration = i => `${i.months[0]}–${i.months[1]} months`;
  const text = i => [i.id.replace("IDEA-", ""), i.title, i.problem, i.why, i.solution, i.different, ...i.domains, ...i.skills, ...i.stack, ...i.categories, ...i.users].join(" ").toLowerCase();
  const searchIdeas = (ideas, q) => {
    const words = (q || "").toLowerCase().split(/\s+/).filter(Boolean);
    return ideas.filter(i => { const t = text(i); return words.every(w => t.includes(w)); });
  };
  /* Different filters combine with AND. */
  const filterIdeas = (ideas, f) => searchIdeas(ideas, f.q).filter(i => (!f.domain || i.domains.includes(f.domain))
    && (!f.difficulty || i.difficulty === f.difficulty) && (!f.duration || duration(i) === f.duration)
    && (!f.budget || i.budget === f.budget) && (!f.category || i.categories.includes(f.category)) && (!f.skill || i.skills.includes(f.skill))
    && (!f.technology || i.technologies.includes(f.technology))
    && (!f.origin || ORIGIN_OF[f.origin] === i.origin));

  /* Domain, difficulty ceiling, time, budget ceiling, team size and project type are strict. Skills rank. */
  const RULES = {
    domain: (i, v) => i.domains.includes(v),
    difficulty: (i, v) => OPTIONS.difficulty.indexOf(i.difficulty) <= OPTIONS.difficulty.indexOf(v),
    duration: (i, v) => i.months[1] <= [3, 4, 6][OPTIONS.duration.indexOf(v)],
    budget: (i, v) => OPTIONS.budget.indexOf(i.budget) <= OPTIONS.budget.indexOf(v),
    category: (i, v) => i.categories.includes(v),
    team: (i, v) => v !== "Individual" || i.individual_ok,
    complexity: (i, v) => ["Low", "Medium", "High"].indexOf(i.complexity) <= ["Low", "Medium", "High"].indexOf(v),
  };
  const LABELS = { domain: "domain", difficulty: "difficulty", duration: "available time", budget: "budget", category: "project type", team: "team size", complexity: "complexity" };
  function recommend(ideas, prefs) {
    const active = Object.keys(RULES).filter(k => prefs[k]);
    const skills = prefs.skills || [], tech = prefs.technologies || [];
    const words = (prefs.interests || "").toLowerCase().split(/[,\s]+/).filter(w => w.length > 2);
    const passes = (i, keys) => keys.every(k => RULES[k](i, prefs[k]));
    const results = ideas.filter(i => passes(i, active)).map(idea => {
      const have = idea.skills.filter(s => skills.includes(s)), learn = idea.skills.filter(s => !skills.includes(s));
      const reasons = [];
      if (prefs.domain) reasons.push(`In your domain: ${prefs.domain}`);
      if (prefs.difficulty) reasons.push(`${idea.difficulty} level, within your preference`);
      if (prefs.duration) reasons.push(`Estimated ${duration(idea)} fits your time`);
      if (prefs.budget) reasons.push(`${idea.budget} is within your budget`);
      if (prefs.category) reasons.push(`Matches the type: ${prefs.category}`);
      if (prefs.team) reasons.push(prefs.team === "Individual" ? "Can be scoped for one person" : "Work splits into four team roles");
      if (have.length) reasons.push(`Uses skills you have: ${have.join(", ")}`);
      const liked = idea.technologies.filter(t => tech.includes(t));
      const hits = words.filter(w => text(idea).includes(w));
      if (prefs.complexity) reasons.push(`${idea.complexity} complexity, within your limit`);
      if (liked.length) reasons.push(`Uses technologies you prefer: ${liked.join(", ")}`);
      if (hits.length) reasons.push(`Mentions your interests: ${hits.join(", ")}`);
      if (skills.length && learn.length) reasons.push(`You would need to learn: ${learn.join(", ")}`);
      const score = (skills.length ? have.length / idea.skills.length : 0) + (tech.length ? liked.length / tech.length : 0) + (words.length ? hits.length / words.length : 0);
      return { idea, reasons, score, have: have.length, liked: liked.length, hits: hits.length };
    }).filter(r => (!skills.length || r.have > 0) && (!tech.length || r.liked > 0) && (!words.length || r.hits > 0))
      .sort((a, b) => b.score - a.score || b.have - a.have || b.idea.evidence.papers - a.idea.evidence.papers);
    /* When nothing matches, say which single choice to relax instead of showing unrelated ideas. */
    const relax = results.length ? [] : active.filter(k => ideas.some(i => passes(i, active.filter(x => x !== k))
      && (!skills.length || i.skills.some(s => skills.includes(s)))
      && (!tech.length || i.technologies.some(t => tech.includes(t))) && (!words.length || words.some(w => text(i).includes(w))))).map(k => LABELS[k]);
    if (!results.length && ideas.some(i => passes(i, active))) {
      if (skills.length) relax.push("selected skills");
      if (tech.length) relax.push("preferred technologies");
      if (words.length) relax.push("interest words");
    }
    return { results, relax };
  }

  function planSections(i) {
    const bullets = a => a.map(x => `- ${x}`).join("\n");
    const months = i.months[1];
    const steps = ["Read the references, confirm the problem with users, fix the scope", "Collect and document data; reproduce a baseline",
      "Build the core modules end to end", "Add the differentiating part and compare with the baseline",
      "Test with users or realistic data and fix problems", "Final evaluation, report and demonstration"];
    const plan = months >= 6 ? steps : months === 4 ? [steps[0], steps[1], `${steps[2]}; ${steps[3]}`, `${steps[4]}; ${steps[5]}`]
      : [`${steps[0]}; ${steps[1]}`, `${steps[2]}; ${steps[3]}`, `${steps[4]}; ${steps[5]}`];
    const refs = i.references.length ? i.references.map((r, n) => `[${n + 1}] ${r.authors.join(", ")} (${r.publication_date.slice(0, 4)}). ${r.title}. ${r.url} (${r.status})`).join("\n")
      : "No related papers collected yet. Do your own literature search.";
    return [
      ["Project abstract", `${i.problem} This project proposes: ${i.solution} The work will be evaluated using ${i.metrics.join("; ").toLowerCase()}.`],
      ["Problem statement", `${i.problem}\n${i.why}`],
      ["Objectives", bullets([`Study existing approaches: ${i.existing_approaches.join(", ")}`, `Build: ${i.solution}`, `Investigate: ${i.different}`, "Evaluate and report limitations"])],
      ["Scope", `In scope: ${i.modules.join(", ")} for ${i.users.join(", ")}.\nOut of scope: large-scale deployment and claims beyond what your tests show.`],
      ["Proposed methodology", bullets(["Literature review of full papers", i.data_collection, "Baseline, then improvement, compared on the same data", "Error analysis"])],
      ["System architecture", i.modules.join(" -> ")],
      ["Module breakdown", bullets(i.modules)],
      ...(i.database.length ? [["Database design (starting point)", bullets(i.database.map(t => `${t}: define fields and keys`))]] : []),
      ["Technology stack", bullets(i.stack)],
      ["Dataset sources", bullets([...i.datasets, ...i.dataset_links.map(d => `${d.name}: ${d.url} (check the licence)`)])],
      ["Development milestones", bullets(plan.map((s, n) => `Month ${n + 1}: ${s}`))],
      ["Testing plan", bullets(["Unit and integration tests for each module", ...i.metrics.map(m => `Measure: ${m}`)])],
      ["Expected results", "A working prototype and an honest measured comparison. Results are not known in advance."],
      ["Research references", refs],
    ];
  }
  const toMarkdown = (idea, sections) => [`# ${idea.title}`, "", "> Draft generated from a template and collected research. Review and rewrite it before use. Check every reference.", "",
    ...sections.flatMap(([h, body]) => [`## ${h}`, "", body, ""])].join("\n");
  
  /* ---- On-demand generator: catalogue search with related terms, duplicate check, safe parsing of the backend reply ---- */
  const STOPWORDS = new Set("a an and are as at be by for from how i in into is it its of on or project projects idea ideas that the this to using use with want need make build based".split(" "));
  const GROUPS = ["ml ai machine learning deep neural model models classification prediction", "cv vision image images camera detection recognition video",
    "nlp language text chatbot speech translation transcription captions", "iot sensor sensors embedded esp32 arduino edge hardware monitoring",
    "web website frontend react pwa browser html", "cyber security cybersecurity phishing fraud privacy malware vulnerability authentication",
    "cloud aws serverless devops kubernetes docker deployment", "health healthcare medical clinical patient medicine hospital",
    "farm farming agriculture agri crop crops plant plants", "data analytics dashboard visualisation visualization statistics",
    "accessibility a11y accessible disability sign deaf blind", "education learning students student school teaching edtech",
    "finance fintech payment payments transaction transactions upi bank banking", "energy electricity power consumption meter",
    "transport transit bus traffic road roads vehicle", "water leak irrigation", "air pollution aqi environment environmental waste",
    "mobile android app kotlin flutter", "testing test qa flaky software code review"].map(g => g.split(" "));
  const words = text => String(text || "").toLowerCase().split(/[^\p{L}\p{N}+#]+/u).filter(w => w.length > 1 && !STOPWORDS.has(w));
  const expandWord = w => new Set([w, ...GROUPS.filter(g => g.includes(w)).flat()]);
  const hit = (field, w) => field.some(f => f === w || (w.length >= 4 && (f.startsWith(w) || w.startsWith(f) && f.length >= 4)));

  /** Existing projects ranked by how well they match. Exact words count fully; related terms count weakly and never make a match "strong". */
  function relevantIdeas(ideas, query) {
    const q = [...new Set(words(query))];
    if (!q.length) return { results: [], strong: [] };
    const scoredAll = ideas.map(i => {
      const fields = [[5, words(i.title + " " + i.id.replace(/^IDEA-(ai-)?/, ""))], [3, words([...i.domains, i.subdomain, ...i.technologies, ...i.skills, ...i.categories].join(" "))],
        [1, words([i.problem, i.why, i.summary, i.solution, ...i.modules, ...i.stack].join(" "))]];
      let score = 0, exact = 0, core = 0, near = 0;
      const flags = [];
      for (const w of q) {
        let best = 0, isExact = false, isCore = false, isNear = false;
        for (const [weight, f] of fields) {
          if (hit(f, w)) { best = Math.max(best, weight); isExact = true; if (weight >= 3) isCore = true; }
          else if (weight >= 3 && [...expandWord(w)].some(r => r !== w && hit(f, r))) { best = Math.max(best, weight * 0.35); isNear = true; }
        }
        score += best; exact += isExact; core += isCore; near += isNear; flags.push(isExact);
      }
      return { idea: i, score, exact: exact / q.length, core: core / q.length, near: near > 0, flags };
    });
    const df = q.map((w, n) => scoredAll.filter(x => x.flags[n]).length);
    const rarest = df.reduce((best, d, n) => d > 0 && (best < 0 || d < df[best]) ? n : best, -1);
    const covered = df.every(d => d > 0);  // a word found nowhere (e.g. "blockchain") means the catalogue does not cover the topic
    const kept = scoredAll.filter(x => x.exact >= 0.5 || (x.score >= 1.5 && x.near)).sort((a, b) => b.score - a.score || a.idea.title.localeCompare(b.idea.title));
    return { results: kept, strong: covered ? kept.filter(x => x.core >= 0.6 && x.flags[rarest]) : [] };
  }

  const tok = s => new Set(String(s || "").toLowerCase().split(/[\W_]+/).filter(w => w.length > 1 && !STOPWORDS.has(w) && !"based using with from into that this".includes(w)));
  const jac = (a, b) => { const x = tok(a), y = tok(b); if (!x.size || !y.size) return 0; let n = 0; for (const t of x) if (y.has(t)) n++; return n / (x.size + y.size - n); };
  /** Catalogue projects that a generated idea resembles (same thresholds as the daily pipeline). */
  function similarTo(idea, ideas) {
    return ideas.map(i => ({ idea: i, similarity: Math.max(jac(idea.title, i.title), jac(`${idea.problem} ${idea.proposed_solution}`, `${i.problem} ${i.solution}`)),
        duplicate: jac(idea.title, i.title) >= 0.6 || jac(`${idea.problem} ${idea.proposed_solution}`, `${i.problem} ${i.solution}`) >= 0.5 }))
      .filter(x => x.similarity >= 0.2).sort((a, b) => b.similarity - a.similarity).slice(0, 4);
  }

  const str = (v, n) => typeof v === "string" ? v.slice(0, n) : "";
  const strList = (v, n, m) => Array.isArray(v) ? v.filter(x => typeof x === "string").slice(0, m).map(x => x.slice(0, n)) : [];
  /** Accepts only a well-formed backend reply; everything is clipped to plain strings. Returns null if the shape is wrong. */
  function normalizeGenerated(r) {
    const i = r && r.idea;
    if (!r || r.ok !== true || !i || typeof i.title !== "string" || !Array.isArray(i.modules) || !Array.isArray(i.roadmap)) return null;
    const url = u => { try { const x = new URL(u); return x.protocol === "https:" ? x.href : ""; } catch (e) { return ""; } };
    return { id: str(r.id, 40), generated_at: str(r.generated_at, 40), catalogue_checked: r.catalogue_checked === true,
      idea: { title: str(i.title, 120), short_description: str(i.short_description, 300), domain: str(i.domain, 60), subdomain: str(i.subdomain, 80), problem: str(i.problem, 900),
        why_it_matters: str(i.why_it_matters, 700), objectives: strList(i.objectives, 240, 6), proposed_solution: str(i.proposed_solution, 1200), key_features: strList(i.key_features, 240, 8),
        target_users: strList(i.target_users, 120, 5), technologies: strList(i.technologies, 60, 10), architecture: strList(i.architecture, 160, 7),
        modules: i.modules.slice(0, 7).map(m => ({ name: str(m && m.name, 80), description: str(m && m.description, 300) })),
        roadmap: i.roadmap.slice(0, 8).map(m => ({ phase: str(m && m.phase, 80), weeks: Number.isInteger(m && m.weeks) ? m.weeks : 0, tasks: strList(m && m.tasks, 200, 5) })),
        expected_outcomes: strList(i.expected_outcomes, 240, 6), applications: strList(i.applications, 240, 6), future_scope: strList(i.future_scope, 240, 6),
        difficulty: str(i.difficulty, 20), months_min: Number(i.months_min) || 0, months_max: Number(i.months_max) || 0, budget: str(i.budget, 40), budget_note: str(i.budget_note, 200),
        skills: strList(i.skills, 40, 8) },
      evidence: (Array.isArray(r.evidence) ? r.evidence : []).slice(0, 8).filter(e => url(e.url)).map(e => ({ id: str(e.id, 12), kind: ["paper", "repository", "dataset"].includes(e.kind) ? e.kind : "paper",
        title: str(e.title, 200), url: url(e.url), source: str(e.source, 40), year: Number.isInteger(e.year) ? e.year : null })),
      searched: r.searched && typeof r.searched === "object" ? r.searched : {},
      publication: normalizePublication(r.publication),
      duplicates: (Array.isArray(r.duplicates) ? r.duplicates : []).slice(0, 5).map(d => ({ id: str(d.id, 60), title: str(d.title, 160), similarity: Number(d.similarity) || 0, duplicate: d.duplicate === true })) };
  }

  /** A published community record (from the Worker) in the same shape as a catalogue project, so it appears in every list, filter and detail page. */
  function communityToIdea(rec) {
    const i = rec && rec.idea;
    if (!rec || !/^COM-[0-9a-f]{12}$/.test(rec.id || "") || !i || typeof i.title !== "string" || !Array.isArray(i.modules) || !Array.isArray(i.roadmap)) return null;
    const url = u => { try { const x = new URL(u); return x.protocol === "https:" ? x.href : ""; } catch (e) { return ""; } };
    const list = (a, n, m) => (Array.isArray(a) ? a : []).map(x => str(x, n)).filter(Boolean).slice(0, m);
    const date = d => (/^\d{4}-\d{2}-\d{2}$/.test(d || "") ? d : "1970-01-01");
    const refs = (Array.isArray(rec.references) ? rec.references : []).filter(r => url(r.url)).slice(0, 12);
    const papers = refs.filter(r => r.kind === "paper");
    const lo = Math.max(1, Number(i.months_min) || 3), hi = Math.max(lo, Number(i.months_max) || lo);
    const budget = OPTIONS.budget.includes(i.budget) ? i.budget : "Free / Open Source";
    const modules = i.modules.slice(0, 7).map(m => `${str(m && m.name, 80)}: ${str(m && m.description, 300)}`);
    const added = date(rec.created_date);
    return { id: rec.id, origin: "community", title: str(i.title, 120), summary: str(i.short_description, 300), domains: [str(i.domain, 60)], subdomain: str(i.subdomain, 80) || "General",
      problem: str(i.problem, 900), why: str(i.why_it_matters, 700), solution: str(i.proposed_solution, 1200), different: "A proposed direction from an AI-generated idea; it has not been compared with the literature by a person.",
      users: list(i.target_users, 120, 5), difficulty: OPTIONS.difficulty.includes(i.difficulty) ? i.difficulty : "Intermediate", months: [lo, hi], budget, cost_estimate: str(i.budget_note, 200) || "Estimate only",
      categories: ["Application Development"], skills: list(i.skills, 40, 8), individual_ok: false, featured: false, applications: list(i.applications, 240, 6), future: list(i.future_scope, 240, 6),
      technologies: list(i.technologies, 60, 10), docs: [], complexity: modules.length >= 5 || hi > 4 ? "High" : "Medium", outcomes: list(i.expected_outcomes, 240, 6), repositories: refs.filter(r => r.kind === "repository").map(r => ({ name: str(r.title, 120), url: url(r.url) })),
      stack: list(i.technologies, 60, 10), existing_approaches: ["See the references below"], modules, team_roles: list(i.roadmap.map(r => r && r.phase), 80, 8), database: [], datasets: refs.filter(r => r.kind === "dataset").map(r => str(r.title, 200)),
      dataset_links: refs.filter(r => r.kind === "dataset").map(r => ({ name: str(r.title, 200), url: url(r.url) })), data_collection: "Plan data collection from the referenced sources and check each licence.", hardware: "Not specified",
      metrics: list(i.expected_outcomes, 240, 4), risks: ["AI-generated content: verify every claim and source before relying on it."],
      novelty: { label: "Not assessed", validation: "Automated checks only", method: "Keyword comparison with existing projects", reason: "No human has reviewed whether this is new." },
      evidence: { papers: papers.length, quotes: 0, level: "Automated search results" }, similar_research: [], limitations: [], ai_insights: [], gap_ids: [], project_ids: [],
      references: refs.map(r => ({ id: str(r.id, 12), title: str(r.title, 200), url: url(r.url), authors: [str(r.source, 40)], publication_date: r.year ? `${r.year}-01-01` : "", status: r.reachable ? "Link opened by automated check" : "Link not opened", kind: r.kind })),
      added, updated: added, last_update: "", updates: [], roadmap: i.roadmap.slice(0, 8).map(m => ({ phase: str(m && m.phase, 80), weeks: Number.isInteger(m && m.weeks) ? m.weeks : 0, tasks: list(m && m.tasks, 200, 5) })),
      community: { score: Number(rec.quality && rec.quality.score) || 0, verification: str(rec.verification, 120), last_verified: date(rec.last_verified), created: str(rec.created, 40) } };
  }
  const PUBLICATION_STATUS = ["generated", "validated", "published", "duplicate", "failed_to_publish"];
  function normalizePublication(p) {
    if (!p || !PUBLICATION_STATUS.includes(p.status)) return { status: "generated", reasons: [], matches: [] };
    return { status: p.status, reasons: (Array.isArray(p.reasons) ? p.reasons : []).slice(0, 8).map(x => str(x, 200)), score: Number(p.score) || 0, retryable: p.retryable === true, existing: p.existing === true,
      project_id: /^COM-[0-9a-f]{12}$/.test(p.project_id || "") ? p.project_id : "", community_count: Number.isInteger(p.community_count) ? p.community_count : null,
      matches: (Array.isArray(p.matches) ? p.matches : []).slice(0, 3).map(m => ({ id: str(m.id, 60), title: str(m.title, 160), similarity: Number(m.similarity) || 0 })),
      project: p.status === "published" ? communityToIdea(p.project) : null };
  }

  const bullets = a => a.map(x => `- ${x}`).join("\n");
  /** Plain-text/Markdown copy of a generated idea, with the same labels as the page. */
  function generatedToMarkdown(g) {
    const i = g.idea, ev = k => g.evidence.filter(e => e.kind === k).map(e => `[${e.title}](${e.url}) (${e.source}${e.year ? ", " + e.year : ""})`);
    const out = [`# ${i.title}`, "", "> AI-generated suggestion. Not reviewed. Verify every claim before relying on it.", "", i.short_description, "",
      `Domain: ${i.domain} / ${i.subdomain}`, `Difficulty (estimated): ${i.difficulty}`, `Duration (estimated): ${i.months_min}–${i.months_max} months`,
      `Budget (estimated): ${i.budget}${i.budget_note ? " — " + i.budget_note : ""}`, `Skills: ${i.skills.join(", ")}`, "",
      "## Problem statement (AI-generated, not verified)", i.problem, "", "## Why this matters (AI-generated, not verified)", i.why_it_matters, "",
      "## Objectives", bullets(i.objectives), "", "## Proposed solution", i.proposed_solution, "", "## Key features", bullets(i.key_features), "",
      "## Target users", bullets(i.target_users), "", "## Recommended technologies", i.technologies.join(", "), "", "## System architecture", i.architecture.join(" → "), "",
      "## Modules", bullets(i.modules.map(m => `${m.name}: ${m.description}`)), "", "## Implementation roadmap",
      bullets(i.roadmap.map(r => `${r.phase} (${r.weeks} weeks): ${r.tasks.join("; ")}`)), "", "## Expected outcomes", bullets(i.expected_outcomes), "",
      "## Real-world applications", bullets(i.applications), "", "## Future scope", bullets(i.future_scope), ""];
    for (const [title, kind] of [["Research references", "paper"], ["Dataset recommendations", "dataset"], ["Relevant GitHub repositories", "repository"]]) {
      const rows = ev(kind);
      out.push(`## ${title} (found in public sources; relevance not reviewed)`, rows.length ? bullets(rows) : "None found. Search for sources yourself.", "");
    }
    return out.join("\n");
  }

  return { OPTIONS, communityToIdea, normalizePublication, relevantIdeas, similarTo, normalizeGenerated, generatedToMarkdown, technologies, countBy, sortIdeas, related, duration, searchIdeas, filterIdeas, recommend, planSections, toMarkdown };
})();
if (typeof module !== "undefined") module.exports = Finder;
