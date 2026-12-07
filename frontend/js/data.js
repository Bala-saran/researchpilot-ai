/* Data loading only. Reads the published research files. */
"use strict";
const Data = (() => {
  // "no-cache" still uses the HTTP cache but revalidates, so new commits are never hidden.
  async function request(path) {
    const res = await fetch(path, { cache: "no-cache" });
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return res;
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
    const analyses = new Map();
    for (const shard of await Promise.all((meta.analysis_shards || []).map(path => get(path, [])))) {
      for (const a of shard) analyses.set(a.paper_id, a);
    }
    return { meta, papers, projects, gaps, topics, runs, errors, ideas, freshness, discovery, generator, insights, notes, domains, analyses,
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
