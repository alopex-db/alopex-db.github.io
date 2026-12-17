const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../docs/assets/javascripts/flow-live-core.js");

const today = "2026-12-17";
function sample() {
  const prs = {}, runs = {};
  for (let i = 1; i <= 40; i++) {
    const d = core.day(today, -i);
    prs[i] = { number: i, created: d + "T00:00:00Z", merged: d + "T03:00:00Z" };
    runs[i] = { id: i, created: d + "T00:00:00Z", status: "completed", conclusion: "success",
      event: "pull_request", scope: "product", facts: { minutes: 60, job_minutes: 40, wait: [2, 4], wait_unknown: 0 } };
  }
  return core.join({ prs: { data: { prs, issues: {}, complete: { prs: true, issues: true }, through: today } },
    ci: { data: { runs, complete: true, through: today } } }, today + "T01:00:00Z");
}

test("validates envelopes and UTC boundaries", () => {
  assert.equal(core.day("2026-12-01", -1), "2026-11-30");
  assert.equal(core.day("2024-03-01", -1), "2024-02-29");
  assert.equal(core.envelope({ schema: "flow-live-v1", stream: "ci", status: "ok", data: {} }, "ci"), true);
  assert.equal(core.envelope({ schema: "flow-live-v1", stream: "prs", status: "ok", data: {} }, "ci"), false);
});
test("pools samples, keeps adjacent windows and excludes today", () => {
  const ctx = sample();
  assert.deepEqual(core.windowValue("merge", ctx, "2026-12-10", "2026-12-16"),
    { value: 3, upper: 3, n: 7, eligible: 7, covered: 7, complete: true });
  assert.deepEqual(core.windowValue("wait", ctx, "2026-12-10", "2026-12-16"),
    { value: 3, upper: 4, n: 14, eligible: 7, covered: 7, complete: true });
  assert.equal(core.windowValue("effort", ctx, "2026-12-10", "2026-12-16").value, 1);
  assert.equal(core.windowValue("failure", ctx, "2026-12-10", "2026-12-16").value, 0);
  assert.equal(core.windowValue("merge", ctx, "2026-12-17", "2026-12-17").value, null);
});
test("gaps, missing facts and stale data never become zero", () => {
  const ctx = sample();
  ctx.runs[1].facts = null;
  const partial = core.windowValue("effort", ctx, "2026-12-10", "2026-12-16");
  assert.equal(partial.value, 1);
  assert.equal(partial.complete, false);
  assert.equal(partial.covered, 6);
  ctx.runs[1].status = "in_progress";
  assert.equal(core.windowValue("failure", ctx, "2026-12-10", "2026-12-16").complete, false);
  ctx.through.prs = "2026-12-15T00:00:00Z";
  assert.equal(core.windowValue("merge", ctx, "2026-12-10", "2026-12-16").value, null);
});
test("daily change and acceleration use consecutive rolling values", () => {
  const ctx = sample();
  ctx.runs[1].facts.minutes = 120;
  const { rows } = core.series("effort", ctx, today);
  const last = rows.at(-1);
  assert.equal(last.value, 8 / 7);
  assert.ok(Math.abs(last.delta + 1 / 7) < 1e-9);
  assert.ok(Math.abs(last.accel + 1 / 7) < 1e-9);
  ctx.runs[1].facts = null;
  assert.equal(core.series("effort", ctx, today).last.delta, null);
});
test("CI targets exclude unclassified runs and use measured job minutes", () => {
  const ctx = sample();
  const target = core.ciTarget(ctx.runs, "2026-12-16", true);
  assert.equal(target.n, 20);
  assert.equal(target.cost, 40);
  assert.equal(target.verified, false);
  Object.values(ctx.runs).forEach(r => { r.facts.wall = 20; });
  assert.equal(core.ciTarget(ctx.runs, "2026-12-16", true).verified, true);
  ctx.runs[1].scope = "unknown";
  assert.equal(core.ciTarget(ctx.runs, "2026-12-16", true).verified, false);
});
test("links reviews and PR metadata without matching ambiguous SHAs", () => {
  const joined = core.join({ prs: { data: { prs: { 1: { number: 1, head: "abc" },
    2: { number: 2, head: "abc" } } } }, ci: { data: { runs: { 8: { sha: "abc" } } } },
    reviews: { data: { reviews: { 1: { state: "requested_first" } } } } }, today);
  assert.equal(joined.runs[8].pr, null);
  assert.equal(joined.prs[1].review.state, "requested_first");
});
