// Privacy screening of public records and URL safety for outbound reference checks.
// Both are best-effort filters, not guarantees: see "Remaining limitations" in docs/COMMUNITY_PUBLISHING.md.

const PII = [
  ["email address", /[\w.+-]+@[\w-]+\.[\w.-]{2,}/],
  ["phone number", /(?:\+\d[\d\s().-]{8,}\d|(?<![\w.])\d{10}(?![\w.])|(?<![\w.])\d{3}[-. ]\d{3}[-. ]\d{4}(?![\w.]))/],
  ["credentials in a link", /https?:\/\/[^\s/@]+:[^\s/@]*@/],
  ["access key", /\b(?:AIza[0-9A-Za-z_-]{20,}|sk-[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/],
  ["token or key in a link", /[?&;](?:api[_-]?key|apikey|key|token|access[_-]?token|auth|authorization|password|passwd|pwd|secret|client[_-]?secret|sig|signature|session|sid)=[^&\s#]{6,}/i],
  ["bearer or JWT token", /\b(?:Bearer\s+[A-Za-z0-9._~+/=-]{16,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})/],
  ["private key block", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
];
/** Names the kinds of personal data or secrets found in the text, never the values. */
export const personalData = text => PII.filter(([, re]) => re.test(text)).map(([name]) => name);

/** Every string in a value: all values and all object keys, at any depth. */
export function allStrings(value, out = []) {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach(v => allStrings(v, out));
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) { out.push(k); allStrings(v, out); }
  return out;
}
/** Screens the complete public record (idea fields and all reference metadata, ids, dates), one string at a time so patterns cannot span fields. */
export const screenRecord = record => [...new Set(allStrings(record).flatMap(personalData))];

// ---- URL safety ----
const BLOCKED_SUFFIX = [".localhost", ".local", ".internal", ".lan", ".home", ".home.arpa", ".corp", ".intranet", ".private", ".localdomain", ".in-addr.arpa", ".ip6.arpa", ".onion"];
// public wildcard DNS names that resolve to whatever IP is written in them, including private ones
const BLOCKED_DOMAINS = ["nip.io", "sslip.io", "xip.io", "localtest.me", "lvh.me", "traefik.me", "localho.st"];

/** Returns { ok: true, url } for a public https URL, otherwise { ok: false, reason }. Makes no network request. */
export function safeUrl(input) {
  if (typeof input !== "string" || !input || input.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(input)) return { ok: false, reason: "invalid" };
  let u;
  try { u = new URL(input); } catch { return { ok: false, reason: "invalid" }; }
  if (u.protocol !== "https:") return { ok: false, reason: "not_https" };
  if (u.username || u.password) return { ok: false, reason: "credentials" };
  if (u.port) return { ok: false, reason: "port" };
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  // every IP literal is refused (the URL parser has already normalised decimal, octal and hex IPv4 forms into dotted form)
  if (!host || host.includes(":") || host.startsWith("[") || /^[\d.]+$/.test(host)) return { ok: false, reason: "ip_literal" };
  if (!host.includes(".") || host === "localhost") return { ok: false, reason: "internal_host" };
  if (BLOCKED_SUFFIX.some(s => host.endsWith(s)) || BLOCKED_DOMAINS.some(d => host === d || host.endsWith(`.${d}`))) return { ok: false, reason: "internal_host" };
  if (!/\.(?:[a-z][a-z0-9-]{1,62})$/.test(host)) return { ok: false, reason: "invalid" };
  return { ok: true, url: u };
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
/**
 * True if the URL answers 2xx. The first URL and EVERY redirect destination pass safeUrl() before any request is sent to it;
 * redirects are followed by hand (at most `maxHops`). One overall timeout.
 */
export async function reachableSafely(url, ms, { maxHops = 3, fetchFn = (...a) => fetch(...a) } = {}) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), ms);
  const ask = (target, method) => fetchFn(target, { method, redirect: "manual", signal: ctl.signal, headers: { "User-Agent": "ResearchPilot-Generator" } });
  try {
    let current = url;
    for (let hop = 0; hop <= maxHops; hop++) {
      const check = safeUrl(current);
      if (!check.ok) return false;
      let r = await ask(check.url.href, "HEAD");
      if (r.status === 405 || r.status === 501) r = await ask(check.url.href, "GET");
      try { await r.body?.cancel?.(); } catch { /* ignore */ }
      if (REDIRECTS.has(r.status)) {
        const loc = r.headers.get("location");
        if (!loc) return false;
        try { current = new URL(loc, check.url).href; } catch { return false; }
        continue;
      }
      return r.status >= 200 && r.status < 300;
    }
    return false;   // too many redirects
  } catch { return false; } finally { clearTimeout(timer); }
}
