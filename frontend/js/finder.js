/* Project Finder pages. Uses helpers from app.js; all text is added as text nodes. */
"use strict";
const finderState = { filters: {}, prefs: {}, asked: false };

const SAVED_KEY = "rp-saved-projects";
const Saved = (() => {
  let ids = [];
  try { const v = JSON.parse(localStorage.getItem(SAVED_KEY) || "[]"); if (Array.isArray(v)) ids = v.filter(x => typeof x === "string"); } catch (e) { /* storage blocked */ }
  return {
    has: id => ids.includes(id), all: () => [...ids],
    toggle(id) {
      ids = ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id];
      try { localStorage.setItem(SAVED_KEY, JSON.stringify(ids)); } catch (e) { /* kept for this visit */ }
    },
  };
})();
try { finderState.prefs = JSON.parse(localStorage.getItem("rp-preferences") || "{}") || {}; } catch (e) { /* storage blocked */ }

const LEVEL_TONE = { Beginner: "good", Intermediate: "accent", Advanced: "warn", Low: "good", Medium: "accent", High: "warn" };
const chips = (items, cls = "") => h("p", { class: "chips" }, items.map(t => h("span", { class: `chip ${cls}` }, t)));
function saveButton(i) {
  const b = h("button", { type: "button", class: "save", "aria-pressed": String(Saved.has(i.id)) }, Saved.has(i.id) ? "★ Saved" : "☆ Save");
  b.onclick = () => {
    Saved.toggle(i.id);
    const on = Saved.has(i.id);
    b.textContent = on ? "★ Saved" : "☆ Save";
    b.setAttribute("aria-pressed", String(on));
    if (location.hash === "#/finder/saved") render();
  };
  return b;
}
function ideaCard(i) {
  return h("article", { class: "card pcard" },
    h("div", { class: "pcard-top" }, h("span", { class: "eyebrow" }, `${i.domains[0]} · ${i.subdomain}`), saveButton(i)),
    h("h3", {}, h("a", { href: `#/idea/${i.id}` }, i.title)),
    h("p", { class: "clamp" }, i.problem),
    h("p", { class: "why clamp" }, h("strong", {}, "Why it matters "), i.why),
    h("p", {}, badge(i.difficulty, LEVEL_TONE[i.difficulty]), badge(Finder.duration(i)), badge(i.budget)),
    chips(i.technologies.slice(0, 4), "tech"),
    h("p", { class: "pcard-foot" }, badge(i.novelty.label, i.novelty.label === "Potential research opportunity" ? "good" : "warn"),
      h("span", {}, `${i.evidence.papers} related paper${i.evidence.papers === 1 ? "" : "s"} · ${i.novelty.validation}`)));
}
const ideaGrid = (ideas, none) => ideas.length ? h("div", { class: "grid" }, ideas.map(ideaCard)) : empty(none || "No projects match.");
const select = (name, label, options, value, any = "Any") => {
  const s = h("select", { name }, any !== null && h("option", { value: "" }, any), options.map(o => h("option", {}, o)));
  s.value = value || (any === null ? options[0] : "");
  return h("label", {}, label, s);
};
const FIELDS = [["domain", "Domain"], ["technology", "Technology"], ["difficulty", "Difficulty"], ["category", "Project type"], ["duration", "Duration"], ["budget", "Budget"], ["skill", "Skill"]];
const head = (title, sub, ...extra) => h("div", { class: "page-head" }, h("h1", {}, title), h("p", {}, sub), extra);
const tabs = current => h("div", { class: "tabs" }, [["", "Dashboard"], ["browse", "Browse"], ["guide", "Recommendations"], ["saved", "Saved"]]
  .map(([k, label]) => h("a", { href: `#/finder${k && "/" + k}`, "aria-current": k === current && "page" }, label)));
function browseWith(filters) { finderState.filters = filters; finderState.limit = 9; location.hash = "#/finder/browse"; }

function browse() {
  const f = finderState.filters;
  finderState.limit ||= 9;
  const results = h("div", { "aria-live": "polite" });
  const update = () => {
    const rows = Finder.sortIdeas(Finder.filterIdeas(db.ideas, f), f.sort, f.q);
    const more = h("button", { type: "button" }, "Show more");
    more.onclick = () => { finderState.limit += 9; update(); };
    results.replaceChildren(h("p", { class: "muted result-count" }, `${rows.length} project${rows.length === 1 ? "" : "s"}${rows.length > finderState.limit ? `, showing ${finderState.limit}` : ""}`),
      ideaGrid(rows.slice(0, finderState.limit), "No projects match all these filters. Remove one or clear them all."),
      ...(rows.length > finderState.limit ? [h("div", { class: "pager" }, more)] : []));
  };
  const q = h("input", { type: "search", name: "q", placeholder: "Search title or description" });
  q.value = f.q || "";
  const sort = h("select", { name: "sort" }, [["relevance", "Relevance"], ["recent", "Recently added"], ["easiest", "Difficulty: easiest first"], ["hardest", "Difficulty: hardest first"]]
    .map(([v, l]) => h("option", { value: v }, l)));
  sort.value = f.sort || "relevance";
  const form = h("form", { class: "finder-bar card" }, h("label", {}, "Search", q),
    FIELDS.map(([n, l]) => select(n, l, n === "technology" ? Finder.technologies(db.ideas) : Finder.OPTIONS[n], f[n])),
    h("label", {}, "Sort by", sort), h("button", { type: "reset" }, "Clear all"));
  form.oninput = () => { finderState.filters = Object.assign(f, Object.fromEntries(new FormData(form))); finderState.limit = 9; update(); };
  form.onsubmit = e => e.preventDefault();
  form.onreset = e => { e.preventDefault(); finderState.filters = {}; finderState.limit = 9; render(); };
  update();
  return [head("Browse projects", "Combine filters to narrow the catalogue."), tabs("browse"), form, results];
}

function guide() {
  const p = finderState.prefs;
  const checks = (name, legend, options) => h("fieldset", {}, h("legend", {}, legend),
    options.map(o => h("label", {}, h("input", { type: "checkbox", name, value: o, checked: (p[name] || []).includes(o) && "checked" }), o)));
  const interests = h("input", { type: "text", name: "interests", maxlength: "80", placeholder: "e.g. farming, safety" });
  interests.value = p.interests || "";
  const form = h("form", { class: "guide card" },
    h("label", {}, "Interests (keywords)", interests), select("domain", "Preferred domain", Finder.OPTIONS.domain, p.domain),
    select("difficulty", "Your skill level", Finder.OPTIONS.difficulty, p.difficulty), select("complexity", "Highest complexity", ["Low", "Medium", "High"], p.complexity),
    select("duration", "Time available (up to)", Finder.OPTIONS.duration, p.duration), select("budget", "Budget (up to)", Finder.OPTIONS.budget, p.budget),
    select("category", "Project type", Finder.OPTIONS.category, p.category), select("team", "Working as", ["Individual", "Team"], p.team),
    checks("skills", "Skills you have", Finder.OPTIONS.skill), checks("technologies", "Technologies you prefer", Finder.technologies(db.ideas)),
    h("button", { type: "submit", class: "primary" }, "Show my matches"), h("button", { type: "reset" }, "Clear choices"));
  const keep = () => { try { localStorage.setItem("rp-preferences", JSON.stringify(finderState.prefs)); } catch (e) { /* not kept */ } };
  form.onsubmit = e => {
    e.preventDefault();
    const data = new FormData(form);
    finderState.prefs = { ...Object.fromEntries(data), skills: data.getAll("skills"), technologies: data.getAll("technologies") };
    finderState.asked = true;
    keep();
    render();
  };
  form.onreset = e => { e.preventDefault(); finderState.prefs = {}; finderState.asked = false; keep(); render(); };
  const out = [head("Recommendations", "Matching is rule-based: your limits are strict, and your skills, technologies and interests rank the results."), tabs("guide"), form];
  if (finderState.asked) {
    const { results, relax } = Finder.recommend(db.ideas, p);
    out.push(h("h2", {}, `${results.length} match${results.length === 1 ? "" : "es"}`));
    out.push(results.length ? h("div", { class: "grid" }, results.slice(0, 6).map(r => h("div", { class: "match" }, ideaCard(r.idea), h("div", { class: "notice" }, h("strong", {}, "Why this matches"), list(r.reasons)))))
      : empty(relax.length ? `Nothing matches every choice. Try changing: ${relax.join(" or ")}.` : "Nothing matches. Try relaxing two or more choices."));
  }
  return out;
}

function chart(title, pairs, onPick) {
  const max = Math.max(1, ...pairs.map(p => p[1]));
  return section(title, pairs.map(([label, n]) => {
    const row = h("button", { type: "button", class: "bar", title: `Show ${label} projects` }, h("span", {}, label), h("span", {}, h("i", { style: `width:${n / max * 100}%` })), h("span", {}, String(n)));
    row.onclick = () => onPick(label);
    return row;
  }));
}

function dashboard() {
  const all = db.ideas;
  const domains = Finder.OPTIONS.domain.map(d => [d, all.filter(i => i.domains.includes(d)).length]).filter(x => x[1]).sort((a, b) => b[1] - a[1]);
  const stat = (n, label, filters) => { const b = h("button", { type: "button", class: "card stat" }, h("span", {}, label), h("strong", {}, String(n))); b.onclick = () => browseWith(filters); return b; };
  const input = h("input", { type: "search", placeholder: "Search projects", "aria-label": "Search projects" });
  const form = h("form", { class: "finder-bar" }, input, h("button", { type: "submit", class: "primary" }, "Search"));
  form.onsubmit = e => { e.preventDefault(); browseWith({ q: input.value }); };
  const evidenced = [...all].filter(i => i.evidence.papers).sort((a, b) => b.evidence.papers - a.evidence.papers).slice(0, 8);
  const collection = level => [h("div", { class: "row-head" }, h("h2", {}, `${level} projects`), (() => { const b = h("button", { type: "button", class: "linklike" }, "See all"); b.onclick = () => browseWith({ difficulty: level }); return b; })()),
    ideaGrid(Finder.sortIdeas(all.filter(i => i.difficulty === level)).slice(0, 3))];
  return [head("Project Finder", "Find a final-year project: what to build, why it matters, what already exists and what still needs investigating.", form), tabs(""),
    h("div", { class: "stats" }, stat(all.length, "Projects available", {}), Finder.OPTIONS.difficulty.map(d => stat(all.filter(i => i.difficulty === d).length, d, { difficulty: d })),
      stat(domains.length, "Domains covered", {})),
    h("div", { class: "two" }, chart("Projects by domain", domains, d => browseWith({ domain: d })),
      h("div", { class: "stack" }, chart("Technology distribution", Finder.countBy(all, i => i.technologies).slice(0, 10), t => browseWith({ technology: t })),
        section("Research activity by project", h("p", { class: "muted" }, "Related papers collected so far. This is not a measure of popularity."),
          evidenced.length ? h("table", {}, h("tr", {}, h("th", {}, "Project"), h("th", {}, "Papers")), evidenced.map(i => h("tr", {}, h("td", {}, h("a", { href: `#/idea/${i.id}` }, i.title)), h("td", {}, String(i.evidence.papers))))) : empty("No papers collected yet.")))),
    h("h2", {}, "Recently added"), ideaGrid(Finder.sortIdeas(all, "recent").slice(0, 3)),
    h("h2", {}, "Potential research opportunities"), ideaGrid(Finder.sortIdeas(all.filter(i => i.novelty.label === "Potential research opportunity")).slice(0, 3), "Not enough evidence yet to highlight one."),
    Finder.OPTIONS.difficulty.map(collection)];
}

function finderPage(mode) {
  if (!db.ideas.length) {
    const retry = h("button", { type: "button" }, "Try again");
    retry.onclick = start;
    return [head("Project Finder", "The project catalogue could not be loaded."), retry];
  }
  if (mode === "browse") return browse();
  if (mode === "guide") return guide();
  if (mode === "saved") return [head("Saved projects", "Saved in this browser only."), tabs("saved"), ideaGrid(db.ideas.filter(i => Saved.has(i.id)), "No saved projects yet. Use the Save button on any project.")];
  return dashboard();
}

function ideaPage(id) {
  const i = db.ideas.find(x => x.id === id);
  if (!i) return [empty("Project not found."), h("p", {}, h("a", { href: "#/finder/browse" }, "Browse all projects"))];
  const ref = pid => { const r = i.references.find(x => x.id === pid); return h("a", { href: `#/item/${pid}` }, r ? r.title : "source paper"); };
  const toc = [];
  const block = (title, source, ...body) => {
    const anchor = `s${toc.length + 1}`;
    const node = h("section", { class: "block card", id: anchor }, h("div", { class: "row-head" }, h("h2", {}, title), source && h("span", { class: "source" }, source)), body);
    const b = h("button", { type: "button", class: "chip" }, title);
    b.onclick = () => node.scrollIntoView({ block: "start" });
    toc.push(b);
    return node;
  };
  const more = (summary, ...body) => h("details", {}, h("summary", {}, summary), body);
  const table = (headers, rows) => h("div", { class: "scroll" }, h("table", {}, h("tr", {}, headers.map(x => h("th", {}, x))), rows.map(r => h("tr", {}, r.map(c => h("td", {}, c))))));
  const flow = steps => h("ol", { class: "flow" }, steps.map(s => h("li", {}, s)));
  const milestones = Finder.planSections(i).find(s => s[0] === "Development milestones")[1].split("\n").map(s => s.replace(/^- Month \d+: /, ""));
  const blocks = [
    block("Project overview", "Curated", h("p", { class: "lead" }, i.summary),
      table(["Domain", "Subdomain", "Difficulty", "Complexity", "Duration", "Budget"], [[i.domains.join(", "), i.subdomain, i.difficulty, i.complexity, Finder.duration(i), `${i.budget} (${i.cost_estimate})`]]),
      h("h3", {}, "Real-world applications"), list(i.applications), h("h3", {}, "For"), chips(i.users),
      more("How complexity is estimated", h("p", {}, "Points for difficulty level, more than four months, five or more modules, and special hardware."))),
    block("Problem statement", "Curated", h("p", { class: "lead" }, i.problem)),
    block("Why this project matters", "Curated", h("p", {}, i.why)),
    block("Proposed solution", "Curated suggestion", h("p", {}, i.solution), h("p", { class: "why" }, h("strong", {}, "What's different "), i.different, " (a direction to verify, not a proven difference)"),
      h("h3", {}, "Suggested modules"), list(i.modules)),
    block("Technology stack", "Curated", table(["Area", "Details"], [["Stack", i.stack.join(", ")], ["Skills required", i.skills.join(", ")], ["Hardware", i.hardware]]),
      chips(i.technologies, "tech"), i.docs.length ? [h("h3", {}, "Official documentation"), h("p", { class: "chips" }, i.docs.map(d => h("span", { class: "chip" }, ext(d.url, d.name))))] : null),
    block("System architecture", "Suggested", flow(i.modules)),
    block("Implementation roadmap", "Template", h("ol", { class: "timeline" }, milestones.map((m, n) => h("li", {}, h("strong", {}, `Month ${n + 1}`), h("span", {}, m)))),
      h("h3", {}, "Four-member split"), table(["Member", "Responsibility"], i.team_roles.map((r, n) => [`Member ${n + 1}`, r]))),
    block("Required datasets", "Check every licence", list(i.datasets), i.dataset_links.length ? [h("h3", {}, "Dataset links (found by web search, not opened or audited)"), list(i.dataset_links.map(d => ext(d.url, d.name)))] : h("p", { class: "muted" }, "No dataset link confirmed. Plan your own collection."), h("p", {}, i.data_collection)),
    block("Expected results", "Targets, not guarantees", list(i.outcomes), h("h3", {}, "How to evaluate"), list(i.metrics)),
    block("Research references", "From collected papers", h("div", { class: "notice" }, h("strong", {}, `${i.novelty.label} · ${i.novelty.validation}`), h("p", {}, `${i.novelty.method}: ${i.novelty.reason} This is not a claim that the idea is unique, unsolved or publishable.`),
        i.novelty.human_note && h("p", {}, `Reviewer note: ${i.novelty.human_note.note || ""}`)),
      i.references.length ? table(["Paper", "Year", "Metadata", "Source"], i.references.map(r => [ref(r.id), r.publication_date.slice(0, 4), r.status, ext(r.url, "Open")])) : h("p", {}, "No related papers collected yet."),
      i.similar_research.length ? more(`Similar published research (${i.similar_research.length})`, list(i.similar_research.map(s => h("span", {}, s.text, " — ", ref(s.paper_id), " ", badge(s.source))))) : null,
      i.ai_insights.length ? more("AI-generated cross-paper observations", list(i.ai_insights.map(x => h("span", {}, x.summary, " — ", x.papers.map(p => [ref(p), "; "]))))) : null,
      i.repositories.length ? more("Related GitHub repositories (automated search, not reviewed)", list(i.repositories.map(r => ext(r.url, r.name)))) : null,
      i.gap_ids.length ? more("Related research gaps", list(i.gap_ids.map(g => h("a", { href: `#/item/${g}` }, db.gaps.find(x => x.id === g)?.title || g)))) : null,
      i.project_ids.length ? more("Related project proposals", list(i.project_ids.map(p => h("a", { href: `#/item/${p}` }, db.projects.find(x => x.id === p)?.title || p)))) : null),
    block("Possible limitations", null, h("h3", {}, "Risks and ethics for your project"), list(i.risks),
      h("h3", {}, "Limitations reported in related papers"), i.limitations.length ? i.limitations.map(l => h("blockquote", {}, `“${l.quote}” — `, ref(l.paper_id), " ", badge(l.source))) : h("p", {}, "None quoted yet. That does not mean the problem is solved or unsolved.")),
    block("Future scope", "Curated suggestion", list(i.future)),
  ];
  const similar = Finder.related(db.ideas, i);
  return [h("p", {}, h("a", { href: "#/finder/browse" }, "← All projects")),
    h("div", { class: "page-head" }, h("span", { class: "eyebrow" }, `${i.domains[0]} · ${i.subdomain}`), h("h1", {}, i.title),
      h("p", {}, badge(i.difficulty, LEVEL_TONE[i.difficulty]), badge(`${i.complexity} complexity`, LEVEL_TONE[i.complexity]), badge(Finder.duration(i)), i.categories.map(c => badge(c))),
      h("div", { class: "actions-row" }, h("a", { class: "cta primary", href: `#/plan/${i.id}` }, "Build my project plan"), saveButton(i))),
    h("div", { class: "chips toc", "aria-label": "Sections" }, toc), h("div", { class: "detail wide" }, blocks),
    similar.length ? [h("h2", {}, "Related projects"), ideaGrid(similar)] : null];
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
