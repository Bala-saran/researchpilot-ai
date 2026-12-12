// Authoritative store for published community projects: one Durable Object instance.
// All writes go through one in-class queue, so the duplicate check and the write are never interleaved with another publish.
import CFG from "./generated/config.js";
import { similar } from "./similarity.js";
import { communityId } from "./publish.js";
import { screenRecord, safeUrl } from "./safety.js";

export const CACHE_KEY = "public:projects";
const PREFIX = "p:";
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const sane = r => r && typeof r === "object" && /^COM-[0-9a-f]{12}$/.test(r.id) && r.source_type === "Community Generated" && r.publication_status === "published"
  && r.idea && typeof r.idea.title === "string" && typeof r.idea.problem === "string" && typeof r.idea.proposed_solution === "string" && Array.isArray(r.references);

/** The store's own gate: nothing with personal data or secrets anywhere in the record, and only public https reference links. */
const clean = r => screenRecord(r).length === 0 && r.references.every(x => safeUrl(x.url).ok);
const BATCH = 100;   // Durable Object storage.put accepts at most 128 keys per call

export class ProjectRegistry {
  constructor(state, env) { this.storage = state.storage; this.env = env; this.queue = Promise.resolve(); }

  serial(task) { const run = this.queue.then(task, task); this.queue = run.then(() => {}, () => {}); return run; }

  async all() {
    const rows = [...(await this.storage.list({ prefix: PREFIX })).values()];
    return rows.sort((a, b) => (b.created || "").localeCompare(a.created || "") || a.id.localeCompare(b.id));
  }
  snapshot(rows, rev) { return { ok: true, rev, count: rows.length, updated: new Date().toISOString(), projects: rows }; }

  /** Best effort: the stored data is the truth, the cache is rebuilt on any miss. */
  async refreshCache(rows, rev) {
    try { await this.env.GEN_KV?.put(CACHE_KEY, JSON.stringify(this.snapshot(rows, rev)), { expirationTtl: Math.max(60, CFG.publishing.cache_ttl_seconds) }); } catch { /* ignore */ }
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    try {
      if (path === "/list") return reply(await this.serial(async () => { const rows = await this.all(); const rev = (await this.storage.get("meta"))?.rev || 0; await this.refreshCache(rows, rev); return this.snapshot(rows, rev); }));
      if (request.method !== "POST") return reply({ ok: false, error: "method" }, 405);
      const body = await request.json();
      if (path === "/publish") return reply(await this.serial(() => this.publish(body.record)));
      if (path === "/import") return reply(await this.serial(() => this.restore(body.records)));
      return reply({ ok: false, error: "not_found" }, 404);
    } catch { return reply({ ok: false, status: "failed_to_publish", reason: "storage_error" }, 500); }
  }

  async publish(record) {
    if (!sane(record) || record.id !== await communityId(record.idea.title)) return { ok: false, status: "failed_to_publish", reason: "invalid_record" };
    if (!clean(record)) return { ok: false, status: "failed_to_publish", reason: "personal_data_blocked" };
    const existing = await this.storage.get(PREFIX + record.id);
    if (existing) { const rows = await this.all(); return { ok: true, status: "published", existing: true, record: existing, count: rows.length }; }
    const rows = await this.all(), pub = CFG.publishing, today = record.created_date;
    if (rows.length >= pub.max_total) return { ok: false, status: "failed_to_publish", reason: "repository_full" };
    if (rows.filter(r => r.created_date === today).length >= pub.max_per_day) return { ok: false, status: "failed_to_publish", reason: "daily_publish_limit" };
    const matches = similar({ title: record.idea.title, problem: record.idea.problem, proposed_solution: record.idea.proposed_solution },
      rows.map(r => ({ id: r.id, title: r.idea.title, problem: r.idea.problem, solution: r.idea.proposed_solution })), CFG.duplicate).filter(m => m.duplicate);
    if (matches.length) return { ok: true, status: "duplicate", matches, count: rows.length };
    const rev = ((await this.storage.get("meta"))?.rev || 0) + 1;
    await this.storage.put({ [PREFIX + record.id]: record, meta: { rev } });   // one atomic write: the whole record or nothing
    const next = await this.all();
    await this.refreshCache(next, rev);
    return { ok: true, status: "published", existing: false, record, count: next.length, rev };
  }

  /**
   * Restore from a backup: only well-formed, clean records, never overwriting an existing id, and never beyond max_total
   * counted over the EXISTING plus the imported records. Records are written in batches of 100 (each batch atomic); the
   * import is idempotent, so a partial failure is repaired by running it again.
   */
  async restore(records) {
    const max = CFG.publishing.max_total;
    if (!Array.isArray(records) || records.length > max) return { ok: false, error: "bad_records" };
    const existing = await this.all();
    const known = new Set(existing.map(r => r.id));
    let room = Math.max(0, max - existing.length), imported = 0, skipped = 0, over_capacity = 0;
    const accept = [];
    for (const r of records) {
      if (!sane(r) || !clean(r) || r.id !== await communityId(r.idea.title) || known.has(r.id)) { skipped++; continue; }
      if (room <= 0) { over_capacity++; continue; }
      known.add(r.id); room--; imported++; accept.push(r);
    }
    let rev = (await this.storage.get("meta"))?.rev || 0, written = 0;
    try {
      for (let i = 0; i < accept.length; i += BATCH) {
        const batch = accept.slice(i, i + BATCH);
        await this.storage.put({ ...Object.fromEntries(batch.map(r => [PREFIX + r.id, r])), meta: { rev: rev + 1 } });
        rev++; written += batch.length;
      }
    } finally {
      // a batch that failed leaves earlier batches stored: publish what IS stored so the public list is not stale. Re-running the same
      // backup is safe: stored ids are skipped, so nothing is duplicated and the remainder is imported.
      if (written) { try { await this.refreshCache(await this.all(), rev); } catch { /* cache is best-effort; stored records are authoritative */ } }
    }
    const rows = await this.all();
    return { ok: true, imported, skipped, over_capacity, count: rows.length, max_total: max };
  }
}
