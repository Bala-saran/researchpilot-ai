// On-demand project idea generator. Runs on Cloudflare Workers; the Gemini key exists only here, as a Worker secret.
import CFG from "./generated/config.js";
import { validate, forGemini, qualityProblems } from "./validate.js";
import { similar } from "./similarity.js";
import { gather } from "./evidence.js";
import { callGemini, GenError } from "./gemini.js";
import { SYSTEM, userPrompt } from "./prompts.js";
import { assess, toRecord } from "./publish.js";
import { screenRecord } from "./safety.js";
import { CACHE_KEY } from "./registry.js";
export { ProjectRegistry } from "./registry.js";

const SESSION = /^[A-Za-z0-9_-]{16,64}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
let catalogue = { at: 0, items: null };

const json = (body, status, origin, extra = {}) => new Response(JSON.stringify(body), { status, headers: {
  "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff",
  ...(origin ? { "access-control-allow-origin": origin, vary: "Origin" } : {}), ...extra } });
const fail = (code, status, message, origin, extra = {}) => json({ ok: false, code, message, ...extra }, status, origin);

const number = (v, d) => (v !== undefined && /^\d+$/.test(String(v)) ? Number(v) : d);
export const limitsOf = env => ({
  per_ip_10min: number(env.PER_IP_10MIN, CFG.limits.per_ip_10min), per_ip_daily: number(env.PER_IP_DAILY, CFG.limits.per_ip_daily),
  per_session_daily: number(env.PER_SESSION_DAILY, CFG.limits.per_session_daily), global_daily: number(env.GLOBAL_DAILY_LIMIT, CFG.limits.global_daily),
  max_tokens: number(env.MAX_OUTPUT_TOKENS, CFG.limits.max_output_tokens), timeout: number(env.GEMINI_TIMEOUT_MS, CFG.limits.gemini_timeout_ms),
});

const sha = async text => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map(b => b.toString(16).padStart(2, "0")).join("");
const readKV = async (kv, key) => { const v = await kv.get(key); if (!v) return null; try { return JSON.parse(v); } catch { return null; } };
const writeKV = (kv, key, value, ttl) => kv.put(key, JSON.stringify(value), { expirationTtl: Math.max(60, ttl) });

function allowedOrigin(request, env) {
  const origin = request.headers.get("origin") || "";
  const list = (env.ALLOWED_ORIGINS ? env.ALLOWED_ORIGINS.split(",") : CFG.allowedOrigins).map(s => s.trim());
  if (env.ALLOW_LOCALHOST === "true" && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return origin;
  return list.includes(origin) ? origin : "";
}

function parseBody(text) {
  let body;
  try { body = JSON.parse(text); } catch { return { error: "The request is not valid JSON." }; }
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "The request must be a JSON object." };
  const query = typeof body.query === "string" ? body.query.replace(/\s+/g, " ").trim() : "";
  if (query.length < 3 || query.length > CFG.limits.max_query_chars) return { error: `Describe your topic in 3 to ${CFG.limits.max_query_chars} characters.` };
  if (CONTROL.test(query) || !/[\p{L}\p{N}]{2}/u.test(query)) return { error: "Use plain words to describe your topic." };
  const variant = body.variant === undefined ? 0 : body.variant;
  if (!Number.isInteger(variant) || variant < 0 || variant > 9) return { error: "Invalid request." };
  const avoid = body.avoid === undefined ? [] : body.avoid;
  if (!Array.isArray(avoid) || avoid.length > CFG.limits.max_avoid_titles || avoid.some(a => typeof a !== "string" || a.length > 160 || CONTROL.test(a))) return { error: "Invalid request." };
  if (typeof body.session !== "string" || !SESSION.test(body.session)) return { error: "Invalid request." };
  return { query, variant, avoid: avoid.map(a => a.trim()).filter(Boolean), session: body.session, publish: body.publish === true };
}

async function loadCatalogue(env) {
  if (catalogue.items && Date.now() - catalogue.at < 3600e3) return catalogue.items;
  try {
    const base = (env.SITE_BASE || CFG.siteBase).replace(/\/$/, "");
    const r = await fetch(`${base}/data/ideas/ideas.json`, { headers: { accept: "application/json" } });
    if (!r.ok) return null;
    const rows = await r.json();
    catalogue = { at: Date.now(), items: rows.map(i => ({ id: i.id, title: i.title, problem: i.problem, solution: i.solution })) };
    return catalogue.items;
  } catch { return null; }
}

/** Counts a request against the per-IP, per-session and global allowances. Returns an error response or null. */
async function admit(kv, day, ip, session, lim, origin) {
  const now = Date.now();
  const ipKey = `ip:${day}:${ip}`, sessKey = `ses:${day}:${session}`, usageKey = `usage:${day}`;
  const [ipRec, sessRec, usage] = await Promise.all([readKV(kv, ipKey), readKV(kv, sessKey), readKV(kv, usageKey)]);
  const stamps = (ipRec?.t || []).filter(t => now - t < 600e3);
  if ((usage?.requests || 0) >= lim.global_daily)
    return fail("daily_limit", 503, "Today's AI generation allowance has been used. Please try again tomorrow.", origin);
  if (stamps.length >= lim.per_ip_10min) {
    const wait = Math.ceil((600e3 - (now - Math.min(...stamps))) / 1000);
    return fail("too_many_requests", 429, "Too many requests in a short time. Please wait a few minutes.", origin, { retry_after: wait });
  }
  if ((ipRec?.n || 0) >= lim.per_ip_daily || (sessRec?.n || 0) >= lim.per_session_daily)
    return fail("too_many_requests", 429, "You have reached today's limit for generated ideas. Please try again tomorrow.", origin, { retry_after: 3600 });
  await Promise.all([writeKV(kv, ipKey, { n: (ipRec?.n || 0) + 1, t: [...stamps, now] }, 90000), writeKV(kv, sessKey, { n: (sessRec?.n || 0) + 1 }, 90000)]);
  return null;
}

async function recordUsage(kv, day, patch) {
  const key = `usage:${day}`, cur = (await readKV(kv, key)) || { requests: 0, input_tokens: 0, output_tokens: 0, failures: 0, cache_hits: 0, generated: 0 };
  for (const [k, v] of Object.entries(patch)) cur[k] = (cur[k] || 0) + v;
  await writeKV(kv, key, cur, 90000);
}

const registryStub = env => env.REGISTRY.get(env.REGISTRY.idFromName("community-v1"));
async function registryCall(env, path, body) {
  let timer;
  const limit = new Promise((_, no) => { timer = setTimeout(() => no(new Error("registry timeout")), 8000); });
  try {
    const res = await Promise.race([registryStub(env).fetch(`https://registry${path}`, body === undefined ? { method: "GET" } : { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }), limit]);
    return await res.json();
  } finally { clearTimeout(timer); }
}

/**
 * Publishing switch, read on every request (nothing is cached in the isolate). It is OFF unless KV key "ctl:publish" is exactly "on".
 * The environment variable PUBLISH_ENABLED="false" is a hard override that forces it off. Any error reading KV means off.
 */
export async function publishingMode(env) {
  if (env.PUBLISH_ENABLED === "false" || !env.GEN_KV) return "off";
  try { return (await env.GEN_KV.get("ctl:publish")) === "on" ? "on" : "off"; } catch { return "off"; }
}

/** Decides and performs publication. Never throws; the idea itself was already generated. */
async function publication({ input, idea, evidence, duplicates, catalogueItems, env }) {
  if (!input.publish) return { status: "generated", reasons: ["publishing_not_requested"] };
  if (!env.REGISTRY) return { status: "generated", reasons: ["publishing_unavailable"] };
  if (catalogueItems === null) return { status: "generated", reasons: ["uniqueness_unchecked"], retryable: true };
  const a = await assess({ idea, evidence: evidence.map(e => ({ ...e })), query: input.query, catalogue: catalogueItems, duplicates, cfg: CFG });
  const summary = { score: a.score, components: a.components };
  if (a.status === "duplicate") return { status: "duplicate", reasons: a.reasons, matches: a.matches.map(m => ({ id: m.id, title: m.title, similarity: m.similarity })), ...summary };
  if (!a.eligible) return { status: "generated", reasons: a.reasons, ...summary };
  if (await publishingMode(env) !== "on") return { status: "validated", reasons: ["publishing_paused"], ...summary };
  try {
    const record = await toRecord({ idea, references: a.references, score: a.score, components: a.components, now: new Date().toISOString() });
    const found = screenRecord(record);   // last look at the exact record that would become public
    if (found.length) return { status: "generated", reasons: [`contains possible personal data or secrets (${found.join(", ")})`], ...summary };
    const r = await registryCall(env, "/publish", { record });
    if (r.status === "published") return { status: "published", project_id: r.record.id, existing: r.existing === true, community_count: r.count, project: r.record, ...summary };
    if (r.status === "duplicate") return { status: "duplicate", reasons: ["too similar to an existing community project"], matches: (r.matches || []).map(m => ({ id: m.id, title: m.title, similarity: m.similarity })), ...summary };
    return { status: "failed_to_publish", reasons: [String(r.reason || "storage_error")], retryable: r.reason !== "repository_full", ...summary };
  } catch {
    return { status: "failed_to_publish", reasons: ["storage_unavailable"], retryable: true, ...summary };
  }
}

async function projectsResponse(env, origin) {
  if (!env.REGISTRY) return json({ ok: true, count: 0, projects: [], available: false, publishing: "off" }, 200, origin, { "cache-control": "public, max-age=30" });
  let snap = null;
  try { snap = env.GEN_KV ? await readKV(env.GEN_KV, CACHE_KEY) : null; } catch { snap = null; }   // a cache read failure falls back to the store
  if (!snap) { try { snap = await registryCall(env, "/list"); } catch { return fail("unavailable", 503, "Community projects are temporarily unavailable.", origin); } }
  return json({ ok: true, available: true, publishing: await publishingMode(env), rev: snap.rev, count: snap.count, updated: snap.updated, projects: snap.projects }, 200, origin, { "cache-control": "public, max-age=30" });
}

const same = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
async function adminImport(request, env, origin) {
  const token = env.ADMIN_TOKEN;
  if (!token) return fail("not_found", 404, "Not found.", origin);
  const given = (request.headers.get("authorization") || "").replace(/^Bearer /, "");
  if (!same(given, token)) return fail("forbidden", 403, "Forbidden.", origin);
  if (!env.REGISTRY) return fail("not_configured", 503, "Storage is not configured.", origin);
  const raw = await request.text();
  if (raw.length > 4_000_000) return fail("too_large", 413, "Backup too large.", origin);
  let body; try { body = JSON.parse(raw); } catch { return fail("bad_request", 400, "Send JSON.", origin); }
  try { return json(await registryCall(env, "/import", { records: body.projects || body.records }), 200, origin); } catch { return fail("unavailable", 503, "Storage unavailable.", origin); }
}

export async function handle(request, env) {
  const url = new URL(request.url);
  const origin = allowedOrigin(request, env);
  const hasOrigin = request.headers.has("origin");
  if (request.method === "OPTIONS") {
    if (!origin) return new Response(null, { status: 403 });
    return new Response(null, { status: 204, headers: { "access-control-allow-origin": origin, "access-control-allow-methods": "POST, GET, OPTIONS",
      "access-control-allow-headers": "content-type", "access-control-max-age": "86400", vary: "Origin" } });
  }
  if (url.pathname === "/health" && request.method === "GET") return json({ ok: true, enabled: env.GENERATOR_ENABLED !== "false" }, 200, origin);
  if (url.pathname === "/projects" && request.method === "GET") return projectsResponse(env, origin);
  if (url.pathname === "/admin/import" && request.method === "POST") return adminImport(request, env, origin);
  if (url.pathname !== "/generate") return fail("not_found", 404, "Not found.", origin);
  if (request.method !== "POST") return fail("method_not_allowed", 405, "Use POST.", origin);
  if (hasOrigin && !origin) return fail("forbidden", 403, "This site is not allowed to use the generator.", "");
  if (env.GENERATOR_ENABLED === "false") return fail("disabled", 503, "AI generation is switched off.", origin);
  const model = env.GEMINI_MODEL || CFG.defaultModel;
  if (!env.GEMINI_API_KEY || !env.GEN_KV || !CFG.models.includes(model)) return fail("not_configured", 503, "AI generation is not available right now.", origin);
  if (!(request.headers.get("content-type") || "").includes("application/json")) return fail("bad_request", 415, "Send JSON.", origin);
  if (number(request.headers.get("content-length"), 0) > CFG.limits.max_body_bytes) return fail("too_large", 413, "The request is too large.", origin);
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > CFG.limits.max_body_bytes) return fail("too_large", 413, "The request is too large.", origin);
  const input = parseBody(raw);
  if (input.error) return fail("bad_request", 400, input.error, origin);

  const lim = limitsOf(env), kv = env.GEN_KV, day = new Date().toISOString().slice(0, 10);
  const norm = input.query.toLowerCase();
  const cacheKey = `cache:${await sha(`${norm}|${input.variant}|${input.avoid.join("|").toLowerCase()}|${input.publish}`)}`;
  const cached = await readKV(kv, cacheKey);
  if (cached) {  // identical request: no model call and no allowance used
    await recordUsage(kv, day, { cache_hits: 1 }).catch(() => {});
    const again = cached.publication?.status === "published" ? { ...cached.publication, existing: true } : cached.publication;  // nothing new is added on a replay
    return json({ ...cached, cached: true, ...(again ? { publication: again } : {}) }, 200, origin);
  }
  const ip = await sha(`${env.IP_SALT || "rp"}|${request.headers.get("cf-connecting-ip") || "unknown"}`);
  const blocked = await admit(kv, day, ip.slice(0, 32), await sha(input.session).then(s => s.slice(0, 32)), lim, origin);
  if (blocked) return blocked;

  const { items: evidence, searched } = await gather(input.query, env, CFG);
  const byId = new Map(evidence.map(e => [e.id, e]));
  let result;
  try {
    result = await callGemini({ key: env.GEMINI_API_KEY, model, system: SYSTEM, schema: forGemini(CFG.schema), maxTokens: lim.max_tokens, timeoutMs: lim.timeout,
      prompt: userPrompt(input.query, evidence, input.avoid, input.variant, CFG.limits.max_input_chars) });
  } catch (e) {
    const err = e instanceof GenError ? e : new GenError("upstream_error", 502, "The AI service could not be reached.");
    await recordUsage(kv, day, { requests: e?.attempts || 1, failures: 1 }).catch(() => {});
    // Safe diagnostics for Workers Logs: codes only, never the key, the prompt, the topic or Google's free-text message.
    console.error(JSON.stringify({ event: "generator_upstream_failure", code: err.code, http: e?.upstream?.http ?? null, reason: e?.upstream?.reason ?? "", model }));
    return fail(err.code, err.status, err.message, origin, e?.upstream ? { upstream_http: e.upstream.http, upstream_reason: e.upstream.reason } : {});
  }
  const used = { requests: result.attempts, input_tokens: result.inputTokens, output_tokens: result.outputTokens };
  let idea;
  try { idea = JSON.parse(result.text); } catch { idea = null; }
  const problems = idea ? validate(CFG.schema, idea) : ["not JSON"];
  const quality = problems.length ? [] : qualityProblems(idea, CFG);
  if (problems.length || quality.length) {
    await recordUsage(kv, day, { ...used, failures: 1 }).catch(() => {});
    return fail("invalid_output", 502, "The generated idea did not pass the quality checks. Please try again or refine your topic.", origin);
  }
  idea.evidence_ids = [...new Set(idea.evidence_ids.filter(id => byId.has(id)))];  // ids that were not searched are dropped
  const catalogueItems = await loadCatalogue(env);
  const duplicates = similar(idea, [...(catalogueItems || []), ...input.avoid.map(title => ({ id: "", title }))], CFG.duplicate);
  const kept = idea.evidence_ids.map(id => byId.get(id)).filter(Boolean);
  const pub = await publication({ input, idea, evidence: kept, duplicates, catalogueItems, env });
  const body = { ok: true, id: `GEN-${(await sha(idea.title)).slice(0, 10)}`, idea,
    evidence: idea.evidence_ids.map(id => { const { text, ...rest } = byId.get(id); return rest; }), searched,
    duplicates, catalogue_checked: catalogueItems !== null, generated_at: new Date().toISOString(), cached: false, publication: pub };
  const cacheable = pub.status !== "failed_to_publish" && !pub.retryable;  // a failed save or an unchecked idea must be retried, not replayed from cache
  await Promise.all([recordUsage(kv, day, { ...used, generated: 1 }), cacheable ? writeKV(kv, cacheKey, body, CFG.limits.cache_ttl_seconds) : null]).catch(() => {});
  return json(body, 200, origin);
}

export default { fetch: (request, env) => handle(request, env) };
export const resetCatalogue = () => { catalogue = { at: 0, items: null }; };
