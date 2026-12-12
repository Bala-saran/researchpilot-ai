// Publication decision for generated ideas: personal-data screen, reference checks, explainable score, public record shape.
import { norm } from "./similarity.js";
import { personalData, screenRecord, safeUrl, reachableSafely } from "./safety.js";

export { personalData };

const sha = async text => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map(b => b.toString(16).padStart(2, "0")).join("");
/** Deterministic id: the same title always maps to the same project. */
export const communityId = async title => `COM-${(await sha(norm(title))).slice(0, 12)}`;

/**
 * Decides whether an idea may be published. Pure apart from the reachability requests.
 * Returns { eligible, status, reasons, score, components, references, matches }.
 */
export async function assess({ idea, evidence, query, catalogue, duplicates, cfg }) {
  const pub = cfg.publishing, reasons = [], components = {};
  // screened before any outbound request: every idea string, every reference field (id, kind, title, url, source, year) and the visitor's topic (which is never published)
  const refMeta = evidence.map(({ text: _body, ...meta }) => meta);
  const pii = [...new Set([...screenRecord(idea), ...screenRecord(refMeta), ...personalData(query)])];
  if (pii.length) reasons.push(`contains possible personal data or secrets (${pii.join(", ")})`);
  if (pii.length) return { eligible: false, status: "generated", reasons, score: 0, components: {}, references: [], matches: [] };   // stop here: no outbound request is made for a record that cannot be published

  const refs = evidence.filter(e => safeUrl(e.url).ok);   // links that are not public https addresses are never requested and never published
  const papers = refs.filter(e => e.kind === "paper");
  if (refs.length < pub.min_references) reasons.push(`needs at least ${pub.min_references} verifiable references (found ${refs.length})`);
  if (papers.length < pub.min_papers) reasons.push(`needs at least ${pub.min_papers} research paper reference`);
  let ok = 0;
  if (refs.length) {
    const checked = await Promise.all(refs.slice(0, pub.max_reachability_checks).map(async e => ({ id: e.id, up: await reachableSafely(e.url, pub.reachability_timeout_ms) })));
    ok = checked.filter(c => c.up).length;
    refs.forEach(e => { e.reachable = checked.find(c => c.id === e.id)?.up ?? null; });
  }
  if (ok < pub.min_reachable) reasons.push(`needs at least ${pub.min_reachable} reference that could be opened (${ok} could)`);

  const dup = duplicates.filter(d => d.duplicate && d.id);
  const selfRepeat = duplicates.some(d => d.duplicate && !d.id);
  if (selfRepeat) reasons.push("repeats an idea you already generated");
  const top = duplicates.reduce((m, d) => Math.max(m, d.similarity), 0);

  const complete = [idea.modules.length >= 3, idea.roadmap.length >= 3, idea.objectives.length >= 3, idea.expected_outcomes.length >= 1, idea.key_features.length >= 3].filter(Boolean).length;
  components.quality_rules = 30;
  components.references = Math.round(25 * Math.min(refs.length, 4) / 4);
  components.reachable_references = ok ? 15 : 0;
  components.distinctness = Math.round(15 * Math.max(0, 1 - top / Math.max(cfg.duplicate.title, 0.01)));
  components.completeness = Math.round(15 * complete / 5);
  const score = Object.values(components).reduce((a, b) => a + b, 0);
  if (score < pub.min_score) reasons.push(`quality score ${score} is below the publishing threshold ${pub.min_score}`);

  const matches = duplicates.filter(d => d.duplicate).slice(0, 3);
  if (dup.length) return { eligible: false, status: "duplicate", reasons: ["too similar to an existing project"], score, components, references: refs, matches };
  return { eligible: reasons.length === 0, status: reasons.length ? "generated" : "validated", reasons, score, components, references: refs, matches };
}

/** The public record. Contains no query, session, IP or key. */
export async function toRecord({ idea, references, score, components, now }) {
  const { evidence_ids, ...fields } = idea;
  const date = now.slice(0, 10);
  return {
    id: await communityId(idea.title), source_type: "Community Generated", publication_status: "published", verification: "Automated checks passed; not human reviewed",
    created: now, created_date: date, last_verified: date, idea: fields,
    references: references.map(e => ({ id: e.id, kind: e.kind, title: e.title, url: e.url, source: e.source, year: e.year ?? null, accessed: date, reachable: e.reachable === true })),
    quality: { score, components },
  };
}
