// Finds out WHY Gemini answers 4xx for the generator, using the exact payload the Worker sends.
//   Windows PowerShell:  $env:GEMINI_API_KEY = Read-Host "key"   (or set it in your environment)   then:  node worker/diagnose-gemini.mjs
//   macOS/Linux:         read -rs GEMINI_API_KEY && export GEMINI_API_KEY && node worker/diagnose-gemini.mjs
// Prints only HTTP status codes and Google's error identifiers. The key is read from the environment and never printed or stored.
// Makes 1 GET and 5 tiny POST requests (about 20 to 300 output tokens each).
import CFG from "./src/generated/config.js";
import { forGemini, stripKeywords } from "./src/validate.js";
import { upstreamReason } from "./src/gemini.js";
import { SYSTEM } from "./src/prompts.js";

const key = process.env.GEMINI_API_KEY || "";
if (!key) { console.error("Set GEMINI_API_KEY in the environment first (it is not printed)."); process.exit(2); }
const model = process.env.GEMINI_MODEL || CFG.defaultModel;
const base = (process.env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com/v1beta").replace(/\/$/, "");
const headers = { "content-type": "application/json", "x-goog-api-key": key };

const strip = stripKeywords;
const full = forGemini(CFG.schema);
const noRange = strip(full, new Set(["minimum", "maximum"]));
const noLimits = strip(full, new Set(["minimum", "maximum", "minItems", "maxItems", "additionalProperties", "enum"]));
const body = (schema, text = "Propose one student project about crop disease detection. Be brief.") => JSON.stringify({
  systemInstruction: { parts: [{ text: SYSTEM }] }, contents: [{ role: "user", parts: [{ text }] }],
  generationConfig: schema ? { responseMimeType: "application/json", responseJsonSchema: schema, maxOutputTokens: 300 } : { maxOutputTokens: 20 } });

const rows = [];
async function probe(name, method, url, payload) {
  let line;
  try {
    const r = await fetch(url, { method, headers, body: payload });
    line = r.ok ? { http: r.status, result: "OK" } : { http: r.status, result: "REJECTED", reason: await upstreamReason(r) || "(no identifier in body)" };
  } catch (e) { line = { http: 0, result: "NETWORK ERROR", reason: String(e?.name || "error") }; }
  rows.push({ probe: name, ...line });
}
await probe("1 model exists for this key (GET)", "GET", `${base}/models/${encodeURIComponent(model)}`);
await probe("2 plain text request", "POST", `${base}/models/${encodeURIComponent(model)}:generateContent`, body(null, "Reply with the word OK."));
await probe("3 Worker payload (full schema)", "POST", `${base}/models/${encodeURIComponent(model)}:generateContent`, body(full));
await probe("4 schema without minimum/maximum", "POST", `${base}/models/${encodeURIComponent(model)}:generateContent`, body(noRange));
await probe("5 schema without any limits/enum", "POST", `${base}/models/${encodeURIComponent(model)}:generateContent`, body(noLimits));
console.log(`model: ${model}\n`);
console.table(rows);
const [get, plain, workerPayload, noMinMax, bare] = rows.map(r => r.result === "OK");
console.log("\nReading the table:");
if (!plain) console.log(get ? "- Probe 2 fails: key/project/billing/region problem for this model (see the identifiers: API_KEY_INVALID = bad key; FAILED_PRECONDITION = free tier or billing not available; PERMISSION_DENIED = key restrictions or API not enabled)." : "- Probes 1 and 2 fail: the key or the model name is the problem, not the schema.");
else if (workerPayload) console.log("- Everything works from here: the key, model and schema are accepted. Then the problem is the deployed Worker secret (re-run the deploy workflow) or something that differs in production.");
else if (noMinMax) console.log("- The schema is rejected only because of minimum/maximum: drop them in worker/src/validate.js forGemini (the full schema still validates replies).");
else if (bare) console.log("- The schema is rejected because of limits/enum/additionalProperties: send the simplified schema; local validation still enforces the full one.");
else console.log("- Plain text works but every structured request fails: structured output (responseJsonSchema) is not accepted for this model or key.");
