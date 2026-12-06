/* Project Finder pages. Uses helpers from app.js; all text is added as text nodes. */
"use strict";
const finderState = { filters: {}, prefs: {}, asked: false };

function ideaCard(i) {
  return h("a", { class: "card", href: `#/idea/${i.id}` }, i.domains.slice(0, 2).map(d => badge(d)), h("h3", {}, i.title),
    h("p", {}, i.problem), h("p", {}, `Why it matters: ${i.why}`),
    h("p", {}, badge(i.difficulty), badge(Finder.duration(i)), badge(i.budget)),
    h("p", {}, `Stack: ${i.stack.join(", ")}`),
    h("p", {}, badge(i.novelty.label, i.novelty.label === "Potential research opportunity" ? "good" : "warn"), badge(i.novelty.validation, "warn")),
    h("p", {}, `Research relevance: ${i.evidence.level} · Evidence: ${i.evidence.papers} paper(s)`));
}
const ideaGrid = (ideas, none) => ideas.length ? h("div", { class: "grid" }, ideas.map(ideaCard)) : empty(none || "No project ideas match.");
const select = (name, label, options, value) => {
  const s = h("select", { name }, h("option", { value: "" }, "Any"), options.map(o => h("option", {}, o)));
  s.value = value || "";
  return h("label", {}, label, s);
};
const FIELDS = [["domain", "Domain"], ["difficulty", "Difficulty"], ["duration", "Duration"], ["budget", "Budget"], ["category", "Category"], ["skill", "Skill"]];

function browse() {
  const f = finderState.filters;
  const results = h("div", { "aria-live": "polite" });
  const update = () => {
    const rows = Finder.filterIdeas(db.ideas, f);
    results.replaceChildren(h("p", { class: "muted" }, `${rows.length} project idea${rows.length === 1 ? "" : "s"}`),
      ideaGrid(rows, "No ideas match all these filters. Remove one and try again."));
  };
  const q = h("input", { type: "search", name: "q", placeholder: "Search projects and topics" });
  q.value = f.q || "";
  const form = h("form", { class: "finder-bar" }, h("label", {}, "Search", q), FIELDS.map(([n, l]) => select(n, l, Finder.OPTIONS[n], f[n])), h("button", { type: "reset" }, "Clear"));
  form.oninput = () => { finderState.filters = Object.assign(f, Object.fromEntries(new FormData(form))); update(); };
  form.onsubmit = e => e.preventDefault();
  form.onreset = e => { e.preventDefault(); Object.keys(f).forEach(k => delete f[k]); render(); };
  update();
  return [h("h1", {}, "Browse project ideas"), h("p", {}, h("a", { href: "#/finder" }, "Back to Project Finder")), form, results];
}

function guide() {
  const p = finderState.prefs;
  const form = h("form", { class: "guide card" },
    select("domain", "Domain of interest", Finder.OPTIONS.domain, p.domain), select("difficulty", "Highest difficulty", Finder.OPTIONS.difficulty, p.difficulty),
    select("duration", "Time available (up to)", Finder.OPTIONS.duration, p.duration), select("budget", "Budget (up to)", Finder.OPTIONS.budget, p.budget),
    select("category", "Project type", Finder.OPTIONS.category, p.category), select("team", "Working as", ["Individual", "Team"], p.team),
    h("fieldset", {}, h("legend", {}, "Your current skills"), Finder.OPTIONS.skill.map(s => h("label", {}, h("input", { type: "checkbox", name: "skills", value: s, checked: (p.skills || []).includes(s) && "checked" }), s))),
    h("button", { type: "submit" }, "Show my matches"));
  form.onsubmit = e => {
    e.preventDefault();
    const data = new FormData(form);
    finderState.prefs = { ...Object.fromEntries(data), skills: data.getAll("skills") };
    finderState.asked = true;
    render();
  };
  const out = [h("h1", {}, "Find me a project"), h("p", {}, h("a", { href: "#/finder" }, "Back to Project Finder")), form];
  if (finderState.asked) {
    const { results, relax } = Finder.recommend(db.ideas, p);
    out.push(h("h2", {}, `${results.length} match${results.length === 1 ? "" : "es"}`));
    out.push(results.length ? h("div", { class: "grid" }, results.slice(0, 6).map(r => h("div", {}, ideaCard(r.idea), h("div", { class: "notice" }, h("strong", {}, "Why this matches"), list(r.reasons)))))
      : empty(relax.length ? `Nothing matches every choice. Try changing: ${relax.join(" or ")}.` : "Nothing matches. Try relaxing two or more choices."));
  }
  return out;
}

function finderPage(mode) {
  if (!db.ideas.length) return [h("h1", {}, "Project Finder"), empty("Project ideas could not be loaded. Use Refresh to try again.")];
  if (mode === "browse") return browse();
  if (mode === "guide") return guide();
  const open = db.ideas.filter(i => i.novelty.label === "Potential research opportunity");
  const recent = [...db.ideas].sort((a, b) => b.added.localeCompare(a.added) || b.updated.localeCompare(a.updated)).slice(0, 3);
  const input = h("input", { type: "search", placeholder: "Search projects and topics", "aria-label": "Search projects and topics" });
  const form = h("form", { class: "finder-bar" }, input, h("button", { type: "submit" }, "Search"));
  form.onsubmit = e => { e.preventDefault(); finderState.filters = { q: input.value }; location.hash = "#/finder/browse"; };
  return [h("div", { class: "hero" }, h("h1", {}, "Project Finder"),
      h("p", {}, "For final-year students: see what you can build, why it matters, what already exists and what still needs investigating.")), form,
    h("div", { class: "actions-row" }, h("a", { class: "cta primary", href: "#/finder/guide" }, "Find me a project"), h("a", { class: "cta", href: "#/finder/browse" }, `Browse all ${db.ideas.length} ideas`)),
    h("h2", {}, "Featured project ideas"), ideaGrid(db.ideas.filter(i => i.featured).slice(0, 3)),
    h("h2", {}, "Potential research opportunities"), ideaGrid(open.slice(0, 6), "Not enough evidence yet to highlight an opportunity."),
    h("h2", {}, "Recently added"), ideaGrid(recent)];
}

function ideaPage(id) {
  const i = db.ideas.find(x => x.id === id);
  if (!i) return [empty("Project idea not found.")];
  const ref = pid => { const r = i.references.find(x => x.id === pid); return h("a", { href: `#/item/${pid}` }, r ? r.title : "source paper"); };
  const out = [h("p", {}, h("a", { href: "#/finder/browse" }, "All project ideas")), h("h1", {}, i.title), i.domains.map(d => badge(d)),
    h("p", {}, badge(i.difficulty), badge(Finder.duration(i)), badge(i.budget), i.categories.map(c => badge(c))),
    h("div", { class: "actions-row" }, h("a", { class: "cta primary", href: `#/plan/${i.id}` }, "Build my project plan")),
    h("div", { class: "notice" }, h("strong", {}, `${i.novelty.label} · ${i.novelty.validation}`),
      h("p", {}, `${i.novelty.method}: ${i.novelty.reason} This is not a claim that the idea is unique, unsolved or publishable.`),
      i.novelty.human_note && h("p", {}, `Reviewer note: ${i.novelty.human_note.note || ""}`))];
  const add = (title, ...body) => out.push(h("h2", {}, title), ...body);
  add("Problem statement", h("p", {}, i.problem), h("p", {}, i.why), h("p", {}, `For: ${i.users.join(", ")}`));
  add("Existing approaches", list(i.existing_approaches), h("p", { class: "muted" }, "Curated overview."),
    i.similar_research.length ? [h("h3", {}, "Similar published research"), list(i.similar_research.map(s => h("span", {}, s.text, " — ", ref(s.paper_id), " ", badge(s.source))))] : null);
  add("Limitations found in available research", i.limitations.length ? list(i.limitations.map(l => h("span", {}, `“${l.quote}” — `, ref(l.paper_id), " ", badge(l.source))))
    : h("p", {}, "None quoted yet. That does not mean the problem is solved or unsolved."),
    i.ai_insights.length ? [h("h3", {}, "AI-generated cross-paper observations"), list(i.ai_insights.map(x => h("span", {}, x.summary, " — ", x.papers.map(p => [ref(p), "; "]))))] : null);
  add("Potential research opportunity", h("p", {}, i.novelty.reason), i.gap_ids.length ? list(i.gap_ids.map(g => h("a", { href: `#/item/${g}` }, db.gaps.find(x => x.id === g)?.title || g))) : null);
  add("Proposed solution", h("p", {}, i.solution), h("p", { class: "muted" }, "Curated suggestion."));
  add("What's different about this approach?", h("p", {}, i.different), h("p", { class: "muted" }, "A direction to verify, not a proven difference."));
  add("Main modules", list(i.modules));
  add("Suggested architecture", h("p", {}, i.modules.join(" → ")));
  add("Technology stack", list(i.stack), h("p", {}, `Skills: ${i.skills.join(", ")}. Estimated cost: ${i.cost_estimate}. ${i.hardware}`));
  add("Dataset suggestions", list(i.datasets), i.dataset_links.length ? list(i.dataset_links.map(d => ext(d.url, d.name))) : h("p", {}, "No dataset link confirmed. Plan your own collection."), h("p", {}, i.data_collection));
  add("Implementation roadmap", list(Finder.planSections(i).find(s => s[0] === "Development milestones")[1].split("\n").map(s => s.slice(2))));
  add("Testing and evaluation plan", list(i.metrics));
  add("Expected outcomes", h("p", {}, "A working prototype with a measured, honest evaluation."));
  add("Research papers and references", i.references.length ? list(i.references.map(r => h("span", {}, `${r.authors.slice(0, 3).join(", ")} (${r.publication_date.slice(0, 4)}). `, ref(r.id), " ", ext(r.url, "Source"), " ", badge(r.status))))
    : h("p", {}, "No related papers collected yet."), i.project_ids.length ? list(i.project_ids.map(p => h("a", { href: `#/item/${p}` }, db.projects.find(x => x.id === p)?.title || p))) : null);
  add("Limitations and ethical considerations", list(i.risks));
  return [h("article", { class: "detail" }, out)];
}

function planPage(id) {
  const i = db.ideas.find(x => x.id === id);
  if (!i) return [empty("Project idea not found.")];
  const key = `rp-plan-${id}`;
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(key) || "{}") || {}; } catch (e) { /* storage blocked */ }
  const sections = Finder.planSections(i).map(([title, body]) => [title, typeof saved[title] === "string" ? saved[title] : body]);
  const blocks = sections.map((section, n) => {
    const area = h("textarea", { "aria-label": section[0], rows: Math.min(14, section[1].split("\n").length + 3) });
    const print = h("div", { class: "print-only" }, section[1]);
    area.value = section[1];
    area.oninput = () => {
      sections[n][1] = saved[section[0]] = print.textContent = area.value;
      try { localStorage.setItem(key, JSON.stringify(saved)); } catch (e) { /* kept for this visit only */ }
    };
    return [h("h2", {}, section[0]), area, print];
  });
  const download = h("button", { type: "button" }, "Download Markdown");
  download.onclick = () => {
    const a = h("a", { download: `${id.toLowerCase()}-plan.md`, href: URL.createObjectURL(new Blob([Finder.toMarkdown(i, sections)], { type: "text/markdown" })) });
    document.body.append(a); a.click(); a.remove();
  };
  const print = h("button", { type: "button" }, "Print or save as PDF");
  print.onclick = () => window.print();
  const reset = h("button", { type: "button" }, "Reset to original draft");
  reset.onclick = () => { try { localStorage.removeItem(key); } catch (e) { /* nothing stored */ } render(); };
  return [h("article", { class: "detail plan" }, h("p", {}, h("a", { href: `#/idea/${id}` }, "Back to the idea")), h("h1", {}, `Project plan: ${i.title}`),
    h("p", { class: "notice" }, "Draft for student review. Built from a template and collected research; it is not finished work. Edits are saved in this browser only."),
    h("div", { class: "actions-row" }, download, print, reset), blocks)];
}
