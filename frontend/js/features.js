/* Comparison, knowledge graph, workspace, AI usage and monthly pages. Uses helpers from app.js. */
"use strict";
const Store = (() => {
  const blank = () => ({ items: {}, compare: [] });
  let state = blank();
  try { state = { ...blank(), ...JSON.parse(localStorage.getItem("rp-workspace") || "{}") }; } catch (e) { /* storage blocked */ }
  const persist = () => { try { localStorage.setItem("rp-workspace", JSON.stringify(state)); } catch (e) { /* kept in memory only */ } };
  return {
    get: () => state,
    item: id => state.items[id],
    set(id, patch) { state.items[id] = { collection: "", note: "", status: "Idea", ...state.items[id], ...patch }; persist(); },
    remove(id) { delete state.items[id]; persist(); },
    toggleCompare(id) {
      const i = state.compare.indexOf(id);
      if (i >= 0) state.compare.splice(i, 1); else if (state.compare.length < 5) state.compare.push(id);
      persist();
    },
    merge(data) {
      for (const [id, v] of Object.entries(data?.items || {})) {
        if (/^(PAP|PRJ|GAP)-[0-9a-f]{12}$/.test(id))
          state.items[id] = { collection: String(v.collection || ""), note: String(v.note || ""), status: String(v.status || "Idea") };
      }
      persist();
    },
  };
})();

const button = (label, onclick) => { const b = h("button", { type: "button" }, label); b.onclick = onclick; return b; };

function recordTools(r) {
  const saved = Store.item(r.id);
  const out = [button(saved ? "Remove from workspace" : "Save to workspace", () => { saved ? Store.remove(r.id) : Store.set(r.id, {}); render(); })];
  if (kind(r) === "PAP") {
    const chosen = Store.get().compare.includes(r.id);
    out.push(" ", button(chosen ? "Remove from comparison" : "Add to comparison", () => { Store.toggleCompare(r.id); render(); }),
      " ", h("a", { href: `#/graph/${r.id}` }, "Show in graph"), " ", h("a", { href: "#/compare" }, `Compare (${Store.get().compare.length}/5)`));
  }
  return h("p", {}, out);
}

function analysisBlock(a) {
  if (!a) return [h("h2", {}, "AI analysis"), h("p", {}, "Pending. No AI analysis is stored for this paper.")];
  const out = [h("h2", {}, "AI analysis"), h("p", {}, badge(a.analysis_basis), badge(a.quality_status === "grounded" ? "Quotes found in source" : "Some statements removed", a.quality_status === "grounded" ? "good" : "warn")),
    h("p", {}, `${a.model}, ${a.analysed_at}. A matching quote does not prove the summary or the paper is correct.`)];
  for (const [key, label] of [["objective", "Objective"], ["problem", "Problem"], ["methodology", "Methodology"], ["datasets", "Datasets"],
    ["results", "Reported results"], ["limitations", "Limitations"], ["future_work", "Future research directions"], ["technologies", "Technologies"]]) {
    const claims = [].concat(a.fields[key] || []);
    out.push(h("h3", {}, label), claims.length ? list(claims.map(c => h("span", {}, c.text, h("blockquote", {}, `“${c.quote}”`)))) : h("p", {}, "Not stated in the analysed text."));
  }
  return out;
}

function comparePage() {
  const papers = Store.get().compare.map(id => db.papers.find(p => p.id === id)).filter(Boolean);
  const out = [h("h1", {}, "Paper comparison"), h("p", {}, "Open a paper and choose “Add to comparison”. Pick 2 to 5.")];
  if (papers.length) out.push(h("ul", {}, papers.map(p => h("li", {}, h("a", { href: `#/item/${p.id}` }, p.title), " ", button("Remove", () => { Store.toggleCompare(p.id); render(); })))));
  if (papers.length < 2) return [...out, empty("Not enough papers selected.")];
  const { table, terms } = comparePapers(papers, db.analyses);
  out.push(h("div", { class: "scroll" }, h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Aspect"), papers.map(p => h("th", {}, p.title)))),
    h("tbody", {}, table.map(row => h("tr", {}, h("th", {}, row.label), row.cells.map(c => h("td", {}, c.length ? list(c) : "Not stated"))))))),
    h("h2", {}, "Similarities and differences"), h("p", {}, "Exact wording matches only; different phrasing of the same idea is not detected."),
    list(terms.map(t => `${t.key}: shared by all — ${t.shared.join(", ") || "none"}; unique to one — ${t.distinct.join(", ") || "none"}`)));
  return out;
}

/* Neighbourhood of one node: papers link to their authors and problem areas. */
function graphPage(focus) {
  const topicName = id => db.topics.find(t => t.id === id)?.name || id;
  const edges = db.papers.flatMap(p => [...(p.topic_ids || []).map(t => [p.id, `T:${t}`]), ...p.authors.map(a => [p.id, `A:${a}`])]);
  const label = id => id.startsWith("T:") ? topicName(id.slice(2)) : id.startsWith("A:") ? id.slice(2) : db.papers.find(p => p.id === id)?.title || id;
  const topics = [...new Set(db.papers.flatMap(p => p.topic_ids || []))];
  if (!topics.length) return [h("h1", {}, "Knowledge graph"), empty("No papers yet.")];
  const centre = focus || `T:${topics[0]}`;
  const near = [...new Set(edges.filter(e => e.includes(centre)).map(e => e[0] === centre ? e[1] : e[0]))].slice(0, 24);
  const NS = "http://www.w3.org/2000/svg";
  const svg = (tag, attrs, text) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); if (text) n.textContent = text; return n; };
  const root = svg("svg", { viewBox: "0 0 800 600", class: "graph", role: "img", "aria-label": `Connections of ${label(centre)}` });
  const node = (id, x, y) => {
    const a = svg("a", { href: `#/graph/${encodeURIComponent(id)}` });
    const type = id.startsWith("T:") ? "topic" : id.startsWith("A:") ? "author" : "paper";
    const name = label(id);
    a.append(svg("title", {}, name), svg("circle", { cx: x, cy: y, r: id === centre ? 14 : 9, class: type }),
      svg("text", { x, y: y + 26, "text-anchor": "middle" }, name.length > 24 ? name.slice(0, 23) + "…" : name));
    return a;
  };
  const points = near.map((id, i) => { const angle = 2 * Math.PI * i / near.length, r = i % 2 ? 250 : 180; return [id, 400 + r * Math.cos(angle) * 1.25, 290 + r * Math.sin(angle)]; });
  points.forEach(([, x, y]) => root.append(svg("line", { x1: 400, y1: 290, x2: x, y2: y })));
  points.forEach(([id, x, y]) => root.append(node(id, x, y)));
  root.append(node(centre, 400, 290));
  return [h("h1", {}, "Knowledge graph"), h("p", {}, "Topics: ", topics.map(t => [h("a", { href: `#/graph/${encodeURIComponent("T:" + t)}` }, topicName(t)), " · "])),
    h("p", {}, `Centre: ${label(centre)}. Authors are matched by name only.`), centre.startsWith("PAP-") && h("p", {}, h("a", { href: `#/item/${centre}` }, "Open this paper")),
    root, h("h2", {}, "Connected records"), list(near.map(id => h("a", { href: `#/graph/${encodeURIComponent(id)}` }, label(id))))];
}

function workspacePage() {
  const all = new Map([...db.papers, ...db.projects, ...db.gaps].map(r => [r.id, r]));
  const entries = Object.entries(Store.get().items).sort((a, b) => a[1].collection.localeCompare(b[1].collection));
  const exportLink = h("a", { download: "researchpilot-workspace.json", href: URL.createObjectURL(new Blob([JSON.stringify(Store.get(), null, 1)], { type: "application/json" })) }, "Export workspace");
  const file = h("input", { type: "file", accept: "application/json", "aria-label": "Import workspace" });
  file.onchange = async () => { try { Store.merge(JSON.parse(await file.files[0].text())); render(); } catch (e) { $("#status").textContent = "That file is not a workspace export."; } };
  const field = (id, key, value, placeholder) => {
    const input = h(key === "note" ? "textarea" : "input", { placeholder, "aria-label": placeholder });
    input.value = value;
    input.onchange = () => Store.set(id, { [key]: input.value });
    return input;
  };
  return [h("h1", {}, "Research workspace"), h("p", {}, "Saved only in this browser. Export to back up or move it."), h("p", {}, exportLink, " ", file),
    entries.length ? h("div", { class: "grid" }, entries.map(([id, v]) => {
      const status = h("select", { "aria-label": "Project status" }, ["Idea", "Shortlisted", "In progress", "Done", "Dropped"].map(s => h("option", {}, s)));
      status.value = v.status;
      status.onchange = () => Store.set(id, { status: status.value });
      return h("div", { class: "card stack" }, h("a", { href: `#/item/${id}` }, all.get(id)?.title || id), field(id, "collection", v.collection, "Collection"),
        id.startsWith("PRJ") && status, field(id, "note", v.note, "Personal notes"), button("Remove", () => { Store.remove(id); render(); }));
    })) : empty("Nothing saved yet. Open any record and choose “Save to workspace”.")];
}

function usagePage() {
  const run = [...db.runs].reverse().find(r => r.ai)?.ai;
  const sum = (rows, k) => rows.reduce((n, u) => n + (u[k] || 0), 0);
  const columns = [["requests", "Requests"], ["input_tokens", "Input tokens"], ["output_tokens", "Output tokens"], ["cached", "Cached"], ["failed", "Failed"]];
  const table = (title, rows) => [h("h2", {}, title), h("div", { class: "scroll" }, h("table", {},
    h("tr", {}, h("th", {}, "Period"), columns.map(c => h("th", {}, c[1])), h("th", {}, "Est. list price (USD)")),
    rows.map(([name, us]) => h("tr", {}, h("td", {}, name), columns.map(c => h("td", {}, String(sum(us, c[0])))), h("td", {}, sum(us, "estimated_list_price_usd").toFixed(4))))))];
  const group = f => Object.entries(db.usage.reduce((a, u) => ((a[f(u)] ||= []).push(u), a), {})).sort().reverse();
  return [h("h1", {}, "AI usage"),
    h("p", {}, run ? `Latest run: AI ${run.enabled ? "enabled" : "disabled"}; model ${run.model || "none"}; status: ${run.status}; pending analyses: ${run.pending ?? "unknown"}.` : "No run with AI information yet."),
    h("p", {}, "Estimates show what the tokens would cost at list price on a paid plan. They are not an invoice."),
    db.usage.length ? [table("Monthly", group(u => u.date.slice(0, 7))), table("Daily", group(u => `${u.date} ${u.model} (${u.limit_status})`))] : empty("No AI requests recorded.")];
}

function healthBlock() {
  const run = db.runs[db.runs.length - 1];
  return section("Source health (latest run)", run ? list(Object.entries(run.sources || {}).map(([name, s]) => `${name}: ${s.ok} ok, ${s.failed} failed ${s.last_error}`)) : empty("No runs yet."));
}

function insightsBlock() {
  if (!db.insights.length) return null;
  const quotes = rows => rows.length ? list(rows.map(r => h("span", {}, r.summary, list(r.evidence.map(e => h("span", {}, `“${e.quote}” `, h("a", { href: `#/item/${e.paper_id}` }, "paper"))))))) : h("p", {}, "None found.");
  return h("section", {}, h("h2", {}, "Cross-paper comparison (AI, verify before use)"), db.insights.map(i => h("details", { class: "card" }, h("summary", {}, `${i.name}: ${i.papers_compared.length} papers`),
    h("h3", {}, "Recurring limitations"), quotes(i.recurring_limitations), h("h3", {}, "Possible conflicting findings"), quotes(i.possible_conflicts),
    h("h3", {}, "Datasets mentioned"), list(Object.entries(i.dataset_coverage).map(([d, ids]) => `${d}: ${ids.length} paper(s)`)))));
}
