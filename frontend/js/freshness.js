/* Research update status: "checked" and "published" are different things and are never merged. Times are shown in IST. */
"use strict";
const Freshness = (() => {
  const IST = { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" };
  const when = iso => iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso).toLocaleString("en-IN", IST) + " IST" : "Not yet";
  const day = iso => iso ? new Date(iso + (iso.length === 10 ? "T00:00:00Z" : "")).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium" }) : "Not available";
  /* state: awaiting | failed | stale | current | quiet (checked fine, nothing new). Staleness is judged by the viewer's clock. */
  function assess(f, now = Date.now()) {
    if (!f || !f.state) return { tone: "warn", state: "unknown", headline: "Update status is not available" };
    if (!f.last_checked) return { tone: "warn", state: "awaiting", headline: f.state === "failed" ? "The first research check did not complete" : "Awaiting the first research update" };
    const hours = (now - Date.parse(f.last_checked)) / 36e5;
    if (f.state === "failed") return { tone: "warn", state: "failed", headline: `The latest research check failed. Showing the last successful update (${when(f.last_checked)})` };
    if (hours > (f.stale_after_hours || 36)) return { tone: "warn", state: "stale", headline: `Research has not been refreshed since ${when(f.last_checked)}` };
    if (f.last_run && f.last_run.nothing_new) return { tone: "good", state: "quiet", headline: `Sources checked ${when(f.last_checked)}. No qualifying new research was found` };
    return { tone: "good", state: "current", headline: `Research checked ${when(f.last_checked)}` };
  }
  function line(f, now) {
    const a = assess(f, now);
    return a.state === "current" || a.state === "quiet"
      ? `Checked ${when(f.last_checked)} · Last published ${f.last_published ? when(f.last_published) : "no new content yet"}` : a.headline;
  }
  function rows(f) {
    const r = f.last_run || {};
    return [["Last successful check", when(f.last_checked)], ["Last published", f.last_published ? when(f.last_published) : "No new content published yet"],
      ["Newest source publication date", day(f.latest_source_date)], ["New research items (latest run)", String(r.new_research_items ?? 0)],
      ["Project updates", String(r.project_updates ?? 0)], ["New proposals accepted", String(r.proposals_accepted ?? 0)],
      ["Sources checked", String(r.sources_checked ?? 0)], ["Site built", when(f.site_built_at)]];
  }
  function panel(f, now) {
    const a = assess(f, now);
    if (!f) return h("div", { class: "notice" }, a.headline);
    const unavailable = (f.last_run && f.last_run.sources_unavailable) || [];
    return h("section", { class: "card", "data-freshness": a.state }, h("h2", {}, "Daily research update"),
      h("p", { class: a.tone === "warn" ? "notice" : "muted" }, a.headline),
      h("dl", { class: "facts" }, ...rows(f).flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)])),
      unavailable.length ? h("p", { class: "muted" }, `Not reachable in the latest run: ${unavailable.join(", ")}. Other sources were used.`) : null,
      h("p", { class: "muted" }, "Updated daily; GitHub may start scheduled runs hours late. “Checked” means the sources were reached; “published” moves only when new content went live."));
  }
  return { when, assess, line, panel, rows };
})();
if (typeof module !== "undefined") module.exports = Freshness;
