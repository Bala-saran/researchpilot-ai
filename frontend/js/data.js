/* Data loading only. Reads the published research files. */
"use strict";
const Data = (() => {
  // "no-cache" still uses the HTTP cache but revalidates, so new commits are never hidden.
  async function request(path) {
    const res = await fetch(path, { cache: "no-cache" });
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return res;
  }
  /* Published community projects live in the Worker's store. A failure never hides the catalogue: it is reported as "unavailable", not as zero. */
  async function loadCommunity(generator, known) {
    if (!generator || !generator.enabled || !/^https:\/\//.test(generator.endpoint || "")) return { status: "off", rows: [] };
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 6000);
    try {
      const res = await fetch(generator.endpoint.replace(/\/generate$/, "/projects"), { credentials: "omit", signal: ctl.signal });
      const body = res.ok ? await res.json() : null;
      if (!body || body.ok !== true || !Array.isArray(body.projects)) return { status: "unavailable", rows: [] };
      const seen = new Set(known), rows = [];
      for (const rec of body.projects.slice(0, 600)) { const row = Finder.communityToIdea(rec); if (row && !seen.has(row.id)) { seen.add(row.id); rows.push(row); } }
      return { status: body.available === false ? "off" : "ok", publishing: body.publishing === "on" ? "on" : "off", rows };
    } catch (e) { return { status: "unavailable", rows: [] }; } finally { clearTimeout(timer); }
  }
  async function load() {
    const errors = [];
    const get = async (path, fallback) => {
      try { return await (await request(path)).json(); }
      catch (e) { errors.push(e.message); return fallback; }
    };
    const optional = async (path, fallback) => {
      try { return await (await request(path)).json(); } catch (e) { return fallback; }
    };
    const [meta, papers, projects, gaps, topics, runs] = await Promise.all([
      get("data/metadata/last_updated.json", {}), get("data/papers/papers.json", []),
      get("data/projects/projects.json", []), get("data/research_gaps/gaps.json", []),
      get("data/topics/topics.json", []), get("data/metadata/runs.json", [])]);
    const [freshness, discovery, generator, ideas, insights, notes, domains] = await Promise.all([optional("data/metadata/freshness.json", null), optional("data/discovery/public.json", null), optional("data/generator/config.json", null), get("data/ideas/ideas.json", []),
      optional("data/analyses/insights.json", []),
      optional("data/validation_notes.json", {}), optional("data/domains.json", null)]);
    for (const i of ideas) { i.updates ||= []; i.origin ||= "curated"; i.last_update ||= ""; }  // older published files lack these
    const community = await loadCommunity(generator, ideas.map(i => i.id));
    ideas.push(...community.rows);
    const analyses = new Map();
    for (const shard of await Promise.all((meta.analysis_shards || []).map(path => get(path, [])))) {
      for (const a of shard) analyses.set(a.paper_id, a);
    }
    return { meta, papers, projects, gaps, topics, runs, errors, ideas, community: { status: community.status, publishing: community.publishing || "off", count: community.rows.length }, freshness, discovery, generator, insights, notes, domains, analyses,
      complete: papers.length >= (meta.totals?.papers || 0) };
  }
  /* Older monthly shards are fetched only when search, filters or a detail view need them. */
  async function loadHistory(db) {
    if (db.complete) return;
    const byId = new Map(db.papers.map(p => [p.id, p]));
    let failed = false;
    await Promise.all((db.meta.paper_shards || []).map(async path => {
      try { for (const p of await (await request(path)).json()) byId.set(p.id, p); }
      catch (e) { failed = true; db.errors.push(e.message); }
    }));
    db.papers = [...byId.values()];
    db.complete = !failed;
  }
  const text = async path => (await request(path)).text();
  return { load, loadHistory, text };
})();
