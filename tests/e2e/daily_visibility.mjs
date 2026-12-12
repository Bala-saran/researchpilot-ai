// Browser E2E: a daily AI-generated project (already built into the static site) is visible to every visitor in the Project Explorer,
// together with one community project served by a MOCKED Worker. No network. Usage:
//   node tests/e2e/daily_visibility.mjs <built-site-dir> <daily-idea-id> <daily-title> <community-record.json>
// Exit codes: 0 all checks passed, 1 a check failed, 77 Playwright/Chromium not installed (skipped, NOT passed).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { execSync } from "node:child_process";

const [siteArg, dailyId, dailyTitle, communityFile] = process.argv.slice(2);
const site = path.resolve(siteArg || "");
if (!dailyId || !dailyTitle || !fs.existsSync(path.join(site, "index.html"))) { console.error("usage: daily_visibility.mjs <site> <id> <title> <community.json>"); process.exit(2); }
let chromium;
try { ({ chromium } = createRequire(import.meta.url)("playwright")); }
catch { try { ({ chromium } = createRequire(import.meta.url)(path.join(execSync("npm root -g").toString().trim(), "playwright"))); } catch { console.log("SKIPPED: Playwright is not installed"); process.exit(77); } }

const cfg = JSON.parse(fs.readFileSync(path.join(site, "data/generator/config.json"), "utf8"));
const W = cfg.endpoint.replace(/\/generate$/, "");
const community = communityFile && fs.existsSync(communityFile) ? JSON.parse(fs.readFileSync(communityFile, "utf8")) : null;
const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml" };
const server = http.createServer((q, r) => { let p = path.join(site, decodeURIComponent(q.url.split("?")[0])); if (q.url.endsWith("/")) p = path.join(p, "index.html");
  fs.readFile(p, (e, b) => { if (e) { r.statusCode = 404; return r.end(); } r.setHeader("content-type", mime[path.extname(p)] || "application/octet-stream"); r.end(b); }); });
await new Promise(res => server.listen(0, "127.0.0.1", res));
const base = `http://127.0.0.1:${server.address().port}/`;

const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  [" + detail + "]" : ""}`); };
const stat = (t, label) => { const m = t.match(new RegExp(`${label}\\s*\\n?\\s*(\\d+)`)); return m ? Number(m[1]) : null; };

const browser = await chromium.launch();
const visit = async (mockWorker = true) => {
  const page = await browser.newPage(), errors = [];
  page.on("pageerror", e => errors.push(String(e))); page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
  await page.route(`${W}/**`, route => {
    if (!mockWorker || !community) return route.abort();
    return route.fulfill({ status: 200, headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
      body: JSON.stringify({ ok: true, available: true, publishing: "on", count: 1, projects: [community] }) });
  });
  page.errors = errors; return page;
};
const text = page => page.locator("body").innerText();
try {
  const ideas = JSON.parse(fs.readFileSync(path.join(site, "data/ideas/ideas.json"), "utf8"));
  const daily = ideas.filter(i => i.origin === "ai-generated");
  check("static ideas.json holds the daily project and all 30 curated ones", daily.some(i => i.id === dailyId) && ideas.filter(i => i.origin === "curated").length === 30);

  // a first-time visitor, nothing cached, no sign-in
  const page = await visit();
  await page.goto(base + "#/finder"); await page.reload(); await page.waitForSelector(".stats");
  let t = await text(page);
  const expectedTotal = 30 + daily.length + (community ? 1 : 0);
  check(`dashboard: Total accepted projects = ${expectedTotal}`, stat(t, "Total accepted projects") === expectedTotal, `got ${stat(t, "Total accepted projects")}`);
  check("dashboard: Curated = 30", stat(t, "Curated") === 30);
  check(`dashboard: Daily research = ${daily.length}`, stat(t, "Daily research") === daily.length);
  check("dashboard: Community generated = 1", !community || stat(t, "Community generated") === 1);
  check("dashboard: the new daily project is in 'Latest additions'", t.includes(dailyTitle));

  await page.goto(base + "#/finder/browse"); await page.waitForSelector(".result-count"); t = await text(page);
  check(`Project Explorer lists ${expectedTotal} projects`, new RegExp(`${expectedTotal} projects`).test(t));
  await page.fill(".finder-bar input[name=q]", dailyTitle.split(" ").slice(0, 3).join(" ")); t = await text(page);
  check("Project Explorer: search finds the daily project, labelled AI-discovered", t.includes(dailyTitle) && t.includes("AI-discovered"));
  await page.fill(".finder-bar input[name=q]", "");
  await page.selectOption(".finder-bar select[name=origin]", "AI-discovered"); t = await text(page);
  check(`Project Explorer: Source = AI-discovered shows exactly ${daily.length} (the daily project, not the community one)`, new RegExp(`${daily.length} projects?\\b`).test(t) && t.includes(dailyTitle) && !t.includes("Community generated"));
  await page.selectOption(".finder-bar select[name=origin]", "Curated"); t = await text(page);
  check("Project Explorer: Source = Curated shows 30 and none of the new projects", /30 projects/.test(t) && !t.includes(dailyTitle));
  if (community) { await page.selectOption(".finder-bar select[name=origin]", "Community"); t = await text(page);
    check("Project Explorer: Source = Community shows the community project only", /1 project\b/.test(t) && t.includes("Community generated") && !t.includes(dailyTitle)); }
  await page.selectOption(".finder-bar select[name=origin]", ""); await page.selectOption(".finder-bar select[name=sort]", "recent"); t = await text(page);
  check("Project Explorer: sorted by newest, the daily project is on the first page", t.includes(dailyTitle));

  // a second, independent visitor opens the project page directly
  const other = await visit(false);
  await other.goto(base + `#/idea/${dailyId}`); await other.reload(); await other.waitForSelector("h1"); t = await text(other);
  check("a different visitor opens the daily project's detail page", t.includes(dailyTitle) && /AI-discovered|automatically after validation/i.test(t));
  check("detail page shows its sources with https links", (await other.locator("a[href^='https://']").count()) > 0);
  check("detail page states it was not manually reviewed", /not manually reviewed|Human validation required|not a verified claim/i.test(t));
  await other.goto(base + "#/finder"); await other.reload(); await other.waitForSelector(".stats"); t = await text(other);
  check("Worker unreachable: the daily project and the 30 curated projects are still shown", stat(t, "Daily research") === daily.length && stat(t, "Curated") === 30 && t.includes("could not be loaded"));
  const unexpected = [...page.errors, ...other.errors.filter(e => !/ERR_FAILED/.test(e))];   // the aborted Worker request on the second page is deliberate
  check("no unexpected console or page errors", unexpected.length === 0, JSON.stringify(unexpected));
} catch (e) { check("test run completed without an exception", false, String(e).slice(0, 300)); }
await browser.close(); server.close();
const failed = results.filter(x => !x).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
