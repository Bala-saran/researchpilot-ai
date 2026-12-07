/* AI Project Idea Generator. The catalogue is searched on this device first; the secure backend is called only when the user presses Generate.
   Generated ideas are private to this browser and are never mixed into the public catalogue or its statistics. */
const IDEAS_KEY = "rp-generated-ideas", SESSION_KEY = "rp-session";
const genState = { query: "", forQuery: "", status: "idle", result: null, error: null, variant: 0, avoid: [], started: 0, timer: null, paint: null };

const Ideas = (() => {
  let rows = [];
  try { const v = JSON.parse(localStorage.getItem(IDEAS_KEY) || "[]"); if (Array.isArray(v)) rows = v.filter(x => x && typeof x.localId === "string" && /^[\w-]{1,40}$/.test(x.localId) && x.idea && typeof x.idea === "object")
      .map(x => { const g = Finder.normalizeGenerated({ ...x, ok: true }); return g && { ...g, localId: x.localId, query: String(x.query || "").slice(0, 200), savedAt: String(x.savedAt || "").slice(0, 40) }; })  // tampered or outdated rows are re-validated, bad ones dropped
      .filter(Boolean); } catch (e) { /* storage blocked */ }
  const keep = () => {
    while (rows.length > 30 || JSON.stringify(rows).length > 400000) rows.pop();
    try { localStorage.setItem(IDEAS_KEY, JSON.stringify(rows)); } catch (e) { /* kept for this visit only */ }
  };
  return {
    all: () => rows, get: id => rows.find(r => r.localId === id),
    find: g => rows.find(r => r.idea.title === g.idea.title && r.query === g.query),
    save(g) {
      const old = this.find(g);
      if (old) return old;
      const row = { ...g, localId: `GI-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, savedAt: new Date().toISOString() };
      rows = [row, ...rows];
      keep();
      return row;
    },
    remove(id) { rows = rows.filter(r => r.localId !== id); keep(); },
  };
})();

function sessionId() {
  let id = "";
  try { id = localStorage.getItem(SESSION_KEY) || ""; } catch (e) { /* ignore */ }
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) {
    const bytes = crypto.getRandomValues(new Uint8Array(18));
    id = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
    try { localStorage.setItem(SESSION_KEY, id); } catch (e) { /* session id lives in memory only */ }
  }
  return id;
}

const generatorConfig = () => (db.generator && db.generator.enabled && /^https:\/\//.test(db.generator.endpoint || "") ? db.generator : null);

/** One backend call. Never throws: returns { ok: true, data } or { ok: false, code, message, retry_after }. */
async function requestIdea(query, variant, avoid) {
  const cfg = generatorConfig();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 60000);
  try {
    const response = await fetch(cfg.endpoint, { method: "POST", headers: { "content-type": "application/json" }, credentials: "omit", signal: ctl.signal,
      body: JSON.stringify({ query, variant, avoid, session: sessionId() }) });
    let body = null;
    try { body = await response.json(); } catch (e) { /* not JSON */ }
    if (!response.ok || !body || body.ok !== true) {
      return { ok: false, code: (body && typeof body.code === "string" && body.code.slice(0, 30)) || "error", retry_after: Number(body && body.retry_after) || 0,
        message: (body && typeof body.message === "string" && body.message.slice(0, 200)) || "Something went wrong. Please try again." };
    }
    const data = Finder.normalizeGenerated(body);
    return data ? { ok: true, data } : { ok: false, code: "unexpected", message: "The answer was not in the expected format. Please try again." };
  } catch (e) {
    return e && e.name === "AbortError" ? { ok: false, code: "timeout", message: "The AI service took too long. Please try again." }
      : { ok: false, code: "network", message: "Could not reach the AI service. Check your connection and try again." };
  } finally { clearTimeout(timer); }
}

async function copyText(text, button) {
  const original = button.textContent;
  let done = false;
  try { await navigator.clipboard.writeText(text); done = true; } catch (e) {
    const area = h("textarea", { style: "position:fixed;opacity:0", "aria-hidden": "true" });
    area.value = text;
    document.body.append(area);
    area.select();
    try { done = document.execCommand("copy"); } catch (e2) { /* ignore */ }
    area.remove();
  }
  button.textContent = done ? "Copied ✓" : "Copy failed";
  setTimeout(() => { button.textContent = original; }, 1800);
}

const TAGS = { ai: ["AI-generated suggestion", "accent"], est: ["Estimated", "warn"], ver: ["Verified external evidence", "good"], unver: ["Not yet verified", ""] };
const gtag = k => badge(TAGS[k][0], TAGS[k][1]);

/** Full detail view of a generated idea. `controls` are the action buttons for the current context. */
function generatedView(g, controls) {
  const i = g.idea;
  const block = (title, tags, ...body) => h("section", { class: "block card" }, h("div", { class: "row-head" }, h("h2", {}, title), h("span", { class: "tags" }, tags.map(gtag))), body);
  const evidence = kind => g.evidence.filter(e => e.kind === kind);
  const sources = (kind, none) => evidence(kind).length
    ? [table(["Title", "Source", "Year"], evidence(kind).map(e => [ext(e.url, e.title), e.source, e.year || "–"])),
       h("p", { class: "muted" }, "Found through a public API search. Existence is confirmed; relevance has not been reviewed.")]
    : h("p", { class: "muted" }, none);
  const catalogue = db.ideas, near = Finder.similarTo(i, catalogue);
  const askedAvoid = g.duplicates.filter(d => d.duplicate && !d.id);
  const dupes = near.filter(x => x.duplicate);
  return [
    h("div", { class: "page-head" }, h("span", { class: "eyebrow" }, `AI-generated idea · ${i.domain} · ${i.subdomain}`), h("h1", {}, i.title), h("p", {}, i.short_description),
      h("p", {}, badge(`${i.difficulty} (estimated)`, LEVEL_TONE[i.difficulty]), badge(`${i.months_min}–${i.months_max} months (estimated)`), badge(`Budget: ${i.budget}`))),
    h("div", { class: "notice" }, h("strong", {}, "AI-generated suggestion. Not reviewed."), h("p", {}, "Labels show where each part comes from. Verify every claim and source before you rely on this idea."),
      h("p", { class: "tags" }, Object.keys(TAGS).map(gtag))),
    dupes.length || askedAvoid.length ? h("div", { class: "notice warn", role: "alert" }, h("strong", {}, "Possible duplicate"),
      h("p", {}, dupes.length ? "This idea closely resembles existing catalogue projects:" : "This idea repeats one you already generated."),
      dupes.length ? list(dupes.map(x => h("a", { href: `#/idea/${x.idea.id}` }, x.idea.title))) : null) : null,
    h("div", { class: "actions-row" }, controls),
    block("Overview", ["ai", "est"], table(["Domain", "Subdomain", "Difficulty", "Duration", "Budget", "Skills"],
      [[i.domain, i.subdomain, i.difficulty, `${i.months_min}–${i.months_max} months`, i.budget + (i.budget_note ? ` (${i.budget_note})` : ""), i.skills.join(", ")]])),
    block("Problem statement", ["ai", "unver"], h("p", { class: "lead" }, i.problem)),
    block("Why this problem matters", ["ai", "unver"], h("p", {}, i.why_it_matters)),
    block("Objectives", ["ai"], list(i.objectives)),
    block("Proposed solution", ["ai"], h("p", {}, i.proposed_solution), h("h3", {}, "Key features"), list(i.key_features), h("h3", {}, "Target users"), chips(i.target_users)),
    block("Recommended technologies", ["ai"], chips(i.technologies, "tech")),
    block("System architecture", ["ai"], h("ol", { class: "flow" }, i.architecture.map(s => h("li", {}, s)))),
    block("Module breakdown", ["ai"], table(["Module", "Responsibility"], i.modules.map(m => [m.name, m.description]))),
    block("Implementation roadmap", ["ai", "est"], h("ol", { class: "timeline" }, i.roadmap.map(r => h("li", {}, h("strong", {}, `${r.phase} · about ${r.weeks} week${r.weeks === 1 ? "" : "s"}`), h("span", {}, r.tasks.join("; ")))))),
    block("Expected outcomes", ["ai"], list(i.expected_outcomes)),
    block("Real-world applications", ["ai"], list(i.applications)),
    block("Future scope", ["ai"], list(i.future_scope)),
    block("Research references", ["ver"], sources("paper", "No verified references were found for this topic. Search for sources yourself before relying on this idea.")),
    block("Dataset recommendations", ["ver"], sources("dataset", "No verified datasets were found. Plan your own collection and check licences.")),
    block("Relevant GitHub repositories", ["ver"], sources("repository", "No repositories were found for this topic.")),
    near.length ? [h("h2", {}, "Similar existing projects"), h("div", { class: "grid" }, near.map(x => ideaCard(x.idea)))] : null,
  ];
}

function generatorPage() {
  const cfg = generatorConfig();
  const input = h("input", { type: "search", name: "q", maxlength: "200", placeholder: "Describe a topic, problem or technology", "aria-label": "Project topic" });
  input.value = genState.query;
  const matches = h("div", { "aria-live": "polite" }), action = h("div", { "aria-live": "polite" });
  const valid = () => genState.query.trim().length >= 3;
  const back = () => { genState.status = "idle"; paint(); input.focus(); };

  function paintMatches() {
    const q = genState.query.trim();
    if (q.length < 2) {
      const tries = ["crop disease detection", "web accessibility", "phishing", "energy monitoring", "lecture captions"];
      matches.replaceChildren(h("p", { class: "muted" }, "Start with a topic. Your search looks through the existing projects on this device first. Examples:"),
        h("p", { class: "chips" }, tries.map(t => { const b = h("button", { type: "button", class: "chip" }, t); b.onclick = () => { input.value = genState.query = t; paint(); }; return b; })));
      return;
    }
    const { results, strong } = Finder.relevantIdeas(db.ideas, q);
    const shown = results.slice(0, 6).map(r => r.idea);
    const seeAll = h("a", { href: "#/finder/browse" }, `See all ${results.length} in Browse`);
    seeAll.onclick = () => { finderState.filters = { q }; };  // property, not an inline attribute: the site's content-security-policy blocks those
    matches.replaceChildren(...[
      h("h2", {}, strong.length ? `${strong.length} matching project${strong.length === 1 ? "" : "s"} in the catalogue` : results.length ? "Closest existing projects" : "No existing project matches"),
      shown.length ? [h("p", { class: "muted" }, strong.length ? "These existing projects already cover your topic." : "These only partly match your topic."), ideaGrid(shown)]
        : empty(`Nothing in the catalogue matches “${q.slice(0, 60)}”.`),
      results.length > 6 ? h("p", {}, seeAll) : null].flat(Infinity).filter(Boolean));
  }

  function ctaBlock() {
    const q = genState.query.trim(), { results, strong } = Finder.relevantIdeas(db.ideas, q);
    const button = h("button", { type: "button", class: "primary", disabled: (!cfg || !valid() || genState.status === "loading") && "disabled" },
      strong.length ? "Generate a different idea with AI" : "Generate a New Project Idea with AI");
    button.onclick = () => generate(0);
    return h("div", { class: "card cta-card" }, h("div", {}, h("h2", {}, "AI Project Idea Generator"),
      h("p", { class: "muted" }, !cfg ? "AI generation is not available right now. You can still search and browse the existing projects."
        : !valid() ? "Enter a topic above to enable generation."
        : strong.length ? "Prefer something new? Ask for a different idea. It is created only when you press the button."
        : results.length ? "The matches above are partial. Generate a new idea for your topic when you are ready."
        : "Nothing close exists yet. Generate a new idea for your topic when you are ready.")), button);
  }

  function statusBlock() {
    if (genState.status === "loading") {
      const seconds = h("span", {}, "0");
      const cancel = h("button", { type: "button" }, "Cancel");
      cancel.onclick = () => { genState.cancelled = true; genState.status = "idle"; paint(); };
      genState.tick = () => { seconds.textContent = String(Math.round((Date.now() - genState.started) / 1000)); };
      return h("div", { class: "card gen-progress", role: "status" }, h("div", { class: "spinner", "aria-hidden": "true" }),
        h("div", {}, h("strong", {}, "Generating your project idea…"), h("p", { class: "muted" }, "Searching public sources, drafting the proposal and checking it. This usually takes 10 to 40 seconds. Elapsed: ", seconds, " s")), cancel);
    }
    if (genState.status === "error") {
      const e = genState.error, retry = h("button", { type: "button", class: "primary" }, "Try again");
      retry.onclick = () => generate(genState.variant);
      const wait = e.retry_after ? ` Try again in about ${Math.max(1, Math.round(e.retry_after / 60))} minute${e.retry_after > 90 ? "s" : ""}.` : "";
      return h("div", { class: "card notice warn", role: "alert" }, h("strong", {}, "Could not generate an idea"), h("p", {}, e.message + (e.code === "too_many_requests" ? wait : "")),
        h("p", { class: "actions-row" }, e.code === "daily_limit" ? null : retry, " ", (() => { const b = h("button", { type: "button" }, "Edit topic"); b.onclick = back; return b; })()));
    }
    if (genState.status === "done" && genState.result) {
      const g = genState.result, saved = Ideas.find(g);
      const btn = (label, fn, cls) => { const b = h("button", { type: "button", class: cls || "" }, label); b.onclick = () => fn(b); return b; };
      const controls = [
        btn("Regenerate", () => generate(Math.min(genState.variant + 1, 9), true), "primary"),
        btn("Refine query", () => { input.focus(); input.select(); window.scrollTo(0, 0); }),
        btn("Copy project details", b => copyText(Finder.generatedToMarkdown(g), b)),
        saved ? btn("★ Saved · Remove", () => { Ideas.remove(saved.localId); paint(); }) : btn("☆ Save idea", () => { Ideas.save(g); paint(); }),
        btn("Clear search", () => { input.value = genState.query = ""; genState.status = "idle"; genState.result = null; genState.variant = 0; genState.avoid = []; paint(); }),
        btn("Back to search results", back),
      ];
      return h("div", {}, h("div", { class: "notice good", role: "status" }, h("strong", {}, "Idea ready"), ` for “${g.query.slice(0, 80)}”.${g.cached ? " (Shown from an earlier identical request.)" : ""}`),
        ...generatedView(g, controls));
    }
    return ctaBlock();
  }

  async function generate(variant, again) {
    const q = genState.query.trim();
    if (!cfg || q.length < 3 || genState.status === "loading") return;
    if (genState.forQuery !== q) { genState.forQuery = q; genState.avoid = []; if (!again) variant = 0; }
    genState.variant = variant; genState.status = "loading"; genState.error = null; genState.cancelled = false; genState.started = Date.now();
    clearInterval(genState.timer);
    genState.timer = setInterval(() => genState.tick && genState.tick(), 1000);
    paint();
    const res = await requestIdea(q, variant, genState.avoid);
    clearInterval(genState.timer);
    if (genState.cancelled || genState.status !== "loading") return;
    if (res.ok) {
      genState.result = { ...res.data, query: q, cached: false };
      genState.status = "done";
      genState.avoid = [...genState.avoid, res.data.idea.title].slice(-5);
    } else { genState.status = "error"; genState.error = res; }
    if (location.hash === "#/finder/generator") paint();
  }

  function paint() {
    paintMatches();
    action.replaceChildren(statusBlock());
    if (genState.status === "done" || genState.status === "error") { /* keep the topic and results visible */ }
  }
  paint();

  const clear = h("button", { type: "button" }, "Clear search");
  clear.onclick = () => { input.value = genState.query = ""; genState.status = "idle"; genState.result = null; paint(); input.focus(); };
  const form = h("form", { class: "finder-bar card gen-form" }, h("label", {}, "Topic, problem or technology", input), h("button", { type: "submit", class: "primary" }, "Search"), clear);
  form.onsubmit = e => { e.preventDefault(); genState.query = input.value; paint(); };
  input.oninput = () => { genState.query = input.value; if (genState.status !== "loading" && genState.status !== "done") { genState.status = "idle"; genState.error = null; } paintMatches(); if (genState.status === "idle") action.replaceChildren(statusBlock()); };
  return [head("AI Project Idea Generator", "Search the existing projects first. If nothing fits, ask AI for a new idea. Generated ideas stay in your browser and are not part of the public catalogue."),
    tabs("generator"), form, matches, action];
}

function savedIdeasPage() {
  const rows = Ideas.all();
  return [head("Saved ideas", "AI-generated ideas you saved. They are stored in this browser only and are not part of the public catalogue or its statistics."), tabs("ideas"),
    rows.length ? h("div", { class: "grid" }, rows.map(r => {
      const remove = h("button", { type: "button" }, "Remove");
      remove.onclick = () => { Ideas.remove(r.localId); render(); };
      return h("article", { class: "card pcard gen-card" }, h("span", { class: "eyebrow" }, `AI-generated · saved ${r.savedAt.slice(0, 10)}`),
        h("h3", {}, h("a", { href: `#/finder/generated/${r.localId}` }, r.idea.title)), h("p", { class: "clamp" }, r.idea.short_description),
        h("p", {}, badge(`${r.idea.difficulty} (estimated)`, LEVEL_TONE[r.idea.difficulty]), badge(r.idea.domain)), h("p", { class: "muted" }, `Topic: ${r.query}`),
        h("p", { class: "actions-row" }, h("a", { class: "cta", href: `#/finder/generated/${r.localId}` }, "Open"), remove));
    })) : empty("No saved ideas yet. Generate an idea and press Save."),
    h("p", {}, h("a", { href: "#/finder/generator" }, "Open the AI Project Idea Generator"))];
}

function savedIdeaPage(localId) {
  const row = Ideas.get(localId);
  if (!row) return [empty("This saved idea was not found. It may have been removed."), h("p", {}, h("a", { href: "#/finder/ideas" }, "Back to saved ideas"))];
  const copy = h("button", { type: "button", class: "primary" }, "Copy project details");
  copy.onclick = () => copyText(Finder.generatedToMarkdown(row), copy);
  const remove = h("button", { type: "button" }, "Remove saved idea");
  remove.onclick = () => { Ideas.remove(localId); location.hash = "#/finder/ideas"; };
  const another = h("a", { class: "cta", href: "#/finder/generator" }, "Generate another for this topic");
  another.onclick = () => { genState.query = row.query; genState.status = "idle"; genState.result = null; };
  return [h("p", {}, h("a", { href: "#/finder/ideas" }, "← Saved ideas")), ...generatedView(row, [copy, remove, another])];
}
