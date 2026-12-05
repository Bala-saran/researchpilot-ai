/* Deterministic comparison of 2-5 papers. Works in the browser and in Node tests. */
"use strict";
function comparePapers(papers, analyses) {
  if (papers.length < 2 || papers.length > 5) throw new Error("Choose 2 to 5 papers");
  const rows = [["Analysis basis"], ["Objective", "objective"], ["Methodology", "methodology"], ["Datasets", "datasets"],
    ["Reported results", "results"], ["Limitations", "limitations"], ["Future work", "future_work"], ["Technologies", "technologies"]];
  const values = (p, key) => {
    const a = analyses.get(p.id);
    if (a) return [].concat(a.fields[key] || []).map(c => c.text);
    if (key === "objective") return p.objective ? [p.objective] : [];
    if (key === "methodology") return p.methodology || [];
    if (key === "limitations") return p.limitations || [];
    return [];
  };
  const table = rows.map(([label, key]) => ({ label, cells: papers.map(p => key ? values(p, key)
    : [analyses.get(p.id) ? `AI-assisted, ${analyses.get(p.id).analysis_basis}` : "Automated extract, abstract only"]) }));
  const terms = ["methodology", "datasets", "technologies"].map(key => {
    const sets = papers.map(p => new Set(values(p, key).map(v => v.toLowerCase().trim())));
    const all = [...new Set(sets.flatMap(s => [...s]))];
    return { key, shared: all.filter(t => sets.every(s => s.has(t))), distinct: all.filter(t => sets.filter(s => s.has(t)).length === 1) };
  });
  return { table, terms };
}
if (typeof module !== "undefined") module.exports = { comparePapers };
