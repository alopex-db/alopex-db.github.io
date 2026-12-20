const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../docs/assets/javascripts/flow-live-core.js");

test("historical observations merge with live runs without counting twice", () => {
  const history = { schema: "flow-issue-history-v1", records: [
    { kind: "product-jobs", run: 1, attempt: 1, date: "2026-01-01", value: 10, method: "github-actions-v1" },
    { kind: "product-jobs", run: 1, attempt: 2, date: "2026-01-01", value: 15, method: "github-actions-v1" },
    { kind: "product-jobs", run: 2, attempt: 1, date: "2026-01-02", value: 20, method: "github-actions-v1" },
    { kind: "product-jobs", run: 3, attempt: 1, date: "2026-01-03", value: 30, method: "unknown" }
  ] };
  const context = { runs: { a: { id: 1, event: "pull_request", scope: "product", status: "completed",
    created: "2026-01-01", facts: { job_minutes: 16 } } } };
  assert.deepEqual(core.issueSeries("product-jobs", context, {}, history)[0].points.map(p => p.value), [16, 20]);
});

test("public performance history remains visible when live evidence is unavailable", () => {
  const history = { schema: "flow-issue-history-v1", performance: [
    { run: "42-1", date: "2026-01-01", metrics: { scan_overhead_ms: 2 } }
  ] };
  const live = { interventions: { data: { issue_evidence: { performance: { records: [
    { run: "42-1", date: "2026-01-01", metrics: { scan_overhead_ms: 3 } }
  ] } } } } };
  assert.deepEqual(core.issueSeries("scan", {}, {}, history)[0].points.map(p => p.value), [2]);
  assert.deepEqual(core.issueSeries("scan", {}, live, history)[0].points.map(p => p.value), [3]);
});

test("historical routing rates use unique runs per day", () => {
  const history = { schema: "flow-issue-history-v1", records: [
    { kind: "route", run: 1, attempt: 1, date: "2026-01-01", heavy: true, required: false, method: "github-actions-v1" },
    { kind: "route", run: 2, attempt: 1, date: "2026-01-01", heavy: false, required: true, method: "github-actions-v1" }
  ] };
  const points = core.issueSeries("route-heavy", {}, {}, history)[0].points;
  assert.equal(points[0].value, 50);
  assert.equal(points[0].n, 2);
});

test("issue time ranges use inclusive UTC dates and reject invalid custom dates", () => {
  const times = [Date.parse("2026-12-20T13:00:00Z")];
  const week = core.issueRange(times, { preset: "7" });
  assert.equal(new Date(week.start).toISOString(), "2026-12-14T00:00:00.000Z");
  assert.equal(new Date(week.end).toISOString(), "2026-12-20T23:59:59.999Z");
  assert.deepEqual(core.issueRange(times, { preset: "custom", from: "2026-12-01", to: "2026-12-01" }),
    { start: Date.parse("2026-12-01"), end: Date.parse("2026-12-02") - 1 });
  assert.equal(core.issueRange(times, { preset: "custom", from: "2026-02-30", to: "2026-03-01" }), null);
  assert.equal(core.issueRange(times, { preset: "custom", from: "2026-12-20", to: "2026-12-01" }), null);
  assert.equal(core.issueRange(times, { preset: "all" }), null);
});

test("comparison uses bounded windows, sample counts and weighted goals", () => {
  const changes = [{ merged: "2026-12-10T00:00:00Z" }];
  const points = [1, 2, 3, 4, 5, 6].map((v, i) => ({
    date: "2026-12-" + String(7 + i).padStart(2, "0"), value: i < 3 ? 100 : 0, n: i < 3 ? 1 : 2
  }));
  const c = core.issueComparison(points, changes, "qualification", "100%");
  assert.equal(c.before, 100);
  assert.equal(c.after, 0);
  assert.equal(c.change, -100);
  assert.equal(c.achieved, false);
  assert.equal(c.improved, false);
  assert.equal(core.issueComparison(points.slice(0, 2), changes, "qualification", "100%").sufficient, false);
});

test("linear time mode preserves elapsed time", () => {
  const times = ["2026-08-01", "2026-12-01", "2026-12-02"].map(Date.parse);
  const scale = core.issueTimeScale(times, 0, 100, false);
  assert.equal(scale.breaks.length, 0);
  assert.equal(scale.position(times[1]), 100 * (times[1] - times[0]) / (times[2] - times[0]));
});

test("outlier-heavy job durations remain readable with a labeled log scale", () => {
  const scale = core.issueValueScale([100, 150, 200, 250, 2090], null, true);
  assert.ok(scale.base > 0);
  assert.equal(scale.ticks[0], 0);
  assert.equal(scale.ticks.at(-1), 2090);
  assert.ok(scale.transform(250) / scale.transform(2090) > 250 / 2090);
  assert.equal(core.issueValueScale([100, 120], null, true).base, null);
  assert.equal(core.issueValueScale([-1, 100], null, true).base, null);
});

test("long empty periods are marked and flags share the time scale", () => {
  const times = ["2026-08-01", "2026-12-01", "2026-12-02"].map(Date.parse);
  const scale = core.issueTimeScale(times, 52, 405);
  assert.equal(scale.breaks.length, 1);
  assert.equal(scale.position(times[0]), 52);
  assert.equal(scale.position(times[2]), 405);
  const flags = core.issueFlags([{ number: 1, merged: "2026-12-01" }],
    scale.start, scale.end, 52, 405, scale.position);
  assert.equal(flags[0].x, scale.position(times[1]));
  assert.equal(core.issueTimeScale([], 52, 405), null);
});

test("merge flags retain timestamps and separate nearby labels", () => {
  const changes = [
    { number: 2, merged: "2026-12-01T00:00:00Z" },
    { number: 1, merged: "2026-12-01T00:00:00Z" },
    { number: 3, merged: "2026-12-03T00:00:00Z" },
    { number: 4, merged: "invalid" }
  ];
  const flags = core.issueFlags(changes, Date.parse("2026-12-01"), Date.parse("2026-12-03"), 52, 405);
  assert.deepEqual(flags.map(f => f.event.number), [1, 2, 3]);
  assert.equal(flags[0].x, 52);
  assert.equal(flags[2].x, 405);
  assert.notEqual(flags[0].lane, flags[1].lane);
  assert.equal(flags[2].forward, false);
  assert.deepEqual(core.issueFlags(changes, 1, 1, 52, 405), []);
});

test("issue measurements keep missing evidence out of the series", () => {
  const context = { runs: {
    a: { id: 1, event: "pull_request", scope: "product", status: "completed", created: "2026-12-01", facts: { job_minutes: 20 } },
    b: { id: 2, event: "pull_request", scope: "process", status: "completed", created: "2026-12-02", facts: { job_minutes: 2 } },
    c: { id: 3, event: "pull_request", scope: "product", status: "completed", created: "2026-12-03", facts: {} }
  } };
  assert.deepEqual(core.issueSeries("product-jobs", context, {})[0].points.map(p => p.value), [20]);
});

test("qualification and performance only use published evidence", () => {
  const streams = { interventions: { data: { issue_evidence: {
    qualification: { runs: { a: { id: 1, verified: true, measure: "ci-success", date: "2026-12-01", success: 1, required: 1 },
      b: { id: 2, verified: false } } },
    performance: { records: [{ date: "2026-12-01", run: "3-1", metrics: { scan_overhead_ms: -0.01 } }] }
  } } } };
  assert.equal(core.issueSeries("qualification", {}, streams)[0].points.length, 1);
  assert.equal(core.issueSeries("scan", {}, streams)[0].points[0].value, -0.01);
});

test("routing excludes unknown runs", () => {
  const streams = { routing: { data: { runs: {
    a: { created: "2026-12-01", complete: true, scope_basis: "validated-workflow-domains", scope: "process", heavy_started: 0, missing_required: [] },
    b: { created: "2026-12-01", complete: false }
  } } } };
  assert.equal(core.issueSeries("route-required", {}, streams)[0].points[0].value, 100);
});
