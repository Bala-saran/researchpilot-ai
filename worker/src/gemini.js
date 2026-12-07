export class GenError extends Error {
  constructor(code, status, message) { super(message); this.code = code; this.status = status; }
}

/** Google's machine-readable error identifiers only (e.g. INVALID_ARGUMENT, API_KEY_INVALID, FAILED_PRECONDITION). The free-text message is never kept: it can quote request details. */
export async function upstreamReason(response) {
  try {
    const e = (await response.json())?.error || {};
    const ids = [e.status, ...(Array.isArray(e.details) ? e.details.map(d => d?.reason) : [])];
    return [...new Set(ids.filter(x => typeof x === "string").map(x => x.replace(/[^A-Z0-9_]/g, "").slice(0, 48)).filter(Boolean))].slice(0, 3).join(",");
  } catch { return ""; }
}

/** Exactly one Gemini REST call per generation, with a timeout and NO automatic retry (a retry would silently double the quota used). Error text never includes the response body or the key. */
export async function callGemini({ key, model, system, prompt, schema, maxTokens, timeoutMs }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const body = JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: { responseMimeType: "application/json", responseJsonSchema: schema, maxOutputTokens: maxTokens } });
  let attempts = 0;
  for (;;) {
    attempts++;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    let response;
    try {
      response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": key }, body, signal: ctl.signal });
    } catch (e) {
      if (e && e.name === "AbortError") throw Object.assign(new GenError("timeout", 504, "The AI service took too long to answer."), { attempts });
      throw Object.assign(new GenError("upstream_error", 502, "The AI service could not be reached."), { attempts });
    } finally { clearTimeout(timer); }
    if (response.status === 429) throw Object.assign(new GenError("upstream_quota", 503, "The AI service has reached its limit for now."), { attempts });
    if (response.status >= 500) throw Object.assign(new GenError("upstream_error", 502, "The AI service is having problems."), { attempts });
    if (!response.ok) throw Object.assign(new GenError("upstream_rejected", 502, "The AI service rejected the request."),
      { attempts, upstream: { http: response.status, reason: await upstreamReason(response) } });
    let data;
    try { data = await response.json(); } catch { throw Object.assign(new GenError("invalid_output", 502, "The AI service returned an unreadable answer."), { attempts }); }
    const candidate = data?.candidates?.[0];
    const text = (candidate?.content?.parts || []).map(p => p.text || "").join("");
    if (!text || candidate?.finishReason === "MAX_TOKENS") throw Object.assign(new GenError("invalid_output", 502, "The AI service returned an incomplete answer."), { attempts });
    return { text, attempts, inputTokens: Number(data?.usageMetadata?.promptTokenCount) || 0, outputTokens: Number(data?.usageMetadata?.candidatesTokenCount) || 0 };
  }
}
