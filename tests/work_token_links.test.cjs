const test = require("node:test");
const assert = require("node:assert/strict");
const { workTokenLinks, workAttemptUsage, t3CostSummary } = require("../docs/assets/javascripts/flow-live-core.js");
const { compactNumber, workPeriod } = require("../docs/assets/javascripts/flow-live-core.js");

test("sums distinct confirmed commits and ignores identical duplicates", () => {
  const rows=[{work_id:"w",attempt_id:"one",pr:7,commit_shas:["a","b"]}];
  const a={sha:"a",repo:"alopex",tier:"confirmed",work:10};
  assert.equal(workAttemptUsage(rows,[a,a,{sha:"b",repo:"alopex",tier:"confirmed",work:25}])[0].tokens,35);
});
test("rejects conflicting repeated SHA observations", () => {
  const rows=[{work_id:"w",pr:7}];
  assert.equal(workAttemptUsage(rows,[{sha:"a",pr:7,tier:"confirmed",work:10},{sha:"a",pr:7,tier:"confirmed",work:20}])[0].source,"missing");
});
test("a conflicted commit does not leave a partial attempt total", () => {
  const rows=[{work_id:"w",pr:7}];
  const commits=[{sha:"a",pr:7,tier:"confirmed",work:10},{sha:"a",pr:7,tier:"confirmed",work:20},{sha:"b",pr:7,tier:"confirmed",work:30}];
  assert.equal(workAttemptUsage(rows,commits)[0].source,"missing");
});
test("outcomes count latest attempt per work while burden retains all attempts", () => {
  const records=[{work_id:"w",pr:7,started_at:"2027-01-01T00:00:00Z",acceptance_result:"pending"},{work_id:"w",pr:7,started_at:"2027-01-01T01:00:00Z",acceptance_result:"accepted"}];
  const scope=workPeriod({records},1,Date.parse("2027-01-01T06:00:00Z"));
  assert.equal(scope.accepted,1);
  assert.equal(scope.pending,0);
  assert.equal(scope.records.length,2);
});
test("future source metadata cannot move the shared calendar", () => {
  const summary=t3CostSummary({schema:"flow-t3-usage-v1",source_updated_at:"2027-01-03T00:00:00Z",daily:[]},1,Date.parse("2027-01-01T06:00:00Z"));
  assert.equal(summary.rangeStart,"2027-01-01");
  assert.equal(summary.rangeEnd,"2027-01-01");
});
test("same PR number in another repository cannot identify a work", () => {
  assert.equal(workAttemptUsage([{work_id:"w",pr:7}],[{repo:"other/repo",sha:"a",pr:7,tier:"confirmed",work:10}])[0].source,"missing");
});
test("compact presentation distinguishes missing, zero and small positive values", () => {
  assert.equal(compactNumber(null,"ja"),"—");
  assert.equal(compactNumber(0,"ja"),"0");
  assert.equal(compactNumber(.004,"en","USD"),"<0.01 USD");
  assert.equal(compactNumber(1234567,"ja"),"1.23M");
  assert.equal(compactNumber(1234567,"en"),"1.23M");
  assert.equal(compactNumber(63642254,"ja"),"63.6M");
  assert.equal(compactNumber(41653,"ja"),"41.7K");
});
test("work and observed inventory share the same UTC calendar boundaries", () => {
  const evidence={records:[{work_id:"a",pr:1,started_at:"2026-12-20T00:00:00Z",acceptance_result:"accepted"},{work_id:"b",pr:2,started_at:"2027-01-01T02:00:00Z",acceptance_result:"pending"}],history:{1:{created_at:"2026-12-31T23:59:59Z"},2:{created_at:"2027-01-01T02:00:00Z"}}};
  const actual=workPeriod(evidence,1,Date.parse("2027-01-01T06:00:00Z"));
  assert.deepEqual(actual.records.map(r=>r.work_id),["b"]);
  assert.equal(actual.observed,1);
  assert.equal(actual.range.start,"2027-01-01");
});
test("links confirmed tokens only to a unique work record", () => {
  const result = workTokenLinks([{work_id:"w",pr:7}], [
    {pr:7,sha:"abc",tier:"confirmed",work:10},
    {pr:8,sha:"def",tier:"confirmed",work:20},
    {pr:7,sha:"ghi",tier:"estimated",work:30}
  ]);
  assert.equal(result.linked.length, 1);
  assert.deepEqual(result.unmatched, ["no_work_record","repository_or_tier"]);
});

test("links confirmed commits through multi-commit PR commit_shas", () => {
  const result = workTokenLinks([{work_id:"w", pr:9, sha:"headsha", commit_shas:["c1sha","headsha"]}], [
    {sha:"c1sha", tier:"confirmed", work:450}
  ]);
  assert.equal(result.linked.length, 1);
  assert.equal(result.linked[0].work, 450);
});

test("aggregates T3 API estimate USD and excludes unpriced tokens as unpricedRatio", () => {
  const snapshot = {
    schema: "flow-t3-usage-v1",
    cost_basis: "api_estimate",
    currency: "USD",
    source_updated_at: "2026-12-23T23:00:00Z",
    pricing_updated_at: "2026-12-22T11:28:27Z",
    daily: [
      {
        date: "2026-12-23",
        api_estimate_usd: 12.5,
        input_usd: 2.0,
        output_usd: 5.5,
        cache_read_usd: 4.5,
        cache_write_usd: 0.5,
        priced_tokens: 8000,
        unpriced_tokens: 2000,
        total_tokens: 10000,
        work_tokens: 3000,
        priced_turns: 8,
        unpriced_turns: 2,
        providers: { codex: { api_estimate_usd: 12.5, priced_tokens: 8000, unpriced_tokens: 0, work_tokens: 2500, priced_turns: 8, unpriced_turns: 0 },
                     grok: { api_estimate_usd: 0, priced_tokens: 0, unpriced_tokens: 2000, work_tokens: 500, priced_turns: 0, unpriced_turns: 2 } },
        unpriced_models: { "grok-4.7-build-fast": 2000 }
      }
    ]
  };
  const summary = t3CostSummary(snapshot, 7, Date.parse("2026-12-23T23:30:00Z"));
  assert.equal(summary.costBasis, "api_estimate");
  assert.equal(summary.usd, 12.5);
  assert.equal(summary.unpricedRatio, 0.2);
  assert.equal(summary.unpricedModels["grok-4.7-build-fast"], 2000);
});

test("uses scoped measurements without counting a commit twice", () => {
  const rows = [{work_id:"w", pr:7, tokens:12}, {work_id:"v", pr:8}];
  const usage = workAttemptUsage(rows, [
    {pr:7, sha:"a", tier:"confirmed", work:10},
    {pr:8, sha:"b", tier:"confirmed", work:20}
  ]);
  assert.deepEqual(usage.map(({tokens,source}) => [tokens,source]), [[12,"attempt"],[20,"commit"]]);
});

test("does not distribute a commit total across multiple attempts", () => {
  const rows = [{work_id:"w", pr:7}, {work_id:"w", pr:7}];
  assert.deepEqual(workAttemptUsage(rows, [{pr:7, sha:"a", tier:"confirmed", work:10}])
    .map(r => r.source), ["missing","missing"]);
});

