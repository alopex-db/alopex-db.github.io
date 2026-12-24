const test = require("node:test");
const assert = require("node:assert/strict");
const { workTokenLinks, workAttemptUsage, t3CostSummary } = require("../docs/assets/javascripts/flow-live-core.js");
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
