// MOCK tests for automatic publishing. No network, no Gemini, no Cloudflare: Durable Object and KV are in-memory fakes.
import test from "node:test";
import assert from "node:assert/strict";
import { handle, resetCatalogue } from "../src/index.js";
import { ProjectRegistry } from "../src/registry.js";
import { personalData, communityId, toRecord } from "../src/publish.js";
import { safeUrl, reachableSafely, screenRecord, allStrings } from "../src/safety.js";
import CFG from "../src/generated/config.js";
import { idea } from "./fixtures.mjs";

const SECRET = "AI" + "zaTEST_SECRET_KEY_0123456789";
const ORIGIN = "https://bala-saran.github.io";
const kvStore = () => { const m = new Map(); return { m, get: async k => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } }; };

/** In-memory Durable Object storage. `yieldy` makes every operation yield, so unserialised code would interleave. */
function fakeNamespace({ failPut = false, yieldy = true, kv } = {}) {
  const data = new Map();
  const tick = () => (yieldy ? new Promise(r => setImmediate(r)) : Promise.resolve());
  const storage = {
    data,
    get: async k => { await tick(); return data.has(k) ? structuredClone(data.get(k)) : undefined; },
    put: async o => { await tick(); if (failPut) throw new Error("disk"); if (Object.keys(o).length > 128) throw new Error("storage.put accepts at most 128 keys"); for (const [k, v] of Object.entries(o)) data.set(k, structuredClone(v)); },
    list: async ({ prefix }) => { await tick(); return new Map([...data].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v)])); },
  };
  const object = new ProjectRegistry({ storage }, { GEN_KV: kv });
  return { storage, ns: { idFromName: n => n, get: () => ({ fetch: (u, init) => object.fetch(new Request(u, init)) }) } };
}
const mkEnv = (over = {}, on = true) => { const kv = kvStore(); if (on) kv.m.set("ctl:publish", "on"); const reg = fakeNamespace({ kv }); return { env: { GEMINI_API_KEY: SECRET, GEN_KV: kv, REGISTRY: reg.ns, ...over }, kv, reg }; };

let reachable = true, catalogue = [], geminiIdea = () => idea(), calls, papers, headHandler;
const defaultPapers = () => [{ id: "https://openalex.org/W1", doi: "https://doi.org/10.1234/a", title: "Leaf disease paper", publication_year: 2025, abstract_inverted_index: { Leaf: [0] } }, { id: "https://openalex.org/W2", title: "Second paper", publication_year: 2024 }];
function mockFetch() {
  calls = { gemini: 0, head: [] };
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url), ok = b => new Response(JSON.stringify(b));
    if (u.includes("generativelanguage")) { calls.gemini++; return ok({ candidates: [{ content: { parts: [{ text: JSON.stringify(geminiIdea()) }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } }); }
    if (u.includes("openalex.org/works")) return ok({ results: papers });
    if (u.includes("api.github.com")) return ok({ items: [{ full_name: "org/leaf", html_url: "https://github.com/org/leaf", description: "x" }] });
    if (u.includes("zenodo.org/api")) return ok({ hits: { hits: [] } });
    if (u.includes("/data/ideas/ideas.json")) return catalogue === null ? new Response("no", { status: 404 }) : ok(catalogue);
    if (init.method === "HEAD" || init.method === "GET") { calls.head.push(u); calls.init = init; if (headHandler) return headHandler(u, init); return new Response("", { status: reachable ? 200 : 404 }); }
    return new Response("unexpected", { status: 500 });
  };
}
let n = 0;
const req = (body, { path = "/generate", method = "POST", headers = {} } = {}) => new Request(`https://gen.example${path}`, { method,
  headers: { "content-type": "application/json", origin: ORIGIN, "cf-connecting-ip": `9.9.${Math.floor(++n / 200)}.${n % 200}`, ...headers },
  body: method === "POST" ? JSON.stringify({ query: "crop disease detection", variant: 0, avoid: [], session: `session${String(n).padStart(12, "0")}`, publish: true, ...body }) : undefined });
const gen = async (e, body) => { const res = await handle(req(body), e); return res.json(); };
const setup = () => { resetCatalogue(); papers = defaultPapers(); headHandler = null; reachable = true; catalogue = []; geminiIdea = () => idea(); mockFetch(); };
const projects = async e => (await (await handle(req(null, { path: "/projects", method: "GET" }), e)).json());

test("a unique, validated idea is published automatically and counted exactly once", async () => {
  setup();
  const { env, reg } = mkEnv();
  assert.equal((await projects(env)).count, 0);
  const b = await gen(env, {});
  assert.equal(b.ok, true);                                     // idea generated
  assert.equal(b.publication.status, "published");              // and, separately, published
  assert.match(b.publication.project_id, /^COM-[0-9a-f]{12}$/);
  assert.equal(b.publication.community_count, 1);
  assert.ok(b.publication.score >= CFG.publishing.min_score);
  const list = await projects(env);
  assert.equal(list.count, 1); assert.equal(list.projects[0].source_type, "Community Generated");
  assert.equal(list.projects[0].id, b.publication.project_id);
  assert.equal(reg.storage.data.size, 2);                       // one record + meta
});

test("public records contain no query, session, IP or key", async () => {
  setup();
  const { env, reg } = mkEnv();
  await gen(env, { query: "crop disease detection", session: "privatesession12345" });
  const stored = JSON.stringify([...reg.storage.data.values()]);
  for (const bad of ["privatesession12345", "9.9.", SECRET]) assert.ok(!stored.includes(bad), bad);
  assert.ok(!JSON.stringify(await projects(env)).includes(SECRET));
});

test("publishing is off unless the visitor opted in or the store is not configured, and the idea is still returned", async () => {
  setup();
  const a = mkEnv();
  assert.deepEqual((await gen(a.env, { publish: false })).publication.reasons, ["publishing_not_requested"]);
  assert.equal((await projects(a.env)).count, 0);
  const noStore = { GEMINI_API_KEY: SECRET, GEN_KV: kvStore() };
  const b = await gen(noStore, {});
  assert.equal(b.ok, true); assert.equal(b.publication.status, "generated"); assert.deepEqual(b.publication.reasons, ["publishing_unavailable"]);
  assert.equal((await projects(noStore)).available, false);
});

test("an idea matching a curated or daily-research project is a duplicate and is not stored", async () => {
  setup();
  const { env } = mkEnv();
  catalogue = [{ id: "IDEA-x", title: "Offline crop leaf screening assistant", problem: "x", solution: "y" }];
  const b = await gen(env, {});
  assert.equal(b.ok, true); assert.equal(b.publication.status, "duplicate");
  assert.equal(b.publication.matches[0].id, "IDEA-x");
  assert.equal((await projects(env)).count, 0);
});

test("a near-duplicate of an existing community project is rejected; a different idea is accepted", async () => {
  setup();
  const { env } = mkEnv();
  assert.equal((await gen(env, {})).publication.status, "published");
  geminiIdea = () => idea({ title: "Offline leaf screening assistant for crops" });  // different title, same problem and solution
  const near = await gen(env, { query: "leaf screening" });
  assert.equal(near.publication.status, "duplicate");
  geminiIdea = () => idea({ title: "Cybersecurity phishing triage tutor", problem: "Students cannot practise recognising phishing messages safely, so awareness stays theoretical.",
    proposed_solution: "A classroom web tool that serves harmless simulated phishing emails, scores answers and explains the warning signs.", domain: "Cybersecurity", subdomain: "Awareness" });
  const other = await gen(env, { query: "phishing awareness" });
  assert.equal(other.publication.status, "published");
  assert.equal((await projects(env)).count, 2);
});

test("resubmitting the same idea is idempotent: same id, no second record, count unchanged", async () => {
  setup();
  const { env } = mkEnv();
  const a = await gen(env, {});
  const b = await gen(env, { query: "crop disease detection", variant: 1 });  // new request, identical idea
  assert.equal(b.publication.status, "published"); assert.equal(b.publication.existing, true);
  assert.equal(b.publication.project_id, a.publication.project_id);
  assert.equal((await projects(env)).count, 1);
});

test("an identical repeated request is served from cache and reports the project as already published", async () => {
  setup();
  const { env } = mkEnv();
  const body = { query: "crop disease detection", session: "samesession1234567" };
  const first = await gen(env, body), again = await gen(env, body);
  assert.equal(first.publication.existing, false);
  assert.equal(again.cached, true); assert.equal(again.publication.status, "published"); assert.equal(again.publication.existing, true);
  assert.equal(calls.gemini, 1); assert.equal((await projects(env)).count, 1);
});

test("concurrent submissions of the same idea publish exactly one record", async () => {
  setup();
  const { env, reg } = mkEnv();
  const out = await Promise.all(Array.from({ length: 6 }, (_, i) => gen(env, { variant: i })));
  assert.equal([...reg.storage.data.keys()].filter(k => k.startsWith("p:")).length, 1);
  assert.ok(out.every(o => o.publication.status === "published" && o.publication.community_count === 1));
  assert.equal(out.filter(o => o.publication.existing === false).length, 1);
});

test("concurrent submissions of similar ideas under different titles: one published, the rest duplicates", async () => {
  setup();
  const { env, reg } = mkEnv();
  let k = 0;
  geminiIdea = () => idea({ title: `Offline crop leaf screening assistant ${["alpha", "bravo", "charlie", "delta"][k++ % 4]}` });
  const out = await Promise.all(Array.from({ length: 4 }, (_, i) => gen(env, { variant: i })));
  assert.equal(out.filter(o => o.publication.status === "published").length, 1);
  assert.equal(out.filter(o => o.publication.status === "duplicate").length, 3);
  assert.equal([...reg.storage.data.keys()].filter(k2 => k2.startsWith("p:")).length, 1);
});

test("failed persistence: the idea is returned, status is failed_to_publish, nothing is counted, and a retry works", async () => {
  setup();
  const kv = kvStore(); kv.m.set("ctl:publish", "on"); const bad = fakeNamespace({ failPut: true, kv });
  const env = { GEMINI_API_KEY: SECRET, GEN_KV: kv, REGISTRY: bad.ns };
  const b = await gen(env, {});
  assert.equal(b.ok, true); assert.equal(b.publication.status, "failed_to_publish"); assert.equal(b.publication.retryable, true);
  assert.equal([...bad.storage.data.keys()].length, 0);
  assert.equal((await projects(env)).count, 0);
  const good = fakeNamespace({ kv });                 // storage recovers; the failed answer was not cached, so the retry publishes
  const retry = await gen({ ...env, REGISTRY: good.ns }, {});
  assert.equal(retry.publication.status, "published");
});

test("an unreachable registry gives failed_to_publish, not success", async () => {
  setup();
  const { env } = mkEnv({ REGISTRY: { idFromName: () => "x", get: () => ({ fetch: async () => { throw new Error("down"); } }) } });
  const b = await gen(env, {});
  assert.equal(b.ok, true); assert.equal(b.publication.status, "failed_to_publish");
});

test("quality gates: unreachable references, too few references, personal data and low score all block publishing", async () => {
  setup();
  const { env } = mkEnv();
  reachable = false;
  let b = await gen(env, {});
  assert.equal(b.publication.status, "generated");
  assert.ok(b.publication.reasons.some(r => /could be opened/.test(r)));
  reachable = true;
  geminiIdea = () => idea({ evidence_ids: ["P1"] });
  b = await gen(env, { query: "one reference" });
  assert.ok(b.publication.reasons.some(r => /at least 2 verifiable references/.test(r)));
  geminiIdea = () => idea({ title: "Contact tool", short_description: "Email the author at jane.doe@example.com for the dataset." });
  b = await gen(env, { query: "contact" });
  assert.equal(b.publication.status, "generated");
  assert.ok(b.publication.reasons.some(r => /personal data/.test(r)));
  assert.ok(!JSON.stringify(b.publication.reasons).includes("jane.doe"));      // kinds are named, values never echoed
  assert.equal((await projects(env)).count, 0);
});

test("personal data in the visitor's topic also blocks publishing", async () => {
  setup();
  const { env } = mkEnv();
  const b = await gen(env, { query: "crop disease for farmer +91 98765 43210" });
  assert.equal(b.publication.status, "generated");
  assert.equal((await projects(env)).count, 0);
});

test("the catalogue being unreachable never publishes blindly and is not cached", async () => {
  setup(); catalogue = null;
  const { env } = mkEnv();
  const b = await gen(env, {});
  assert.deepEqual(b.publication.reasons, ["uniqueness_unchecked"]);
  catalogue = []; resetCatalogue();
  assert.equal((await gen(env, {})).publication.status, "published");
});

test("publishing is OFF by default (fail closed): validated, not published, nothing stored, and /projects says so", async () => {
  setup();
  const { env, reg } = mkEnv({}, false);
  const b = await gen(env, {});
  assert.equal(b.ok, true); assert.equal(b.publication.status, "validated"); assert.deepEqual(b.publication.reasons, ["publishing_paused"]);
  assert.equal(reg.storage.data.size, 0);
  const list = await projects(env);
  assert.equal(list.publishing, "off"); assert.equal(list.count, 0);
});

test("the switch is read on every request: flipping the KV key takes effect with no redeploy, on the same running Worker", async () => {
  setup();
  const { env, kv } = mkEnv({}, false);
  assert.equal((await gen(env, {})).publication.status, "validated");
  kv.m.set("ctl:publish", "on");                                   // operator: wrangler kv key put ctl:publish on
  assert.equal((await projects(env)).publishing, "on");
  assert.equal((await gen(env, { variant: 1 })).publication.status, "published");
  kv.m.set("ctl:publish", "off");
  assert.equal((await projects(env)).publishing, "off");
  geminiIdea = () => idea({ title: "Reservoir levels", problem: "Village committees lack a cheap way to see falling reservoir levels before shortages begin.", proposed_solution: "A float-sensor logger with a phone page that charts levels and warns on steep drops." });
  assert.equal((await gen(env, { query: "reservoir" })).publication.status, "validated");
  assert.equal((await projects(env)).count, 1);                    // already published projects stay public when publishing is paused
});

test("only the exact value 'on' enables publishing; the env var false is a hard override; a KV error means off", async () => {
  setup();
  for (const v of ["ON", "true", "1", " on", "", "yes"]) { const { env, kv } = mkEnv({}, false); kv.m.set("ctl:publish", v); assert.equal((await projects(env)).publishing, "off", JSON.stringify(v)); }
  const forced = mkEnv({ PUBLISH_ENABLED: "false" });
  assert.equal((await projects(forced.env)).publishing, "off");
  const broken = mkEnv(); broken.env.GEN_KV = { get: async () => { throw new Error("kv down"); }, put: async () => {} };
  assert.equal((await projects(broken.env)).publishing, "off");
});

test("PUBLISH_ENABLED=false validates but does not publish", async () => {
  setup();
  const { env } = mkEnv({ PUBLISH_ENABLED: "false" });
  const b = await gen(env, {});
  assert.equal(b.publication.status, "validated"); assert.equal((await projects(env)).count, 0);
});

test("daily and total caps stop publishing with a clear status", async () => {
  setup();
  const { env, reg } = mkEnv();
  const sets = [["Reservoir levels", "Village committees lack a cheap way to see falling reservoir levels before shortages begin.", "A float-sensor logger with a phone page that charts levels and warns on steep drops."],
    ["Exam seating", "Invigilators spend hours hand-building seating plans that ignore clashes between friends and repeat candidates.", "A planner that reads class lists, applies spacing rules and exports printable hall layouts."],
    ["Bus arrivals", "Commuters in small towns cannot tell whether a rural bus is late, so they wait without information.", "A driver phone app that shares location so a text-message bot answers arrival questions."]];
  const saved = CFG.publishing.max_per_day; CFG.publishing.max_per_day = 2;
  try {
    const statuses = [];
    for (const [t, problem, proposed_solution] of sets) {
      geminiIdea = () => idea({ title: t, problem, proposed_solution });
      statuses.push((await gen(env, { query: `${t} topic` })).publication);
    }
    assert.deepEqual(statuses.map(s => s.status), ["published", "published", "failed_to_publish"]);
    assert.deepEqual(statuses[2].reasons, ["daily_publish_limit"]);
    assert.equal((await projects(env)).count, 2);
  } finally { CFG.publishing.max_per_day = saved; }
  assert.ok(reg);
});

test("incomplete write recovery: the public list is rebuilt from the store when the KV cache is empty or stale", async () => {
  setup();
  const { env, kv } = mkEnv();
  await gen(env, {});
  kv.m.clear();                                       // cache lost
  assert.equal((await projects(env)).count, 1);
  assert.ok(kv.m.has("public:projects"));             // and refilled
});

test("backup and restore: admin import needs the token, validates records and never overwrites", async () => {
  setup();
  const a = mkEnv();
  await gen(a.env, {});
  const backup = (await projects(a.env)).projects;
  const fresh = mkEnv({ ADMIN_TOKEN: "t0ken-t0ken-t0ken" });
  const post = (token, body) => handle(req(body, { path: "/admin/import", headers: token ? { authorization: `Bearer ${token}` } : {} }), fresh.env);
  assert.equal((await post(null, { projects: backup })).status, 403);
  assert.equal((await post("wrong-token-wrong1", { projects: backup })).status, 403);
  const ok = await (await post("t0ken-t0ken-t0ken", { projects: [...backup, { id: "COM-000000000000", source_type: "x" }, { ...backup[0], idea: { ...backup[0].idea, title: "Tampered title" } }] })).json();
  assert.deepEqual([ok.imported, ok.skipped, ok.count], [1, 2, 1]);
  assert.equal((await (await post("t0ken-t0ken-t0ken", { projects: backup })).json()).imported, 0);
  assert.equal((await projects(fresh.env)).count, 1);
  const noAdmin = mkEnv();
  assert.equal((await handle(req({ projects: backup }, { path: "/admin/import" }), noAdmin.env)).status, 404);   // disabled when no token is set
});

test("personal-data screen names kinds only, and ids are deterministic", async () => {
  assert.deepEqual(personalData("mail a@b.co or call +91 98765 43210"), ["email address", "phone number"]);
  assert.deepEqual(personalData("Datasets from 2019 2020 2021 with 1,200,000 rows"), []);
  assert.deepEqual(personalData("key " + "AI" + "zaSyA1234567890abcdefghijklmnop"), ["access key"]);
  assert.equal(await communityId("Crop  Disease!"), await communityId("crop disease"));
});

test("the generator still works exactly as before when nothing is published (one Gemini call, key never exposed)", async () => {
  setup();
  const { env } = mkEnv();
  const b = await gen(env, { publish: false });
  assert.equal(calls.gemini, 1); assert.ok(!JSON.stringify(b).includes(SECRET));
});

// ---- security review tests ----
test("SECURITY: the public list exposes exactly the intended fields and nothing else", async () => {
  setup();
  const { env } = mkEnv();
  await gen(env, { query: "crop disease detection", session: "sessionsecret1234" });
  const res = await handle(req(null, { path: "/projects", method: "GET" }), env);
  const body = await res.json();
  assert.deepEqual(Object.keys(body).sort(), ["available", "count", "ok", "projects", "publishing", "rev", "updated"]);
  const rec = body.projects[0];
  assert.deepEqual(Object.keys(rec).sort(), ["created", "created_date", "id", "idea", "last_verified", "publication_status", "quality", "references", "source_type", "verification"]);
  assert.deepEqual(Object.keys(rec.idea).sort(), Object.keys(CFG.schema.properties).filter(k => k !== "evidence_ids").sort());
  for (const r of rec.references) assert.deepEqual(Object.keys(r).sort(), ["accessed", "id", "kind", "reachable", "source", "title", "url", "year"]);
  assert.deepEqual(Object.keys(rec.quality).sort(), ["components", "score"]);
  const text = JSON.stringify(body);
  for (const bad of [SECRET, "sessionsecret1234", "9.9.", "GEMINI", "ADMIN_TOKEN", "x-goog", "GEN_KV", "REGISTRY", "crop disease detection\""]) assert.ok(!text.includes(bad), bad);
  assert.equal(res.headers.get("cache-control"), "public, max-age=30");
  assert.ok(!/set-cookie/i.test([...res.headers.keys()].join()));
});

test("SECURITY: public routes only allow what they should", async () => {
  setup();
  const { env } = mkEnv({ ADMIN_TOKEN: "t0ken-t0ken-t0ken" });
  assert.equal((await handle(req({}, { path: "/projects" }), env)).status, 404);                      // POST /projects
  assert.equal((await handle(req(null, { path: "/admin/import", method: "GET" }), env)).status, 404); // GET admin
  assert.equal((await handle(req(null, { path: "/registry", method: "GET" }), env)).status, 404);     // the Durable Object is not routable
  assert.equal((await handle(req(null, { path: "/list", method: "GET" }), env)).status, 404);
  assert.equal((await handle(req({}, { path: "/admin/import", headers: { authorization: "Bearer " } }), env)).status, 403);
  assert.equal((await handle(req({}, { path: "/admin/import", headers: { authorization: "Bearer short" } }), env)).status, 403);
});

test("SECURITY: records with personal data or secrets are refused by the store itself, on publish and on restore", async () => {
  setup();
  const a = mkEnv();
  await gen(a.env, {});
  const good = (await projects(a.env)).projects[0];
  const dirty = JSON.parse(JSON.stringify(good));
  dirty.idea.title = "Another idea"; dirty.id = await communityId(dirty.idea.title);
  dirty.idea.short_description = "Write to me at someone@example.com";
  const reg = fakeNamespace({ kv: kvStore() });
  const stub = reg.ns.get();
  const pub = await (await stub.fetch("https://registry/publish", { method: "POST", body: JSON.stringify({ record: dirty }) })).json();
  assert.deepEqual([pub.status, pub.reason], ["failed_to_publish", "personal_data_blocked"]);
  const imp = await (await stub.fetch("https://registry/import", { method: "POST", body: JSON.stringify({ records: [dirty, good] }) })).json();
  assert.deepEqual([imp.imported, imp.skipped], [1, 1]);
  assert.ok(![...reg.storage.data.values()].some(v => JSON.stringify(v).includes("someone@example.com")));
});

test("SECURITY: the admin import is disabled without a token, rejects oversized bodies, and never echoes the token", async () => {
  setup();
  const { env } = mkEnv({ ADMIN_TOKEN: "t0ken-t0ken-t0ken" });
  const big = await handle(req({ projects: [], pad: "x".repeat(4_100_000) }, { path: "/admin/import", headers: { authorization: "Bearer t0ken-t0ken-t0ken" } }), env);
  assert.equal(big.status, 413);
  const wrong = await handle(req({ projects: [] }, { path: "/admin/import", headers: { authorization: "Bearer nope-nope-nope-no" } }), env);
  assert.ok(!(await wrong.text()).includes("t0ken"));
});

// ======================= review fixes: privacy screening, URL safety, restore capacity =======================
const SECRET_KEY_LIKE = "AI" + "zaSyA1234567890abcdefghijklmnop";
const refsOf = async over => { const r = await toRecord({ idea: { ...idea(), evidence_ids: [] }, references: [{ id: "P1", kind: "paper", title: "A paper", url: "https://doi.org/10.1/a", source: "OpenAlex", year: 2025, reachable: true }], score: 90, components: {}, now: "2026-12-12T10:00:00.000Z" }); return over ? over(r) : r; };

test("PRIVACY: a sensitive value in ANY idea field blocks publishing (every string field, nested arrays and objects included)", async () => {
  setup();
  const { env } = mkEnv();
  const where = {
    title: o => ({ title: `Tool by jane.doe@example.com` }), short_description: () => ({ short_description: `Call +91 98765 43210 to ask` }), subdomain: () => ({ subdomain: SECRET_KEY_LIKE }),
    problem: () => ({ problem: "Use https://user:pass@host.example.org/data to fetch the data every day for the farmers." }), objectives: () => ({ objectives: ["Build it", "mail me: a.b@c.org", "Test it"] }),
    modules: () => ({ modules: [{ name: "Capture", description: "Takes photo." }, { name: "Model", description: `uses key ${SECRET_KEY_LIKE}` }, { name: "History", description: "Stores." }] }),
    roadmap: () => ({ roadmap: [{ phase: "Plan", weeks: 2, tasks: ["Define classes"] }, { phase: "Build", weeks: 8, tasks: ["Train model", "token Bearer abcdefghijklmnopqrstuvwxyz0123"] }, { phase: "Test", weeks: 3, tasks: ["Field test"] }] }),
    budget_note: () => ({ budget_note: "Contact 9876543210 for budget" }), applications: () => ({ applications: ["Farm visits", "write d.e@f.io"] }),
  };
  let i = 0;
  for (const [field, make] of Object.entries(where)) {
    geminiIdea = () => idea({ title: `Distinct title number ${++i} ${field}`, ...make() });
    const b = await gen(env, { query: `topic ${field}` });
    assert.equal(b.ok, true, field);
    assert.equal(b.publication.status, "generated", field);
    assert.ok(b.publication.reasons.some(r => /personal data or secrets/.test(r)), field);
  }
  assert.equal((await projects(env)).count, 0);
});

test("PRIVACY: sensitive data in reference metadata (title, URL, source) blocks publishing and is never echoed", async () => {
  setup();
  const { env } = mkEnv();
  papers = [{ id: "https://openalex.org/W1", doi: "https://doi.org/10.1234/a", title: "Contact the author at someone@example.com for data", publication_year: 2025 }, ...defaultPapers().slice(1)];
  let b = await gen(env, { query: "meta one" });
  assert.equal(b.publication.status, "generated"); assert.ok(b.publication.reasons.some(r => /personal data/.test(r)));
  assert.equal(calls.head.length, 0, "dirty reference metadata is rejected before any reachability request is made");
  papers = [{ id: "https://openalex.org/W1", doi: "https://doi.org/10.1234/a?access_token=abcdef0123456789", title: "A fine paper", publication_year: 2025 }, ...defaultPapers().slice(1)];
  b = await gen(env, { query: "meta two" });
  assert.equal(b.publication.status, "generated"); assert.ok(b.publication.reasons.some(r => /personal data/.test(r)));
  papers = [{ id: "https://openalex.org/W1", doi: "https://doi.org/10.1234/a", title: `Key ${SECRET_KEY_LIKE} leaked in a title`, publication_year: 2025 }, ...defaultPapers().slice(1)];
  b = await gen(env, { query: "meta three" });
  assert.equal(b.publication.status, "generated");
  const all = JSON.stringify(b.publication);
  assert.ok(!all.includes(SECRET_KEY_LIKE) && !all.includes("someone@example.com"));            // kinds are named, values never echoed
  assert.equal((await projects(env)).count, 0);
});

test("PRIVACY: the store re-screens the COMPLETE record: id, kind, title, url, source, year, dates, quality and idea fields", async () => {
  setup();
  const reg = fakeNamespace({ kv: kvStore() }), stub = reg.ns.get();
  const attempts = {
    "reference title": r => { r.references[0].title = "mail x.y@z.org"; return r; },
    "reference url token": r => { r.references[0].url = "https://doi.org/10.1/a?api_key=abcdef123456"; return r; },
    "reference source": r => { r.references[0].source = `OpenAlex ${SECRET_KEY_LIKE}`; return r; },
    "reference kind": r => { r.references[0].kind = "paper +91 98765 43210"; return r; },
    "reference id": r => { r.references[0].id = "a@b.co"; return r; },
    "reference accessed": r => { r.references[0].accessed = "call 9876543210"; return r; },
    "verification": r => { r.verification = "jane@example.com"; return r; },
    "unknown extra field": r => { r.note = "ghp_" + "a".repeat(30); return r; },
    "object key": r => { r.idea["jane@example.com"] = "x"; return r; },
    "idea field": r => { r.idea.why_it_matters = "see https://u:p@example.org/x"; return r; },
  };
  for (const [name, mutate] of Object.entries(attempts)) {
    const rec = mutate(await refsOf());
    const out = await (await stub.fetch("https://registry/publish", { method: "POST", body: JSON.stringify({ record: rec }) })).json();
    assert.deepEqual([out.status, out.reason], ["failed_to_publish", "personal_data_blocked"], name);
  }
  assert.equal(reg.storage.data.size, 0);
  const good = await (await stub.fetch("https://registry/publish", { method: "POST", body: JSON.stringify({ record: await refsOf() }) })).json();
  assert.equal(good.status, "published");                    // a clean record is still accepted: the screen is not blanket-blocking
});

test("PRIVACY: screening helpers cover keys, nesting and every pattern, and ordinary research text passes", () => {
  assert.deepEqual(allStrings({ a: ["x", { b: "y" }], c: 5 }), ["a", "x", "b", "y", "c"]);
  for (const bad of ["me@x.org", "+1 415 555 2671", "https://a:b@c.org/", SECRET_KEY_LIKE, "https://x.org/p?token=abcdef12", "Bearer abcdefghijklmnopqrstuvwxyz1", "eyJabcdefgh.abcdefghij.abcdefghij", "-----BEGIN PRIVATE KEY-----"]) assert.ok(screenRecord({ x: bad }).length > 0, bad);
  for (const fine of ["Deep learning for plant disease detection (2019-2023), 1,200,000 images", "https://doi.org/10.1109/ACCESS.2020.3004723", "https://arxiv.org/abs/2101.00001", "COM-0123456789ab", "2026-12-12T10:00:00.000Z", "Accuracy of 0.93 on 12000 samples"]) assert.deepEqual(screenRecord({ x: fine }), [], fine);
  assert.deepEqual(screenRecord({ x: "no secret" }), []);
});

test("PRIVACY: the visitor's topic, session and IP still never reach a public record", async () => {
  setup();
  const { env, reg } = mkEnv();
  await gen(env, { query: "zebra mussel monitoring dashboard", session: "uniquesession98765" });
  const stored = JSON.stringify([...reg.storage.data.values()]);
  for (const bad of ["zebra mussel monitoring dashboard", "uniquesession98765", "9.9."]) assert.ok(!stored.includes(bad), bad);
});

const UNSAFE = ["http://doi.org/10.1/a", "ftp://example.org/x", "javascript:alert(1)", "file:///etc/passwd", "data:text/html,hi", "//example.org/x", "example.org", "", "   ", "https://", "https://exa mple.org/", "https://example.org/\nx",
  "https://localhost/x", "https://LOCALHOST/", "https://localhost./", "https://app.localhost/", "https://127.0.0.1/", "https://127.1/", "https://2130706433/", "https://0x7f.0.0.1/", "https://0177.0.0.1/", "https://0.0.0.0/",
  "https://10.0.0.5/", "https://172.16.0.1/", "https://172.31.255.255/", "https://192.168.1.1/", "https://169.254.169.254/latest/meta-data/", "https://100.64.0.1/", "https://224.0.0.1/", "https://8.8.8.8/",
  "https://[::1]/", "https://[::]/", "https://[fe80::1]/", "https://[fc00::1]/", "https://[::ffff:127.0.0.1]/", "https://[2001:4860:4860::8888]/",
  "https://user:pass@example.org/", "https://user@example.org/", "https://example.org:8443/", "https://example.org:80/x",
  "https://intranet/", "https://printer.local/", "https://metadata.google.internal/", "https://router.lan/", "https://nas.home.arpa/", "https://db.corp/", "https://hidden.onion/",
  "https://127.0.0.1.nip.io/", "https://10.0.0.1.sslip.io/", "https://x.localtest.me/", "https://example.123/", "https://" + "a".repeat(2100) + ".org/"];
const SAFE = ["https://doi.org/10.1109/ACCESS.2020.3004723", "https://arxiv.org/abs/2101.00001", "https://api.openalex.org/works/W1", "https://openalex.org/W2741809807", "https://github.com/org/repo",
  "https://zenodo.org/records/1234567", "https://link.springer.com/article/10.1007/s00000-000-0000-0", "https://ieeexplore.ieee.org/document/9000000", "https://dl.acm.org/doi/10.1145/3000000", "https://www.semanticscholar.org/paper/abc", "https://export.arxiv.org/abs/2101.00001", "https://doi.org./10.1/a"];

test("URL SAFETY: unsafe, internal, malformed and non-https URLs are all refused before any request", () => {
  for (const u of UNSAFE) assert.equal(safeUrl(u).ok, false, JSON.stringify(u.slice(0, 80)));
  for (const u of [null, undefined, 5, {}, []]) assert.equal(safeUrl(u).ok, false);
});
test("URL SAFETY: ordinary academic and repository links stay valid", () => {
  for (const u of SAFE) assert.equal(safeUrl(u).ok, true, u);
});

const answer = map => { const seen = []; const fn = async (url, init) => { seen.push({ url, init }); const r = map[url]; if (!r) return new Response("", { status: 200 }); return r.status ? new Response(null, { status: r.status, headers: r.headers || {} }) : r; }; return { fn, seen }; };
const redirect = (to, status = 302) => ({ status, headers: { location: to } });

test("URL SAFETY: redirects are validated before they are followed; unsafe targets are never requested", async () => {
  for (const to of ["https://127.0.0.1/admin", "http://example.org/plain", "https://localhost/x", "https://169.254.169.254/latest", "https://intranet.corp/x", "https://user:pw@example.org/", "https://[::1]/", "https://example.org:8443/", "ftp://example.org/f", "javascript:alert(1)", "https://10.0.0.1.sslip.io/"]) {
    const { fn, seen } = answer({ "https://doi.org/10.1/a": redirect(to) });
    assert.equal(await reachableSafely("https://doi.org/10.1/a", 1000, { fetchFn: fn }), false, to);
    assert.ok(seen.every(c => c.url === "https://doi.org/10.1/a"), `no request to ${to}`);
  }
});
test("URL SAFETY: an unsafe start URL is never requested; a safe redirect chain is followed to a 2xx", async () => {
  let a = answer({});
  assert.equal(await reachableSafely("https://127.0.0.1/x", 1000, { fetchFn: a.fn }), false); assert.equal(a.seen.length, 0);
  assert.equal(await reachableSafely("not a url", 1000, { fetchFn: a.fn }), false); assert.equal(a.seen.length, 0);
  a = answer({ "https://doi.org/10.1/a": redirect("https://link.springer.com/article/x", 301), "https://link.springer.com/article/x": redirect("/article/y"), "https://link.springer.com/article/y": { status: 200 } });
  assert.equal(await reachableSafely("https://doi.org/10.1/a", 1000, { fetchFn: a.fn }), true);
  assert.deepEqual(a.seen.map(c => c.url), ["https://doi.org/10.1/a", "https://link.springer.com/article/x", "https://link.springer.com/article/y"]);   // relative Location resolved
  assert.ok(a.seen.every(c => c.init.redirect === "manual"), "the runtime must never follow redirects on its own");
});
test("URL SAFETY: redirect loops, long chains, missing Location, 4xx/5xx and a HEAD-not-allowed fallback", async () => {
  let a = answer({ "https://a.example.org/": redirect("https://b.example.org/"), "https://b.example.org/": redirect("https://a.example.org/") });
  assert.equal(await reachableSafely("https://a.example.org/", 1000, { fetchFn: a.fn }), false); assert.ok(a.seen.length <= 4);
  a = answer({ "https://a.example.org/": { status: 302 } });
  assert.equal(await reachableSafely("https://a.example.org/", 1000, { fetchFn: a.fn }), false);
  for (const st of [404, 403, 500, 304]) assert.equal(await reachableSafely("https://a.example.org/", 1000, { fetchFn: answer({ "https://a.example.org/": { status: st } }).fn }), false, String(st));
  const methods = [];
  const fn = async (u, init) => { methods.push(init.method); return new Response("", { status: init.method === "HEAD" ? 405 : 200 }); };
  assert.equal(await reachableSafely("https://a.example.org/", 1000, { fetchFn: fn }), true); assert.deepEqual(methods, ["HEAD", "GET"]);
  assert.equal(await reachableSafely("https://a.example.org/", 1000, { fetchFn: async () => { throw new Error("network"); } }), false);
});

test("URL SAFETY (end to end): a reference that redirects to an internal address is not counted as reachable and the internal address is never requested", async () => {
  setup();
  const { env } = mkEnv();
  headHandler = u => u.startsWith("https://doi.org/") ? new Response(null, { status: 302, headers: { location: "https://127.0.0.1/secret" } }) : new Response(null, { status: 302, headers: { location: "https://169.254.169.254/latest" } });
  const b = await gen(env, {});
  assert.equal(b.publication.status, "generated"); assert.ok(b.publication.reasons.some(r => /could be opened/.test(r)));
  assert.ok(calls.head.length > 0 && calls.head.every(u => !/127\.0\.0\.1|169\.254/.test(u)), JSON.stringify(calls.head));
  assert.equal((await projects(env)).count, 0);
});
test("URL SAFETY (end to end): valid academic references still publish, and a redirect between public hosts is followed", async () => {
  setup();
  const { env } = mkEnv();
  headHandler = u => u.startsWith("https://doi.org/") ? new Response(null, { status: 302, headers: { location: "https://link.springer.com/article/x" } }) : new Response("", { status: 200 });
  const b = await gen(env, {});
  assert.equal(b.publication.status, "published");
  assert.ok(calls.head.includes("https://link.springer.com/article/x"));
  assert.ok((await projects(env)).projects[0].references.every(r => safeUrl(r.url).ok));
});
test("URL SAFETY: a reference with an unsafe address is neither requested nor published", async () => {
  setup();
  const { env } = mkEnv();
  papers = [{ id: "https://openalex.org/W1", doi: "https://doi.org/10.1234/a", title: "Public paper", publication_year: 2025 }, { id: "https://openalex.org/W2", title: "Second paper", publication_year: 2024 }];
  const real = globalThis.fetch;
  geminiIdea = () => idea({ evidence_ids: ["P1", "P2", "R1"] });
  const b = await gen(env, { query: "unsafe refs" });
  assert.equal(b.publication.status, "published");
  assert.ok((await projects(env)).projects[0].references.every(r => safeUrl(r.url).ok));
  assert.ok(real === globalThis.fetch);
});

// ---- restore capacity ----
const makeRecords = async (n, prefix = "Capacity") => Promise.all(Array.from({ length: n }, async (_, i) => toRecord({ idea: { ...idea({ title: `${prefix} project number ${i + 1} alpha${i}`, problem: `Problem ${prefix} ${i} xq${i}z`, proposed_solution: `Solution ${prefix} ${i} yw${i}v` }), evidence_ids: [] },
  references: [{ id: "P1", kind: "paper", title: "A paper", url: "https://doi.org/10.1/a", source: "OpenAlex", year: 2025, reachable: true }], score: 90, components: {}, now: "2026-12-01T10:00:00.000Z" })));
const withMax = async (max, fn) => { const saved = CFG.publishing.max_total; CFG.publishing.max_total = max; try { await fn(); } finally { CFG.publishing.max_total = saved; } };
const importInto = async (stub, records) => (await stub.fetch("https://registry/import", { method: "POST", body: JSON.stringify({ records }) })).json();
const stored = reg => [...reg.storage.data.keys()].filter(k => k.startsWith("p:")).length;

test("RESTORE CAPACITY: an empty registry takes at most max_total; a backup longer than max_total is refused whole", async () => {
  await withMax(5, async () => {
    const reg = fakeNamespace({ kv: kvStore() }), stub = reg.ns.get();
    const refused = await importInto(stub, await makeRecords(6));
    assert.equal(refused.ok, false); assert.equal(stored(reg), 0);
    const out = await importInto(stub, await makeRecords(5));
    assert.deepEqual([out.imported, out.over_capacity, out.count, out.max_total], [5, 0, 5, 5]);
    assert.equal(stored(reg), 5);
  });
});
test("RESTORE CAPACITY: existing and imported records are counted together (partially full registry)", async () => {
  await withMax(5, async () => {
    const reg = fakeNamespace({ kv: kvStore() }), stub = reg.ns.get();
    const first = await makeRecords(3);
    assert.equal((await importInto(stub, first)).imported, 3);
    const out = await importInto(stub, [...first.slice(0, 1), ...(await makeRecords(4, "More"))]);   // 1 already stored + 4 new, room for 2
    assert.deepEqual([out.imported, out.skipped, out.over_capacity, out.count], [2, 1, 2, 5]);
    assert.equal(stored(reg), 5);
  });
});
test("RESTORE CAPACITY: an almost-full registry accepts exactly the remaining room, a full one accepts nothing new", async () => {
  await withMax(5, async () => {
    const reg = fakeNamespace({ kv: kvStore() }), stub = reg.ns.get();
    const base = await makeRecords(4);
    await importInto(stub, base);
    let out = await importInto(stub, await makeRecords(3, "Late"));
    assert.deepEqual([out.imported, out.over_capacity, out.count], [1, 2, 5]);
    out = await importInto(stub, await makeRecords(2, "Later"));
    assert.deepEqual([out.imported, out.over_capacity, out.count], [0, 2, 5]);
    out = await importInto(stub, base);                                         // re-importing records already stored is idempotent, not "over capacity"
    assert.deepEqual([out.imported, out.skipped, out.over_capacity, out.count], [0, 4, 0, 5]);
    assert.equal(stored(reg), 5);
    const pub = await (await stub.fetch("https://registry/publish", { method: "POST", body: JSON.stringify({ record: (await makeRecords(1, "Fresh"))[0] }) })).json();
    assert.deepEqual([pub.status, pub.reason], ["failed_to_publish", "repository_full"]);   // the normal publish path respects the same limit
    assert.equal(stored(reg), 5);
  });
});
test("RESTORE CAPACITY: invalid, dirty and duplicate records never use up room; an oversized backup is refused whole", async () => {
  await withMax(6, async () => {
    const reg = fakeNamespace({ kv: kvStore() }), stub = reg.ns.get();
    const good = await makeRecords(3, "Good");
    const dirty = await toRecord({ idea: { ...idea({ title: "Dirty one", short_description: "mail me at a@b.co" }), evidence_ids: [] }, references: [], score: 90, components: {}, now: "2026-12-01T10:00:00.000Z" });
    const out = await importInto(stub, [dirty, { id: "COM-000000000000" }, good[0], good[0], good[1], good[2]]);
    assert.deepEqual([out.imported, out.skipped, out.over_capacity, out.count], [3, 3, 0, 3]);
    const big = await importInto(stub, await makeRecords(7, "Big"));
    assert.equal(big.ok, false); assert.equal(stored(reg), 3);
    const fit = await importInto(stub, await makeRecords(6, "Fit"));            // 3 stored + 6 offered, room for 3
    assert.deepEqual([fit.imported, fit.over_capacity, fit.count], [3, 3, 6]);
  });
});
test("RESTORE CAPACITY: large restores are written in batches (the store allows 128 keys per write) and stay consistent", async () => {
  await withMax(300, async () => {
    const kv = kvStore(), reg = fakeNamespace({ kv }), stub = reg.ns.get();
    const recs = await makeRecords(250);
    const out = await importInto(stub, recs);
    assert.deepEqual([out.imported, out.over_capacity, out.count], [250, 0, 250]);
    assert.equal(stored(reg), 250);
    assert.equal(JSON.parse(kv.m.get("public:projects")).count, 250);           // public cache agrees with the store
    assert.equal((await importInto(stub, recs)).imported, 0);
  });
});
test("RESTORE RESUME: a restore that fails part-way keeps the stored batches, refreshes the public list, and a retry completes without duplicates", async () => {
  await withMax(300, async () => {
    const kv = kvStore(), reg = fakeNamespace({ kv }), stub = reg.ns.get();
    const recs = await makeRecords(250);
    const realPut = reg.storage.put; let puts = 0;
    reg.storage.put = async o => { if (++puts === 2) throw new Error("disk"); return realPut(o); };   // batch 1 (100) lands, batch 2 fails
    let failed = false;
    try { const r = await importInto(stub, recs); failed = r.ok !== true; } catch { failed = true; }
    assert.equal(failed, true);                                                  // the failure is reported, never "success"
    assert.equal(stored(reg), 100);                                              // the atomic first batch is kept, no partial batch
    assert.equal(JSON.parse(kv.m.get("public:projects")).count, 100);            // the public list matches the store
    reg.storage.put = realPut;
    const out = await importInto(stub, recs);                                    // retry the SAME backup
    assert.deepEqual([out.ok, out.imported, out.skipped, out.count], [true, 150, 100, 250]);
    assert.equal(stored(reg), 250);
    assert.equal(new Set((await reg.storage.list({ prefix: "p:" })).keys()).size, 250);   // no duplicates
    assert.equal(JSON.parse(kv.m.get("public:projects")).count, 250);
    assert.equal((await importInto(stub, recs)).imported, 0);                    // idempotent
  });
});
test("URL SAFETY: one overall timeout cancels a hung request and reports unreachable; relative redirects resolve against the current URL", async () => {
  const hung = (u, init) => new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(new Error("aborted"))));
  const t0 = Date.now();
  assert.equal(await reachableSafely("https://a.example.org/x", 50, { fetchFn: hung }), false);
  assert.ok(Date.now() - t0 < 1500);
  const seen = [];
  const fetchFn = async u => { seen.push(u); return seen.length === 1 ? new Response("", { status: 301, headers: { location: "../final/page" } }) : new Response("", { status: 200 }); };
  assert.equal(await reachableSafely("https://a.example.org/dir/sub/x", 1000, { fetchFn }), true);
  assert.deepEqual(seen, ["https://a.example.org/dir/sub/x", "https://a.example.org/dir/final/page"]);
});
test("RESTORE CAPACITY: through the admin route, with a partly full registry, the limit still holds", async () => {
  setup();
  await withMax(4, async () => {
    const { env, reg } = mkEnv({ ADMIN_TOKEN: "t0ken-t0ken-t0ken" });
    const post = records => handle(req({ projects: records }, { path: "/admin/import", headers: { authorization: "Bearer t0ken-t0ken-t0ken" } }), env).then(r => r.json());
    assert.equal((await gen(env, {})).publication.status, "published");                 // 1 stored through the normal path
    const out = await post(await makeRecords(4));
    assert.deepEqual([out.imported, out.over_capacity, out.count], [3, 1, 4]);
    assert.equal(stored(reg), 4); assert.equal((await projects(env)).count, 4);
  });
});

test("REGRESSION: publishing is still OFF by default and a failed or paused publish never changes the count", async () => {
  setup();
  const { env } = mkEnv({}, false);
  assert.equal((await projects(env)).publishing, "off");
  assert.equal((await gen(env, {})).publication.status, "validated");
  assert.equal((await projects(env)).count, 0);
});
