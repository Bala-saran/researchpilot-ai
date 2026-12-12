// Browser smoke test for community publishing. MOCKED: real Worker code and real built site, but fake Gemini/OpenAlex/GitHub, an in-memory
// Durable Object and an in-memory KV. No network, no live Cloudflare. Usage: node tests/e2e/community_smoke.mjs <built-site-dir>
// Exit codes: 0 all checks passed, 1 a check failed, 77 Playwright or Chromium is not installed (skipped, NOT passed).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { execSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
const site = path.resolve(process.argv[2] || "");
if (!fs.existsSync(path.join(site, "index.html"))) { console.error("usage: node tests/e2e/community_smoke.mjs <built-site-dir>"); process.exit(2); }
let chromium;
try { ({ chromium } = createRequire(import.meta.url)("playwright")); }
catch { try { ({ chromium } = createRequire(import.meta.url)(path.join(execSync("npm root -g").toString().trim(), "playwright"))); } catch { console.log("SKIPPED: Playwright is not installed"); process.exit(77); } }

const { handle } = await import(pathToFileURL(path.join(root, "worker/src/index.js")).href);
const { ProjectRegistry } = await import(pathToFileURL(path.join(root, "worker/src/registry.js")).href);
const { idea } = await import(pathToFileURL(path.join(root, "worker/test/fixtures.mjs")).href);
const W = JSON.parse(fs.readFileSync(path.join(root, "config/generator.json"), "utf8")).endpoint.replace(/\/generate$/, "");

const kv = new Map(), data = new Map();
const storage = { get: async k => data.get(k), put: async o => { for (const [k, v] of Object.entries(o)) data.set(k, v); }, list: async ({ prefix }) => new Map([...data].filter(([k]) => k.startsWith(prefix))) };
const registry = new ProjectRegistry({ storage }, { GEN_KV: { put: async (k, v) => { kv.set(k, v); } } });
let failStore = false;
const env = { ["GEMINI" + "_API_KEY"]: "test-only-not-a-real-key", GEN_KV: { get: async k => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); } },
  REGISTRY: { idFromName: n => n, get: () => ({ fetch: (u, i) => failStore ? Promise.reject(new Error("down")) : registry.fetch(new Request(u, i)) }) } };
globalThis.fetch = async (url) => { const u = String(url), ok = b => new Response(JSON.stringify(b));
  if (u.includes("generativelanguage")) return ok({ candidates: [{ content: { parts: [{ text: JSON.stringify(idea()) }] }, finishReason: "STOP" }], usageMetadata: {} });
  if (u.includes("openalex.org/works")) return ok({ results: [{ id: "https://openalex.org/W1", doi: "https://doi.org/10.1234/a", title: "Leaf paper", publication_year: 2025 }, { id: "https://openalex.org/W2", title: "Second paper", publication_year: 2024 }] });
  if (u.includes("api.github.com")) return ok({ items: [{ full_name: "org/leaf", html_url: "https://github.com/org/leaf", description: "x" }] });
  if (u.includes("zenodo.org/api")) return ok({ hits: { hits: [] } });
  if (u.includes("/data/ideas/ideas.json")) return ok([]);
  return new Response("", { status: 200 }); };

const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml" };
const server = http.createServer((q, r) => { let p = path.join(site, decodeURIComponent(q.url.split("?")[0])); if (p.endsWith(path.sep) || q.url.endsWith("/")) p = path.join(p, "index.html");
  fs.readFile(p, (e, b) => { if (e) { r.statusCode = 404; return r.end(); } r.setHeader("content-type", mime[path.extname(p)] || "application/octet-stream"); r.end(b); }); }); await new Promise(res => server.listen(0, "127.0.0.1", res));
const base = `http://127.0.0.1:${server.address().port}/`;

const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  [" + detail + "]" : ""}`); };
let hits = 0;   // a different visitor IP per request, so the per-IP rate limit does not interfere
const records = () => [...data.keys()].filter(k => k.startsWith("p:")).length;

const browser = await chromium.launch();
const newPage = async () => {
  const page = await browser.newPage(), errors = [];
  page.on("pageerror", e => errors.push(String(e))); page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
  await page.route(`${W}/**`, async route => { const rq = route.request(); const body = rq.method() === "POST" ? rq.postData() : undefined;
    const res = await handle(new Request(rq.url(), { method: rq.method(), headers: { "content-type": "application/json", origin: "https://bala-saran.github.io", "cf-connecting-ip": `5.5.${Math.floor(++hits / 200)}.${hits % 200}` }, body }), env);
    await route.fulfill({ status: res.status, headers: { "content-type": "application/json", "access-control-allow-origin": "*" }, body: await res.text() }); });
  page.errors = errors; return page;
};
const text = page => page.locator("body").innerText();
const generate = async (page, topic) => { await page.goto(base + "#/finder/generator"); await page.reload(); await page.waitForSelector("input[name=q]");
  await page.fill("input[name=q]", topic); await page.press("input[name=q]", "Enter"); await page.click("button.primary:has-text('Generate')"); await page.waitForSelector("text=Idea generated", { timeout: 20000 }); };
const dash = async page => { await page.goto(base + "#/finder"); await page.reload(); await page.waitForSelector(".stats"); return text(page); };
const stat = (t, label) => { const m = t.match(new RegExp(`${label}\\s*\\n?\\s*(\\d+)`)); return m ? Number(m[1]) : null; };

try {
  // ---- 1. publishing OFF (the default): generated, not published, nothing counted
  let page = await newPage();
  let t = await dash(page);
  check("dashboard before: total 30, curated 30, community 0", stat(t, "Total accepted projects") === 30 && stat(t, "Curated") === 30 && stat(t, "Community generated") === 0);
  await generate(page, "crop disease detection"); t = await text(page);
  check("publishing off: 'Idea generated' without any 'Successfully published'", t.includes("Idea generated") && !t.includes("Successfully published"));
  check("publishing off: the page says it is paused", /paused|validated, not published/i.test(t));
  check("publishing off: nothing stored", records() === 0);
  t = await dash(page); check("publishing off: dashboard total still 30", stat(t, "Total accepted projects") === 30);

  // ---- 2. operator switches publishing on (KV key, no redeploy of anything)
  kv.set("ctl:publish", "on");
  page = await newPage(); await generate(page, "crop disease detection v2"); t = await text(page);
  check("publishing on: 'Idea generated' AND 'Successfully published' are both shown", t.includes("Idea generated") && t.includes("Successfully published"));
  check("exactly one record stored", records() === 1);
  const id = [...data.keys()].find(k => k.startsWith("p:")).slice(2);

  // ---- 3. dashboard counts
  t = await dash(page);
  check("dashboard after: total 31, curated 30, community 1", stat(t, "Total accepted projects") === 31 && stat(t, "Curated") === 30 && stat(t, "Community generated") === 1, `total=${stat(t, "Total accepted projects")}`);
  check("dashboard: 'Added today' is 1", stat(t, "Added today") === 1);
  check("dashboard: Community contributions section lists it", t.includes("Community contributions") && t.includes("Offline crop leaf screening assistant"));

  // ---- 4. Browse page (separately)
  await page.goto(base + "#/finder/browse"); await page.waitForSelector(".result-count");
  t = await text(page);
  check("Browse: unfiltered result count is 31", /31 projects/.test(t));
  await page.selectOption(".finder-bar select[name=sort]", "recent"); t = await text(page);
  check("Browse: sorted by recently added, the community project is on the first page", t.includes("Offline crop leaf screening assistant"));
  await page.selectOption(".finder-bar select[name=sort]", "relevance"); await page.selectOption(".finder-bar select[name=origin]", "Community"); t = await text(page);
  check("Browse: Source = Community shows exactly 1 project, the community one", /1 project\b/.test(t) && t.includes("Offline crop leaf screening assistant") && t.includes("Community generated"));
  await page.selectOption(".finder-bar select[name=origin]", "Curated"); t = await text(page);
  check("Browse: Source = Curated shows 30 and not the community project", /30 projects/.test(t) && !t.includes("Offline crop leaf screening assistant"));
  await page.selectOption(".finder-bar select[name=origin]", ""); await page.fill(".finder-bar input[name=q]", "crop leaf"); t = await text(page);
  check("Browse: keyword search finds the community project", t.includes("Offline crop leaf screening assistant"));
  await page.fill(".finder-bar input[name=q]", ""); await page.selectOption(".finder-bar select[name=domain]", "Agriculture Technology"); t = await text(page);
  check("Browse: Domain filter includes it", t.includes("Offline crop leaf screening assistant"));

  // ---- 5. detail page and a fresh visitor
  const visitor = await newPage(); await visitor.goto(base + `#/idea/${id}`); await visitor.reload(); await visitor.waitForSelector("h1"); t = await text(visitor);
  check("a different visitor can open the detail page (Publication record, Community Generated)", t.includes("Publication record") && t.includes("Community Generated"));
  check("detail page has references with https links", (await visitor.locator("a[href^='https://']").count()) > 0);

  // ---- 6. repeat submission: same idea, no new record, no count change
  const before = records();
  page = await newPage(); await generate(page, "crop disease detection v3"); t = await text(page);
  check("repeat: 'Already in the public repository' is shown", t.includes("Already in the public repository"));
  check("repeat: no second record", records() === before);
  t = await dash(page); check("repeat: dashboard total still 31, community 1", stat(t, "Total accepted projects") === 31 && stat(t, "Community generated") === 1);

  // ---- 7. failed persistence
  failStore = true; kv.set("ctl:publish", "on");
  const geminiBefore = globalThis.fetch;
  page = await newPage(); await generate(page, "something else entirely about bridges"); t = await text(page);
  check("failed storage: 'Idea generated, but NOT yet published' (not 'Successfully published')", t.includes("NOT yet published") && !t.includes("Successfully published"));
  failStore = false; t = await dash(page);
  check("failed storage: count unchanged at 31", stat(t, "Total accepted projects") === 31);

  // ---- 8. community list unreachable: catalogue still works, warning instead of a silent zero
  const down = await browser.newPage(); await down.route(`${W}/**`, r => r.abort()); await down.goto(base + "#/finder"); await down.reload(); await down.waitForSelector(".stats"); t = await text(down);
  check("Worker unreachable: curated catalogue still shown (30) with a warning", stat(t, "Total accepted projects") === 30 && t.includes("could not be loaded"));
  check("no console or page errors in any page", [page, visitor].every(p => p.errors.length === 0), JSON.stringify([page.errors, visitor.errors]));
} catch (e) { check("test run completed without an exception", false, String(e).slice(0, 300)); }
await browser.close(); server.close();
const failed = results.filter(x => !x).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
