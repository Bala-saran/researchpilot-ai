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
    h("p", {}, badge(i.difficulty, LEVEL_TONE[i.difficulty]), badge(Finder.duration(i)), badge(i.budget),
      i.origin === "ai-generated" && badge("AI-discovered", "accent"), i.origin === "community" && badge("Community generated", "accent"), i.updates.length > 0 && badge(`Updated ${i.last_update}`, "good")),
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
const FIELDS = [["origin", "Source"], ["domain", "Domain"], ["technology", "Technology"], ["difficulty", "Difficulty"], ["category", "Project type"], ["duration", "Duration"], ["budget", "Budget"], ["skill", "Skill"]];
const head = (title, sub, ...extra) => h("div", { class: "page-head" }, h("h1", {}, title), h("p", {}, sub), extra);
const tabs = current => h("div", { class: "tabs" }, [["", "Dashboard"], ["browse", "Browse"], ["guide", "Recommendations"], ["generator", "AI generator"], ["ideas", "Saved ideas"], ["discoveries", "Discoveries"], ["status", "Discovery status"], ["saved", "Saved"]]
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
  const sort = h("select", { name: "sort" }, [["relevance", "Relevance"], ["recent", "Recently added"], ["updated", "Recently updated"], ["easiest", "Difficulty: easiest first"], ["hardest", "Difficulty: hardest first"]]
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
  const stat = (n, label, filters) => { const b = h("button", { type: "button", class: "card stat" }, h("span", {}, label), h("strong", {}, String(n))); b.onclick = () => typeof filters === "string" ? (location.hash = filters) : browseWith(filters); return b; };
  const input = h("input", { type: "search", placeholder: "Search projects", "aria-label": "Search projects" });
  const form = h("form", { class: "finder-bar" }, input, h("button", { type: "submit", class: "primary" }, "Search"));
  form.onsubmit = e => { e.preventDefault(); browseWith({ q: input.value }); };
  const evidenced = [...all].filter(i => i.evidence.papers).sort((a, b) => b.evidence.papers - a.evidence.papers).slice(0, 8);
  const collection = level => [h("div", { class: "row-head" }, h("h2", {}, `${level} projects`), (() => { const b = h("button", { type: "button", class: "linklike" }, "See all"); b.onclick = () => browseWith({ difficulty: level }); return b; })()),
    ideaGrid(Finder.sortIdeas(all.filter(i => i.difficulty === level)).slice(0, 3))];
  return [head("Project Finder", "Find a final-year project: what to build, why it matters, what already exists and what still needs investigating.", form), tabs(""),
    db.community && db.community.status === "unavailable" ? h("div", { class: "notice warn", role: "status" }, h("strong", {}, "Community projects could not be loaded right now."), h("p", {}, "The counts below include only the curated and daily-research projects. Try again later.")) : null,
    h("div", { class: "stats" }, stat(all.length, "Total accepted projects", {}), stat(all.filter(i => i.origin === "curated").length, "Curated", { origin: "Curated" }),
      stat(all.filter(i => i.origin === "ai-generated").length, "Daily research", { origin: "AI-discovered" }), stat(all.filter(i => i.origin === "community").length, "Community generated", { origin: "Community" }),
      stat(all.filter(i => i.added === istDay()).length, "Added today", "#/finder/browse"), stat(all.filter(i => i.added >= istDay(6)).length, "Added this week", "#/finder/browse"),
      Finder.OPTIONS.difficulty.map(d => stat(all.filter(i => i.difficulty === d).length, d, { difficulty: d })),
      stat(domains.length, "Domains covered", {}), stat(all.filter(i => i.updates.length).length, "Recently updated", "#/finder/discoveries")),
    h("div", { class: "two" }, chart("Projects by domain", domains, d => browseWith({ domain: d })),
      h("div", { class: "stack" }, chart("Technology distribution", Finder.countBy(all, i => i.technologies).slice(0, 10), t => browseWith({ technology: t })),
        section("Research activity by project", h("p", { class: "muted" }, "Related papers collected so far. This is not a measure of popularity."),
          evidenced.length ? h("table", {}, h("tr", {}, h("th", {}, "Project"), h("th", {}, "Papers")), evidenced.map(i => h("tr", {}, h("td", {}, h("a", { href: `#/idea/${i.id}` }, i.title)), h("td", {}, String(i.evidence.papers))))) : empty("No papers collected yet.")))),
    h("div", { class: "card cta-card" }, h("div", {}, h("h2", {}, "Can't find the right project?"), h("p", { class: "muted" }, "Search the catalogue for any topic, or ask AI for a new project idea.")),
      h("a", { class: "cta primary", href: "#/finder/generator" }, "Open the AI generator")),
    h("div", { class: "row-head" }, h("h2", {}, "Daily discoveries"), h("a", { href: "#/finder/discoveries" }, "All discovery sections")),
    ideaGrid(Finder.sortIdeas(all.filter(i => i.origin === "ai-generated"), "recent").slice(0, 3),
      "No AI-discovered projects have been published yet. They appear here after a daily run finds evidence that passes every check."),
    h("div", { class: "row-head" }, h("h2", {}, "Community contributions"), h("a", { href: "#/finder/generator" }, "Generate an idea")),
    ideaGrid(Finder.sortIdeas(all.filter(i => i.origin === "community"), "recent").slice(0, 3), "No community projects yet. A generated idea that passes every check is published here automatically."),
    h("h2", {}, "Latest additions"), ideaGrid(Finder.sortIdeas(all, "recent").slice(0, 3)),
    h("h2", {}, "Potential research opportunities"), ideaGrid(Finder.sortIdeas(all.filter(i => i.novelty.label === "Potential research opportunity")).slice(0, 3), "Not enough evidence yet to highlight one."),
    Finder.OPTIONS.difficulty.map(collection)];
}

const when = iso => iso ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) + " IST" : "Never";
const table = (headers, rows) => h("div", { class: "scroll" }, h("table", {}, h("tr", {}, headers.map(x => h("th", {}, x))), rows.map(r => h("tr", {}, r.map(c => h("td", {}, c))))));
const KIND_LABEL = { reference: "New paper", repository: "Repository", dataset: "Dataset", technology: "Technology", application: "Application",
  limitation: "Limitation", improvement: "Improvement", opportunity: "Opportunity" };
const evidenceBadge = i => badge(`${i.discovery.evidence_quality} evidence`, { Strong: "good", Moderate: "accent", Limited: "warn" }[i.discovery.evidence_quality]);

function discoveries() {
  const ai = Finder.sortIdeas(db.ideas.filter(i => i.origin === "ai-generated"), "recent");
  const latest = ai.length ? ai[0].discovery.date : "";
  const updated = Finder.sortIdeas(db.ideas.filter(i => i.updates.length), "updated").slice(0, 8);
  const signals = db.discovery?.signals;
  const link = x => h("a", { href: x.url, target: "_blank", rel: "noopener noreferrer" }, x.title);
  const signal = (title, rows, extra) => section(title, rows.length ? h("ul", {}, rows.map(r => h("li", {}, link(r), h("span", { class: "muted" }, ` · ${r.source}${r.published ? " · " + r.published : ""}${extra ? extra(r) : ""}`)))) : empty("Nothing collected yet."));
  return [head("Discoveries", "New projects and project updates found by the daily discovery run. Every item is backed by sources collected that day.", ""), tabs("discoveries"),
    h("div", { class: "row-head" }, h("h2", {}, "Daily discoveries"), latest && h("span", { class: "source" }, `Latest: ${latest}`)),
    h("p", { class: "muted" }, "Published automatically after passing every check. Not manually reviewed: treat as suggestions to verify."),
    ideaGrid(ai.slice(0, 6), "No AI-discovered projects yet. A run publishes a project only when its evidence passes every check, so some days publish none."),
    ai.length > 6 ? h("p", {}, h("a", { href: "#/finder/browse" }, "See all in Browse (filter Source: AI-discovered)")) : null,
    h("h2", {}, "Recently updated"), h("p", { class: "muted" }, "Updates are added beside the original project text and never replace it."),
    updated.length ? updated.map(i => h("div", { class: "card" }, h("h3", {}, h("a", { href: `#/idea/${i.id}` }, i.title)),
      table(["Date", "What changed", "Why", "Source"], i.updates.slice(0, 3).map(u => [u.date, h("span", {}, badge(KIND_LABEL[u.kind] || u.kind), " ", u.text),
        u.origin === "ai-suggested" ? "AI-generated suggestion, grounded in a quoted source" : "Source matched to this project's problem area", link(u.source)])))) : empty("No project has received an update yet."),
    h("h2", {}, "Emerging problems"), h("p", { class: "muted" }, "Problems identified from newly collected evidence, with the limits of existing solutions."),
    ai.length ? table(["Problem", "Domain", "Existing solutions", "Limitations", "Evidence"], ai.slice(0, 10).map(i => [h("a", { href: `#/idea/${i.id}` }, i.problem),
      i.domains.join(", "), i.existing_approaches.join("; "), (i.existing_limitations || []).join("; "), h("span", {}, evidenceBadge(i), ` ${i.discovery.sources.length} sources`)])) : empty("No emerging problems identified yet."),
    h("h2", {}, "Research signals"), signals ? [h("div", { class: "stats" }, Object.entries(signals.counts).map(([k, n]) => h("div", { class: "card stat" }, h("span", {}, ({ paper: "Papers", limitation: "Reported limitations", repository: "Repositories", dataset: "Datasets", announcement: "Announcements" })[k] || k), h("strong", {}, String(n))))),
      h("div", { class: "two" }, signal("Recent papers", signals.papers), signal("Emerging technologies and tools", [...signals.announcements, ...signals.repositories])),
      signal("Public datasets", signals.datasets)] : empty("No signals collected yet.")];
}

function statusPage() {
  const d = db.discovery;
  if (!d) return [head("Discovery status", "Status of the daily discovery run."), tabs("status"), empty("Discovery status is not available yet.")];
  const s = d.status;
  const age = s.last_success ? Math.floor((Date.now() - new Date(s.last_success)) / 864e5) : null;
  const fresh = age === null ? ["No successful run yet", "warn"] : age <= 2 ? [`Fresh (${age} day${age === 1 ? "" : "s"} old)`, "good"] : [`Stale (${age} days old)`, "warn"];
  const card = (label, value, tone) => h("div", { class: "card stat" }, h("span", {}, label), h("strong", { class: "small" }, value), tone ? badge(tone[0], tone[1]) : null);
  const last = d.runs[d.runs.length - 1];
  return [head("Discovery status", "When discovery last ran, whether it worked, and what it found.", ""), tabs("status"), Freshness.panel(db.freshness),
    h("div", { class: "stats" }, card("Last attempted", when(s.last_attempt)), card("Last successful", when(s.last_success)),
      card("AI analysis", s.ai), card("Data freshness", "", fresh)),
    h("p", { class: "muted" }, "Scheduled daily; GitHub may start it hours late."),
    last && last.notes.length ? h("div", { class: "notice" }, h("strong", {}, "Latest run"), list(last.notes)) : null,
    section("Sources", Object.keys(s.sources).length ? table(["Source", "Last run"], Object.entries(s.sources).map(([k, ok]) => [k, badge(ok ? "Reached" : "Not reached", ok ? "good" : "warn")])) : empty("No run recorded yet.")),
    h("h2", {}, "Discovery history"),
    d.runs.length ? table(["Date", "Status", "Sources collected", "Generated", "Published", "Rejected", "Merged into updates", "Updates", "Notes"],
      [...d.runs].reverse().map(r => [r.date, badge(r.status, { success: "good", partial: "warn", failed: "warn" }[r.status]), r.sources_collected, r.generated, r.published, r.rejected, r.converted_to_updates, r.updates, r.notes.join("; ") || "–"]))
      : empty("No discovery runs yet. The first one happens at the next scheduled time."),
    h("p", { class: "muted" }, `${d.totals.published} project${d.totals.published === 1 ? "" : "s"} published, ${d.totals.updates} update${d.totals.updates === 1 ? "" : "s"} added, ${d.totals.rejected} proposal${d.totals.rejected === 1 ? "" : "s"} rejected by validation (details are kept privately).`)];
}

function finderPage(mode) {
  if (!db.ideas.length) {
    const retry = h("button", { type: "button" }, "Try again");
    retry.onclick = start;
    return [head("Project Finder", "The project catalogue could not be loaded."), retry];
  }
  if (mode === "browse") return browse();
  if (mode === "generator") return generatorPage();
  if (mode === "ideas") return savedIdeasPage();
  if (mode && mode.startsWith("generated/")) return savedIdeaPage(mode.slice(10));
  if (mode === "discoveries") return discoveries();
  if (mode === "status") return statusPage();
  if (mode === "guide") return guide();
  if (mode === "saved") return [head("Saved projects", "Saved in this browser only."), tabs("saved"), ideaGrid(db.ideas.filter(i => Saved.has(i.id)), "No saved projects yet. Use the Save button on any project.")];
  return dashboard();
}

function ideaPage(id) {
  const i = db.ideas.find(x => x.id === id);
  if (!i) return [empty("Project not found."), h("p", {}, h("a", { href: "#/finder/browse" }, "Browse all projects"))];
  const community = i.origin === "community", src = community ? "AI-generated, automated checks only" : "Curated";
  const ref = pid => { const r = i.references.find(x => x.id === pid); return community && r ? ext(r.url, r.title) : h("a", { href: `#/item/${pid}` }, r ? r.title : "source paper"); };
  const block = (title, source, ...body) => h("section", { class: "block card" }, h("div", { class: "row-head" }, h("h2", {}, title), source && h("span", { class: "source" }, source)), body);
  const tocOf = nodes => nodes.map(node => {
    const b = h("button", { type: "button", class: "chip" }, node.querySelector("h2").textContent);
    b.onclick = () => node.scrollIntoView({ block: "start" });
    return b;
  });
  const more = (summary, ...body) => h("details", {}, h("summary", {}, summary), body);
  const table = (headers, rows) => h("div", { class: "scroll" }, h("table", {}, h("tr", {}, headers.map(x => h("th", {}, x))), rows.map(r => h("tr", {}, r.map(c => h("td", {}, c))))));
  const flow = steps => h("ol", { class: "flow" }, steps.map(s => h("li", {}, s)));
  const milestones = Finder.planSections(i).find(s => s[0] === "Development milestones")[1].split("\n").map(s => s.replace(/^- Month \d+: /, ""));
  const blocks = [
    block("Project overview", src, h("p", { class: "lead" }, i.summary),
      table(["Domain", "Subdomain", "Difficulty", "Complexity", "Duration", "Budget"], [[i.domains.join(", "), i.subdomain, i.difficulty, i.complexity, Finder.duration(i), `${i.budget} (${i.cost_estimate})`]]),
      h("h3", {}, "Real-world applications"), list(i.applications), h("h3", {}, "For"), chips(i.users),
      more("How complexity is estimated", h("p", {}, "Points for difficulty level, more than four months, five or more modules, and special hardware."))),
    block("Problem statement", src, h("p", { class: "lead" }, i.problem)),
    block("Why this project matters", src, h("p", {}, i.why)),
    block("Proposed solution", community ? "AI-generated suggestion" : "Curated suggestion", h("p", {}, i.solution), h("p", { class: "why" }, h("strong", {}, "What's different "), i.different, " (a direction to verify, not a proven difference)"),
      h("h3", {}, "Suggested modules"), list(i.modules)),
    block("Technology stack", src, table(["Area", "Details"], [["Stack", i.stack.join(", ")], ["Skills required", i.skills.join(", ")], ["Hardware", i.hardware]]),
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
    block("Future scope", community ? "AI-generated suggestion" : "Curated suggestion", list(i.future)),
  ];
  if (i.origin === "ai-generated") {
    const d = i.discovery;
    blocks.splice(1, 0, block("How this project was discovered", "AI-assisted, validated", h("p", {}, `Discovered ${d.date}. ${d.status}.`),
      table(["Check", "Score (0–5)"], Object.entries(d.scores).map(([k, v]) => [k[0].toUpperCase() + k.slice(1), String(v)])),
      h("p", {}, evidenceBadge(i), badge(`Confidence ${Math.round(d.confidence * 100)}%`), badge(`Total ${d.total}/${d.max_total}`)),
      h("p", { class: "why" }, "The opportunity is an estimate from collected evidence, not a verified claim of originality."),
      h("h3", {}, "Evidence used"), table(["Type", "Source", "Collected"], d.sources.map(s => [s.kind, h("a", { href: s.url, target: "_blank", rel: "noopener noreferrer" }, s.title), s.collected]))));
  }
  if (community) {
    const c = i.community;
    blocks.splice(1, 0, block("Publication record", "Community generated · published automatically", table(["Field", "Value"], [["Source type", "Community Generated"], ["Created", i.added], ["Last verified", c.last_verified],
      ["Quality score", `${c.score}/100 (explainable, automated)`], ["Verification", c.verification || "Automated checks passed; not human reviewed"]]),
      h("p", { class: "why" }, "Generated by AI from a visitor's topic and published after automated duplicate, reference and quality checks. No person has reviewed it. Verify every claim and source before relying on it. No personal details are stored with it.")));
    blocks.splice(blocks.length - 2, 0, block("Proposed roadmap (AI-generated)", "Estimated", h("ol", { class: "timeline" }, i.roadmap.map(r => h("li", {}, h("strong", {}, `${r.phase} · about ${r.weeks} week${r.weeks === 1 ? "" : "s"}`), h("span", {}, r.tasks.join("; ")))))));
  }
  if (i.updates.length) {
    blocks.splice(blocks.length - 1, 0, block("Updates since publication", "Added separately; original text unchanged",
      table(["Date", "Type", "What changed", "Why", "Source"], i.updates.slice(0, 15).map(u => [u.date, KIND_LABEL[u.kind] || u.kind, u.text,
        u.origin === "ai-suggested" ? "AI-generated suggestion, grounded in a quoted source" : "Matched to this project's problem area",
        h("a", { href: u.source.url, target: "_blank", rel: "noopener noreferrer" }, u.source.title)]))));
  }
  const similar = Finder.related(db.ideas, i);
  return [h("p", {}, h("a", { href: "#/finder/browse" }, "← All projects")),
    h("div", { class: "page-head" }, h("span", { class: "eyebrow" }, `${i.domains[0]} · ${i.subdomain}`), h("h1", {}, i.title),
      h("p", {}, badge(i.difficulty, LEVEL_TONE[i.difficulty]), badge(`${i.complexity} complexity`, LEVEL_TONE[i.complexity]), badge(Finder.duration(i)), i.categories.map(c => badge(c))),
      h("div", { class: "actions-row" }, h("a", { class: "cta primary", href: `#/plan/${i.id}` }, "Build my project plan"), saveButton(i))),
    h("div", { class: "chips toc", "aria-label": "Sections" }, tocOf(blocks)), h("div", { class: "detail wide" }, blocks),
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
