/* Pure search, filter, recommendation and planning logic. Runs in the browser and in Node tests. */
"use strict";
const Finder = (() => {
  const OPTIONS = {
    domain: ["Artificial Intelligence", "Machine Learning", "Data Science", "Deep Learning", "Natural Language Processing", "Computer Vision",
      "Cybersecurity", "Healthcare Technology", "Agriculture Technology", "FinTech", "IoT", "Cloud Computing", "Software Engineering",
      "Accessibility Technology", "Education Technology"],
    difficulty: ["Beginner", "Intermediate", "Advanced"],
    duration: ["1–3 months", "3–4 months", "4–6 months"],
    budget: ["Free / Open Source", "Low Budget", "Moderate Budget"],
    category: ["Application Development", "Research-Based Project", "AI/ML Model", "Full-Stack Application", "Data Analytics", "Social Impact Project"],
    skill: ["Python", "Java", "SQL", "React", "Machine Learning", "Deep Learning", "NLP", "Computer Vision", "APIs", "Cloud"],
  };
  const duration = i => `${i.months[0]}–${i.months[1]} months`;
  const text = i => [i.id.replace("IDEA-", ""), i.title, i.problem, i.why, i.solution, i.different, ...i.domains, ...i.skills, ...i.stack, ...i.categories, ...i.users].join(" ").toLowerCase();
  const searchIdeas = (ideas, q) => {
    const words = (q || "").toLowerCase().split(/\s+/).filter(Boolean);
    return ideas.filter(i => { const t = text(i); return words.every(w => t.includes(w)); });
  };
  /* Different filters combine with AND. */
  const filterIdeas = (ideas, f) => searchIdeas(ideas, f.q).filter(i => (!f.domain || i.domains.includes(f.domain))
    && (!f.difficulty || i.difficulty === f.difficulty) && (!f.duration || duration(i) === f.duration)
    && (!f.budget || i.budget === f.budget) && (!f.category || i.categories.includes(f.category)) && (!f.skill || i.skills.includes(f.skill)));

  /* Domain, difficulty ceiling, time, budget ceiling, team size and project type are strict. Skills rank. */
  const RULES = {
    domain: (i, v) => i.domains.includes(v),
    difficulty: (i, v) => OPTIONS.difficulty.indexOf(i.difficulty) <= OPTIONS.difficulty.indexOf(v),
    duration: (i, v) => i.months[1] <= [3, 4, 6][OPTIONS.duration.indexOf(v)],
    budget: (i, v) => OPTIONS.budget.indexOf(i.budget) <= OPTIONS.budget.indexOf(v),
    category: (i, v) => i.categories.includes(v),
    team: (i, v) => v !== "Individual" || i.individual_ok,
  };
  const LABELS = { domain: "domain", difficulty: "difficulty", duration: "available time", budget: "budget", category: "project type", team: "team size" };
  function recommend(ideas, prefs) {
    const active = Object.keys(RULES).filter(k => prefs[k]);
    const skills = prefs.skills || [];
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
      if (skills.length && learn.length) reasons.push(`You would need to learn: ${learn.join(", ")}`);
      return { idea, reasons, score: skills.length ? have.length / idea.skills.length : 0, have: have.length };
    }).filter(r => !skills.length || r.have > 0)
      .sort((a, b) => b.score - a.score || b.have - a.have || b.idea.evidence.papers - a.idea.evidence.papers);
    /* When nothing matches, say which single choice to relax instead of showing unrelated ideas. */
    const relax = results.length ? [] : active.filter(k => ideas.some(i => passes(i, active.filter(x => x !== k))
      && (!skills.length || i.skills.some(s => skills.includes(s))))).map(k => LABELS[k]);
    if (!results.length && skills.length && ideas.some(i => passes(i, active))) relax.push("selected skills");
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
  return { OPTIONS, duration, searchIdeas, filterIdeas, recommend, planSections, toMarkdown };
})();
if (typeof module !== "undefined") module.exports = Finder;
