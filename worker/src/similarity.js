const STOP = new Set("a an and are as at be by for from in into is it its of on or that the this to using use based with we our via towards toward".split(" "));
export const norm = s => String(s || "").toLowerCase().replace(/[\W_]+/g, " ").trim();
export const tokens = s => new Set(norm(s).split(" ").filter(t => t && !STOP.has(t) && t.length > 1));
export function jaccard(a, b) {
  const x = tokens(a), y = tokens(b);
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const t of x) if (y.has(t)) both++;
  return both / (x.size + y.size - both);
}

/** Existing items (curated catalogue or earlier ideas) that this proposal resembles, most similar first. */
export function similar(idea, items, cfg) {
  const mine = `${idea.problem} ${idea.proposed_solution}`;
  return items.map(i => {
    const title = jaccard(idea.title, i.title);
    const content = jaccard(mine, `${i.problem || ""} ${i.solution || ""}`);
    return { id: i.id || "", title: i.title, similarity: Math.round(Math.max(title, content) * 100) / 100,
             duplicate: title >= cfg.title || content >= cfg.content };
  }).filter(x => x.similarity >= cfg.warn).sort((a, b) => b.similarity - a.similarity).slice(0, 5);
}
