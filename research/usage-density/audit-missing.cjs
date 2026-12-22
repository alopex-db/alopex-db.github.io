// Reproduce missing-input counts for the same 14 completed UTC days used by
// stratified comparisons. Categories are mutually exclusive per observation.
const fs = require("fs"), path = require("path");
const core = require("../../docs/assets/javascripts/flow-live-core.js");
const [dir, today] = process.argv.slice(2);
if (!dir || !/^\d{4}-\d{2}-\d{2}$/.test(today || "")) {
  console.error("Usage: node audit-missing.cjs SNAPSHOT_DIRECTORY YYYY-MM-DD"); process.exit(2);
}
const streams = {};
for (const name of ["prs","ci","reviews","routing","interventions","dependencies","resources","local","owners","lifecycle","tokens"]) {
  const file = path.join(dir, core.filename(name));
  if (fs.existsSync(file)) streams[name] = JSON.parse(fs.readFileSync(file,"utf8").replace(/^\uFEFF/,""));
}
const context = core.join(streams, today + "T12:00:00Z");
const start = core.day(today,-14), end = core.day(today,-1);
const counts = {};
function count(metric, reason) {
  const row = counts[metric] ??= {};
  row[reason] = (row[reason] || 0) + 1;
}
for (const p of Object.values(context.prs ?? {})) {
  const date = p.merged?.slice(0,10);
  if (!date || date < start || date > end) continue;
  const duration = (Date.parse(p.merged) - Date.parse(p.created)) / 3600000;
  count("merge", !Number.isFinite(duration) || duration < 0 ? "invalid_duration" :
    !Number.isInteger(p.change_size?.additions) || !Number.isInteger(p.change_size?.deletions)
      ? "missing_change_size" : "usable");
}
for (const r of Object.values(context.runs ?? {})) {
  const date = r.created?.slice(0,10);
  if (!date || date < start || date > end) continue;
  const common = r.status !== "completed" ? "incomplete" :
    !["product","process"].includes(r.scope) ? "unknown_scope" : null;
  count("effort", common || (core.valid(r.facts?.job_minutes) ? "usable" : "missing_job_minutes"));
  count("failure", common || (["success","failure","timed_out","startup_failure"].includes(r.conclusion)
    ? "usable" : "non_decisive_conclusion"));
  if (common) count("wait_runs", common);
  else if (!r.facts?.wait_by_os) count("wait_runs", "missing_wait_by_os");
  else {
    const values = Object.values(r.facts.wait_by_os);
    count("wait_runs", values.some(v => v.values?.length) ? "has_observations" : "no_observations");
  }
}
console.log(JSON.stringify({start,end,source_attempts:Object.fromEntries(Object.entries(streams)
  .map(([k,v]) => [k,v.attempted_at ?? null])), counts,
  note:"Run-level audit; wait observations may be missing within otherwise observed runs. No previous snapshot is implied."},null,2));
