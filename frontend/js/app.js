/* UI rendering. All third-party text is added as text nodes; never as HTML. */
"use strict";
let DOMAINS = ["AI/ML","Deep Learning","Cybersecurity","Cloud Computing","UI/UX and HCI","Computer Vision","NLP","Edge AI/IoT","Accessibility Technology","Interdisciplinary"];
const PAGE = 18;
const $ = s => document.querySelector(s);
const main = $("#main"), form = $("#filters"), search = $("#search");
let db = null, shown = 1, renderId = 0; // shown = current page number

const safeUrl = u => /^https?:\/\//i.test(u || "") ? u : null;
function h(tag, attrs = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) node.setAttribute(k, v);
  node.append(...kids.flat(Infinity).filter(k => k != null && k !== false && k !== ""));
  return node;
}
const ext = (url, label) => safeUrl(url) ? h("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, label || url) : h("span", {}, label || "No link");
const list = items => h("ul", {}, (items || []).map(i => h("li", {}, i)));
const empty = msg => h("div", { class: "empty" }, msg);
const kind = r => r.id.slice(0, 3);
const skeleton = () => h("div", { class: "grid", "aria-busy": "true", "aria-label": "Loading" }, [1, 2, 3, 4, 5, 6].map(() => h("div", { class: "card skeleton" })));
const TONE = { "Verified metadata": "good", "Partially verified": "warn", "Source unavailable": "bad", "Requires manual verification": "warn",
  "Potentially differentiated": "good", "High": "good", "Low": "bad" };
const badge = (label, tone) => label ? h("span", { class: "badge " + (tone || TONE[label] || "") }, label) : null;
const statusOf = r => r.verification?.status;
const noveltyOf = r => r.classification || r.novelty_assessment;

function istDay(offset = 0) {
  return new Date(Date.now() + 5.5 * 3600e3 - offset * 86400e3).toISOString().slice(0, 10);
}
const filters = () => Object.fromEntries(new FormData(form));
function applyFilters(rows) {
  const f = filters();
  let from = "", to = "";
  if (f.range === "today") from = to = istDay();
  else if (f.range === "yesterday") from = to = istDay(1);
  else if (f.range === "7" || f.range === "30") { from = istDay(+f.range - 1); to = istDay(); }
  else if (f.range === "custom") { from = f.from; to = f.to; }
  const date = r => r[f.field] || r.first_seen || "";
  return rows.filter(r => (!f.domain || r.domain === f.domain)
      && (!from || date(r) >= from) && (!to || date(r) <= to)
      && (!f.status || statusOf(r) === f.status)
      && (!f.novelty || noveltyOf(r) === f.novelty)
      && (!f.feasibility || r.feasibility === f.feasibility)
      && (f.loose === "on" || r.relevance !== "low"))
    .sort((a, b) => (f.order === "relevance" && relevance(b) - relevance(a))
      || (f.order === "old" ? 1 : -1) * date(a).localeCompare(date(b)));
}

/* Search words in the title count most; without a search, verified and multi-topic records rank first. */
function relevance(r) {
  const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length) return words.reduce((n, w) => n + (r.title.toLowerCase().includes(w) ? 3 : 0) + (haystack(r).split(w).length - 1 > 2 ? 1 : 0), 0);
  return (statusOf(r) === "Verified metadata" ? 2 : 0) + (r.topic_ids?.length || 0);
}

function haystack(r) {
  if (!r._hay) {
    const parts = [];
    (function walk(v) { if (typeof v === "string") parts.push(v); else if (v && typeof v === "object") Object.values(v).forEach(walk); })(r);
    Object.defineProperty(r, "_hay", { value: parts.join(" ").toLowerCase() });
  }
  return r._hay;
}
const matches = (r, q) => {
  const analysis = db.analyses.get(r.id);
  const text = haystack(r) + (analysis ? " " + haystack(analysis) : "");
  return q.toLowerCase().split(/\s+/).filter(Boolean).every(w => text.includes(w));
};

function card(r) {
  const summary = r.problem || r.not_addressed || r.objective || r.abstract || "";
  return h("a", { class: "card", href: `#/item/${r.id}` },
    badge({ PAP: "Paper", GAP: "Research gap", PRJ: "Project proposal" }[kind(r)]), badge(statusOf(r)), badge(noveltyOf(r)),
    r.feasibility && badge(`Feasibility: ${r.feasibility}`, TONE[r.feasibility]),
    h("h3", {}, r.title),
    h("p", {}, summary.length > 170 ? summary.slice(0, 170) + "…" : summary),
    h("p", {}, [r.domain, r.publication_date ? `Published ${r.publication_date}` : `Added ${r.first_seen}`, r.authors?.slice(0, 2).join(", ")].filter(Boolean).join(" · ")));
}
function pager(total, size) {
  const pages = Math.ceil(total / size);
  if (pages <= 1) return null;
  const go = (label, page) => {
    const b = h("button", { type: "button", disabled: page < 1 || page > pages }, label);
    b.onclick = () => { shown = page; render(); window.scrollTo(0, 0); };
    return b;
  };
  return h("div", { class: "pager" }, go("Previous", shown - 1), h("span", {}, `Page ${shown} of ${pages}`), go("Next", shown + 1));
}
function cards(rows, none) {
  if (!rows.length) return empty(none || "No records match. Try clearing the filters.");
  shown = Math.min(shown, Math.ceil(rows.length / PAGE));
  return h("div", {}, h("p", { class: "muted" }, `${rows.length} result${rows.length === 1 ? "" : "s"}`),
    h("div", { class: "grid" }, rows.slice((shown - 1) * PAGE, shown * PAGE).map(card)), pager(rows.length, PAGE));
}
function bars(pairs) {
  const max = Math.max(1, ...pairs.map(p => p[1]));
  return pairs.length ? h("div", {}, pairs.map(([label, n]) => h("div", { class: "bar" }, h("span", {}, label),
    h("span", {}, h("i", { style: `width:${n / max * 100}%` })), h("span", {}, String(n))))) : empty("No data yet.");
}
const count = (rows, key) => Object.entries(rows.reduce((a, r) => (a[r[key]] = (a[r[key]] || 0) + 1, a), {}));
const section = (title, ...body) => h("section", { class: "card" }, h("h2", {}, title), ...body);

const monthName = m => new Date(m + "-01T00:00:00Z").toLocaleDateString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
const byMonth = (rows, key) => count(rows.map(r => ({ m: (r[key] || "").slice(0, 7) })).filter(r => r.m), "m")
  .sort((a, b) => a[0].localeCompare(b[0])).slice(-18).map(([m, n]) => [monthName(m), n]);
const related = () => db.papers.filter(p => p.relevance !== "low");

function overview() {
  const totals = db.meta.totals || {};
  const stat = (n, label, href) => h("a", { class: "card stat", href }, h("span", {}, label), h("strong", {}, String(n)));
  const activity = db.runs.slice(-14).map(r => [r.date, r.new_papers]);
  return [h("div", { class: "hero" }, h("h1", {}, "Research intelligence, with the evidence attached"),
      h("p", {}, "Discover recent papers, compare them, and explore potential research gaps that link back to their sources.")),
    h("div", { class: "stats" }, stat(totals.papers ?? db.papers.length, "Research papers", "#/research"),
      stat(totals.gaps ?? db.gaps.length, "Potential research gaps", "#/gaps"), stat(totals.projects ?? db.projects.length, "Project proposals", "#/projects"),
      stat(db.analyses.size, "Papers with AI-assisted analysis", "#/reviews")),
    !db.papers.length && empty("Research collection has not started yet. Please check back soon."),
    h("div", { class: "two" }, section("Papers by domain", bars(count(related(), "domain").sort((a, b) => b[1] - a[1]))),
      section("Recently added papers by day", bars(activity))),
    h("h2", {}, "Latest research"), h("div", { class: "grid" }, [...related()].sort((a, b) => b.publication_date.localeCompare(a.publication_date)).slice(0, 6).map(card)),
    db.projects.length ? [h("h2", {}, "Latest project proposals"), h("div", { class: "grid" }, db.projects.slice(0, 3).map(card))] : null];
}

function detail(id) {
  const r = [...db.papers, ...db.gaps, ...db.projects].find(x => x.id === id);
  if (!r) return [empty("Record not found.")];
  const paper = pid => db.papers.find(p => p.id === pid);
  const ref = pid => { const p = paper(pid); return p ? h("span", {}, h("a", { href: `#/item/${pid}` }, p.title), ` (${p.publication_date}, ${p.verification.status}) `, ext(p.url, "source")) : pid; };
  const out = [h("h1", {}, r.title), badge(r.domain), badge(statusOf(r)), badge(noveltyOf(r)), h("p", {}, `ID ${r.id} · added ${r.first_seen}`), recordTools(r)];
  const add = (title, node) => node && out.push(h("h2", {}, title), node);
  const p = t => t && h("p", {}, t);
  if (kind(r) === "PAP") {
    add("Citation", p(`${r.authors.join(", ")} (${r.publication_date.slice(0, 4)}). ${r.title}. ${r.venue}`));
    add("Source", h("p", {}, ext(r.url), r.doi && h("br"), r.doi && ext(`https://doi.org/${r.doi}`, `DOI: ${r.doi}`)));
    add("Publication date", p(r.publication_date));
    add("Indexed in", p((r.sources || []).join(", ")));
    add("Analysis basis", p(r.analysis_basis === "abstract-only" ? "Abstract only. The full paper was not read." : "Metadata only."));
    add("Objective (quoted from abstract)", r.objective ? h("blockquote", {}, r.objective) : p("Not stated in a recognised form."));
    add("Methodology (keywords found in abstract)", p(r.methodology.join(", ") || "Not determined."));
    add("Limitations (quoted from abstract)", r.limitations.length ? h("div", {}, r.limitations.map(s => h("blockquote", {}, s))) : p("None stated in the abstract."));
    add("Abstract", p(r.abstract));
    out.push(...analysisBlock(db.analyses.get(r.id)));
    const v = r.verification;
    add("Metadata check", h("div", {}, p(`${v.status}. Checked ${v.checked_at.slice(0, 10)}. This confirms publication details, not the findings.`), list(v.flags)));
  } else if (kind(r) === "GAP") {
    add("Evidence label", p(r.evidence_label));
    const note = db.notes[r.id];
    add("Confidence and validation", p(`Confidence: ${r.confidence || "Low"}. ${note ? `${note.status} (${note.reviewer || "reviewer not named"}, ${note.date || "undated"})` : r.validation_status || "Not manually validated"}.`));
    add("Manual validation notes", p(note?.note || "None. Add notes in data/validation_notes.json."));
    add("What existing research addresses", list(r.existing_research.map(e => h("span", {}, ref(e.paper_id), e.statement && h("blockquote", {}, e.statement)))));
    add(r.limitations_relate_to_gap ? "Documented limitations related to this gap" : "Documented limitations (general, not specific to this gap)",
      r.documented_limitations.length ? list(r.documented_limitations.map(l => h("span", {}, `“${l.quote}” — `, ref(l.paper_id)))) : p("None found in the screened abstracts."));
    add("What is not adequately addressed (interpretation)", p(r.not_addressed));
    add("Why it matters (hypothesis)", p(r.why_it_matters));
    add("Further research needed", list(r.further_research));
    const e = r.evidence, found = x => x ? `${x.count}` : "not checked";
    if (r.assisted) add("Screening evidence", p(`${e.papers_screened} papers compared with AI assistance. No wider prior-art search was run for this item.`));
    else add("Screening evidence", list([`Papers screened: ${e.papers_screened}`, `Search phrase: ${e.search_phrase}`, `OpenAlex title/abstract matches: ${e.openalex_matches ?? "not checked"}`,
      `GitHub repositories: ${found(e.repositories)}`, `Zenodo datasets: ${found(e.datasets)}`, `Checked: ${e.checked_at}`]));
    add("Open-source implementations", e.repositories?.examples.length ? list(e.repositories.examples.map(x => ext(x.url, x.name))) : null);
    add("References", list(r.references.map(ref)));
  } else {
    out.push(badge(`Feasibility: ${r.feasibility}`, TONE[r.feasibility]), badge(r.validation, "warn"),
      h("p", { class: "notice" }, r.assisted ? "AI-assisted concept drawn from the cited evidence. Validate it before relying on it." : "Concept template matched with literature screening. Validate it before relying on it."));
    add("Real-world problem", p(r.problem)); add("Target users", list(r.target_users)); add("Existing approaches", list(r.existing_approaches));
    add("Research gap", h("p", {}, r.research_gap, " ", h("a", { href: `#/item/${r.gap_id}` }, "See evidence")));
    add("Proposed solution", p(r.proposed_solution)); add("Key innovation", p(r.key_innovation));
    add("Objectives", r.objectives && list(r.objectives)); add("Methodology", r.methodology && list(r.methodology)); add("System architecture", list(r.architecture));
    add("Technology stack", list(r.technology_stack)); add("Dataset requirements", list(r.dataset_requirements));
    add("Candidate datasets from automatic search (check relevance and licence)", r.dataset_search_results.length ? list(r.dataset_search_results.map(d => ext(d.url, d.name))) : p("None found."));
    add("Data collection strategy", p(r.data_collection)); add("Hardware requirements", p(r.hardware));
    add("Four-member team contribution", list(r.team.map(t => `${t.member}: ${t.responsibility}`)));
    add("Six-month roadmap", list(r.roadmap.map(m => `Month ${m.month}: ${m.milestone}`)));
    add("Evaluation metrics", list(r.evaluation_metrics)); add("Expected outcome", p(r.expected_outcome));
    add("Risks and limitations", list(r.risks)); add("Estimated implementation cost", p(r.estimated_cost));
        add("Research references", list(r.references.map(ref)));
  }
  return [h("article", { class: "detail" }, out)];
}

/* Small Markdown reader for this project's own reports: headings, lists, quotes, links, bold. */
function inline(text) {
  const nodes = [];
  const re = /\[((?:\\.|[^\]\\])*)\]\((https?:\/\/[^)\s]+)\)|\*\*(.+?)\*\*/g;
  const un = s => s.replace(/\\([\\`*_\[\]<>|#])/g, "$1");
  let last = 0, m;
  while ((m = re.exec(text))) {
    nodes.push(un(text.slice(last, m.index)), m[2] ? ext(m[2], un(m[1])) : h("strong", {}, un(m[3])));
    last = re.lastIndex;
  }
  nodes.push(un(text.slice(last)));
  return nodes;
}
function markdown(src) {
  const root = h("article", { class: "detail" });
  let ul = null;
  for (const line of src.split("\n")) {
    const head = line.match(/^(#{1,3}) (.*)/);
    if (line.startsWith("- ")) { if (!ul) root.append(ul = h("ul")); ul.append(h("li", {}, inline(line.slice(2)))); continue; }
    ul = null;
    if (head) root.append(h("h" + head[1].length, {}, inline(head[2])));
    else if (line.trim()) root.append(h("p", {}, inline(line)));
  }
  return root;
}
const fileName = p => p.split("/").pop();
const niceName = p => fileName(p).replace(/\.(md|pdf)$/, "").replace(/-run(\d+)$/, " (update $1)").replace("-weekly", " weekly").replace("-monthly", " monthly");
function files(title, paths, none, level = "h1") {
  return [h(level, {}, title), paths?.length ? h("div", { class: "grid" }, paths.map(p => p.endsWith(".pdf")
    ? h("a", { class: "card", href: p }, h("h3", {}, niceName(p)), h("p", {}, "Download PDF"))
    : h("a", { class: "card", href: `#/doc/${p}` }, h("h3", {}, niceName(p)), h("p", {}, "Read online")))) : empty(none)];
}

function timeline() {
  const days = [...new Set(db.papers.map(p => p.first_seen))].sort().reverse();
  const on = (rows, d) => rows.filter(r => r.first_seen === d);
  const group = (label, rows) => rows.length ? h("details", {}, h("summary", {}, `${rows.length} ${label}`), list(rows.map(r => h("a", { href: `#/item/${r.id}` }, r.title)))) : null;
  return [h("h1", {}, "Research timeline"),
    h("div", { class: "two" }, section("Publications by month", bars(byMonth(related(), "publication_date"))),
      section("Added to the library by month", bars(byMonth(related(), "first_seen")))),
    h("h2", {}, "Day by day"), days.length ? h("div", {}, days.slice((shown - 1) * 10, shown * 10).map(d => h("section", { class: "card day" }, h("h3", {}, d),
      group("papers added", on(db.papers, d)), group("potential research gaps", on(db.gaps, d)), group("project proposals", on(db.projects, d)),
      (db.meta.daily_reports || []).filter(p => fileName(p).startsWith(d)).map(p => h("p", {}, h("a", { href: `#/doc/${p}` }, "Read the daily summary"))))),
      pager(days.length, 10)) : empty("No research activity yet.")];
}

function monthlyPage() {
  const months = [...new Set(db.papers.map(p => p.first_seen.slice(0, 7)))].sort().reverse();
  return [h("h1", {}, "Monthly insights"), months.length ? months.map(m => {
    const rows = related().filter(p => p.first_seen.startsWith(m));
    return h("section", { class: "card day" }, h("h2", {}, monthName(m)),
      h("p", { class: "muted" }, `${rows.length} papers added, ${db.gaps.filter(g => g.first_seen.startsWith(m)).length} potential research gaps, ${db.projects.filter(g => g.first_seen.startsWith(m)).length} project proposals.`),
      bars(count(rows, "domain").sort((a, b) => b[1] - a[1])));
  }) : empty("No monthly data yet."),
    files("Downloadable summaries", [...(db.meta.monthly_pdfs || []), ...(db.meta.monthly_reports || [])], "A written summary is published after each month ends.", "h2")];
}

async function view(route, arg) {
  const q = search.value.trim();
  if (q && !["compare", "workspace", "item", "finder", "idea", "plan"].includes(route)) return [h("h1", {}, `Search: ${q}`),
    Finder.searchIdeas(db.ideas, q).length ? [h("h2", {}, "Project ideas"), h("div", { class: "grid" }, Finder.searchIdeas(db.ideas, q).slice(0, 6).map(ideaCard)), h("h2", {}, "Research records")] : null, cards(applyFilters([...db.projects, ...db.gaps, ...db.papers].filter(r => matches(r, q))))];
  switch (route) {
    case "research": return [h("h1", {}, "Latest research"), cards(applyFilters(db.papers), db.papers.length ? undefined : "No papers collected yet.")];
    case "gaps": return [h("h1", {}, "Research gaps"), cards(applyFilters(db.gaps), db.gaps.length ? undefined : "No research gaps identified yet."), insightsBlock()];
    case "projects": return [h("h1", {}, "Project proposals"), cards(applyFilters(db.projects), db.projects.length ? undefined : "No project proposals yet.")];
    case "domains": {
      const all = [...db.projects, ...db.gaps, ...db.papers];
      return [h("h1", {}, "Domain explorer"), h("div", { class: "grid" }, DOMAINS.map(d => {
        const b = h("button", { type: "button", class: "card" }, h("h3", {}, d), h("p", {}, `${all.filter(r => r.domain === d).length} records`));
        b.onclick = () => { form.elements.domain.value = d; shown = 1; render(); };
        return b;
      })), filters().domain ? cards(applyFilters(all)) : null];
    }
    case "references": return [h("h1", {}, "References"), h("p", {}, h("a", { href: "references/references.bib", download: "" }, "Download BibTeX")),
      db.papers.length ? h("ol", { start: (shown - 1) * 40 + 1 }, applyFilters(db.papers).slice((shown - 1) * 40, shown * 40).map(p => h("li", {}, `${p.authors.join(", ")} (${p.publication_date.slice(0, 4)}). `,
        h("a", { href: `#/item/${p.id}` }, p.title), ". ", ext(p.url, "Source"), " ", badge(p.verification.status)))) : empty("No references yet."), pager(applyFilters(db.papers).length, 40)];
    case "reviews": {
      const analysed = applyFilters(db.papers.filter(x => db.analyses.has(x.id)));
      return [h("h1", {}, "AI-assisted paper analyses"), cards(analysed, "Detailed analyses are being prepared. Abstracts and sources are available now."),
        ...files("Literature reviews", db.meta.literature_reviews, "No literature reviews yet.")];
    }
    case "finder": return finderPage(arg);
    case "idea": return ideaPage(arg);
    case "plan": return planPage(arg);
    case "compare": return comparePage();
    case "graph": return graphPage(arg);
    case "workspace": return workspacePage();
        case "monthly": return monthlyPage();
    case "daily": return files("Daily reports", db.meta.daily_reports, "No daily reports yet.");
    case "weekly": return files("Weekly reports", [...(db.meta.weekly_pdfs || []), ...(db.meta.weekly_reports || [])], "No weekly reports yet.");
    case "timeline": return timeline();
    case "item": return detail(arg);
    case "doc": {
      if (!/^(reports\/(daily|weekly|monthly)|literature-reviews)\/[\w.-]+\.md$/.test(arg)) return [empty("Unknown document.")];
      try { return [h("p", {}, h("a", { href: arg, download: "" }, "Download Markdown"), " ", button("Print or save as PDF", () => window.print())), markdown(await Data.text(arg))]; } catch (e) { return [empty(`Could not load the document. ${e.message}`)]; }
    }
    default: return overview();
  }
}

function showStatus() {
  const when = db.meta.last_success ? new Date(db.meta.last_success).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) + " IST" : null;
  let msg = when ? `Research updated ${when}` : db.errors.length ? "Research is temporarily unavailable" : "Awaiting the first research update";
  if (db.errors.length) msg += " · Some content could not be loaded. Use Refresh to try again.";
  $("#status").textContent = msg;
  $("#status").classList.toggle("error", db.errors.length > 0);
}

const INTRO = {
  research: "Recent papers with their sources and metadata checks.", reviews: "AI-assisted summaries with quoted evidence, and written reviews.",
  gaps: "Hypotheses worth checking. None is a proven gap.", projects: "Proposals produced alongside the research screening.",
  domains: "Choose a domain to see its records.", timeline: "When papers were published and when they were added.",
  compare: "Put two to five papers side by side.", graph: "Follow links between topics, papers and authors.", workspace: "Your saved records and notes.",
  daily: "Short summaries of each update.", weekly: "A weekly digest, online or as PDF.", monthly: "Monthly totals and summaries.", references: "Citation details for every collected paper.",
};
/* Consistent headings; long record views are split into section cards. */
function present(route, nodes) {
  const title = nodes.findIndex(n => n.tagName === "H1");
  if (INTRO[route] && title >= 0 && !search.value.trim()) nodes.splice(title + 1, 0, h("p", { class: "intro" }, INTRO[route]));
  for (const article of nodes.filter(n => route === "item" && n.matches?.("article.detail"))) {
    let box = null;
    for (const child of [...article.childNodes]) {
      if (child.tagName === "H2") {
        box = h("section", { class: "block card" });
        article.insertBefore(box, child);
      }
      if (!box) continue;
      if (box.firstChild?.textContent === "Abstract" && child.tagName === "P") {
        const wrap = h("details", {}, h("summary", {}, "Read the abstract"));
        child.replaceWith(wrap);
        wrap.append(child);
        box.append(wrap);
      } else box.append(child);
    }
  }
  return nodes;
}

async function render() {
  if (!db) return;
  const mine = ++renderId;
  let [, route = "overview", ...rest] = location.hash.split("/");
  if (!route || route === "usage") route = "overview";
  document.body.classList.remove("menu-open");
  $("#menu").setAttribute("aria-expanded", "false");
  const arg = decodeURIComponent(rest.join("/"));
  const f = filters();
  document.querySelectorAll(".custom").forEach(n => n.hidden = f.range !== "custom");
  form.hidden = !(search.value.trim() || ["research", "reviews", "gaps", "projects", "domains", "references"].includes(route));
  document.querySelectorAll("nav a").forEach(a => a.getAttribute("href") === `#/${["idea", "plan"].includes(route) ? "finder" : route}` ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"));
  const needsAll = search.value.trim() || f.range || f.domain || f.status || f.order === "old" || ["item", "references", "timeline", "domains", "reviews", "compare", "graph", "workspace"].includes(route);
  if (needsAll && !db.complete) { main.replaceChildren(skeleton()); await Data.loadHistory(db); showStatus(); }
  const nodes = (await view(route, arg)).flat(Infinity).filter(Boolean);
  if (mine === renderId) main.replaceChildren(...present(route, nodes));
}

async function start() {
  $("#status").textContent = "Loading research…";
  main.replaceChildren(skeleton());
  db = await Data.load();
  if (db.domains) DOMAINS = db.domains;
  form.elements.domain.replaceChildren(h("option", { value: "" }, "All"), ...DOMAINS.map(d => h("option", {}, d)));
  showStatus();
  render();
}

let timer;
search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => { shown = 1; render(); }, 200); });
form.addEventListener("change", () => { shown = 1; render(); });
form.addEventListener("submit", e => e.preventDefault());
form.addEventListener("reset", () => setTimeout(() => { shown = 1; search.value = ""; render(); }));
$("#menu").onclick = () => $("#menu").setAttribute("aria-expanded", String(document.body.classList.toggle("menu-open")));
document.addEventListener("keydown", e => { if (e.key === "Escape") document.body.classList.remove("menu-open"); });
window.addEventListener("hashchange", () => { if (location.hash === "#main") return; shown = 1; search.value = ""; render(); window.scrollTo(0, 0); });
$("#refresh").onclick = start;
$("#theme").onclick = () => {
  const dark = document.documentElement.dataset.theme ? document.documentElement.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  const next = dark ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("rp-theme", next); } catch (e) { /* storage blocked */ }
};
try { const t = localStorage.getItem("rp-theme"); if (t) document.documentElement.dataset.theme = t; } catch (e) { /* storage blocked */ }
start();
