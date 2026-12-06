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
    category: ["Application Development", "Research-Based Project", "AI/ML Model", "Full-Stack Application", "Data Analytics", "Social Impact Project"],
    skill: ["Python", "Java", "SQL", "React", "Machine Learning", "Deep Learning", "NLP", "Computer Vision", "APIs", "Cloud"],
  };
  const technologies = ideas => [...new Set(ideas.flatMap(i => i.technologies))].sort();
  const countBy = (ideas, values) => Object.entries(ideas.reduce((a, i) => { for (const v of values(i)) a[v] = (a[v] || 0) + 1; return a; }, {}))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  function sortIdeas(ideas, order, q) {
    const words = (q || "").toLowerCase().split(/\s+/).filter(Boolean);
    const rank = i => words.reduce((n, w) => n + (i.title.toLowerCase().includes(w) ? 4 : 0) + (i.problem.toLowerCase().includes(w) ? 2 : 0), 0)
      + (i.featured ? 1 : 0) + Math.min(i.evidence.papers, 20) / 20;
    const level = i => OPTIONS.difficulty.indexOf(i.difficulty);
    const by = { recent: (a, b) => b.added.localeCompare(a.added) || b.updated.localeCompare(a.updated),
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
    && (!f.technology || i.technologies.includes(f.technology)));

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
  return { OPTIONS, technologies, countBy, sortIdeas, related, duration, searchIdeas, filterIdeas, recommend, planSections, toMarkdown };
})();
if (typeof module !== "undefined") module.exports = Finder;
