const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../docs/assets/javascripts/flow-live-core.js");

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
    qualification: { runs: { a: { id: 1, verified: true, date: "2026-12-01", success: 12, required: 13 },
      b: { id: 2, verified: false } } },
    performance: { records: [{ date: "2026-12-01", run: "3-1", metrics: { scan_overhead_ms: -0.01 } }] }
  } } } };
  assert.equal(core.issueSeries("qualification", {}, streams)[0].points.length, 1);
  assert.equal(core.issueSeries("scan", {}, streams)[0].points[0].value, -0.01);
});

test("routing excludes unknown runs and guard requires actual gate outcomes", () => {
  const streams = { routing: { data: { runs: {
    a: { created: "2026-12-01", complete: true, scope_basis: "validated-workflow-domains", scope: "process", heavy_started: 0, missing_required: [] },
    b: { created: "2026-12-01", complete: false }
  } } } };
  assert.equal(core.issueSeries("route-required", {}, streams)[0].points[0].value, 100);
  const context = { prs: { 1: { pr_labels: ["development-process"] } }, runs: {
    a: { id: 1, pr: 1, event: "pull_request", scope: "product", status: "completed", created: "2026-12-01",
      facts: { scope_gate: { "Change scope": "failure", "CI Success": "failure" } } }
  } };
  assert.equal(core.issueSeries("guard", context, {})[0].points[0].value, 100);
});
