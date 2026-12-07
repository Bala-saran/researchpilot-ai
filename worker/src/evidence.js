// Evidence from official public APIs. Each source fails independently; nothing here is invented.
const clip = (s, n) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);
const safeUrl = u => { try { const x = new URL(u); return x.protocol === "https:" ? x.href : ""; } catch { return ""; } };

async function getJson(url, headers, ms) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { headers, signal: ctl.signal });
    return r.ok ? await r.json() : null;
  } catch { return null; } finally { clearTimeout(timer); }
}

function abstractOf(index) {
  if (!index || typeof index !== "object") return "";
  const words = [];
  for (const [w, positions] of Object.entries(index)) for (const p of positions) words[p] = w;
  return words.filter(Boolean).join(" ");
}

export async function gather(query, env, cfg) {
  const ms = cfg.limits.source_timeout_ms, q = encodeURIComponent(query);
  const ua = { "User-Agent": "ResearchPilot-Generator", Accept: "application/json" };
  const mail = env.CONTACT_EMAIL ? `&mailto=${encodeURIComponent(env.CONTACT_EMAIL)}` : "";
  const [papers, repos, sets] = await Promise.all([
    getJson(`https://api.openalex.org/works?search=${q}&per-page=${cfg.evidence.papers}&select=id,title,doi,publication_year,abstract_inverted_index${mail}`, ua, ms),
    getJson(`https://api.github.com/search/repositories?q=${encodeURIComponent(query.replace(/[:"]/g, " "))}&sort=stars&per_page=${cfg.evidence.repositories}`, { ...ua, Accept: "application/vnd.github+json" }, ms),
    getJson(`https://zenodo.org/api/records?q=${q}&type=dataset&size=${cfg.evidence.datasets}`, ua, ms),
  ]);
  const items = [];
  (papers?.results || []).forEach((w, i) => { const url = safeUrl(w.doi || w.id); if (w.title && url) items.push({ id: `P${i + 1}`, kind: "paper", title: clip(w.title, 200), url, source: "OpenAlex", year: w.publication_year || null, text: clip(abstractOf(w.abstract_inverted_index), 400) }); });
  (repos?.items || []).forEach((r, i) => { const url = safeUrl(r.html_url); if (r.full_name && url) items.push({ id: `R${i + 1}`, kind: "repository", title: clip(r.full_name, 120), url, source: "GitHub", year: null, text: clip(r.description, 250) }); });
  (sets?.hits?.hits || []).forEach((d, i) => { const url = safeUrl(d.links?.self_html); const t = d.metadata?.title; if (t && url) items.push({ id: `D${i + 1}`, kind: "dataset", title: clip(t, 200), url, source: "Zenodo", year: null, text: clip(d.metadata?.description?.replace(/<[^>]+>/g, " "), 300) }); });
  return { items, searched: { papers: papers ? (papers.results || []).length : null, repositories: repos ? (repos.items || []).length : null, datasets: sets ? (sets.hits?.hits || []).length : null } };
}
