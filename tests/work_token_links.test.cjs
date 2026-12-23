const test = require("node:test");
const assert = require("node:assert/strict");
const { workTokenLinks, workAttemptUsage } = require("../docs/assets/javascripts/flow-live-core.js");
test("links confirmed tokens only to a unique work record", () => {
  const result = workTokenLinks([{work_id:"w",pr:7}], [
    {pr:7,sha:"abc",tier:"confirmed",work:10},
    {pr:8,sha:"def",tier:"confirmed",work:20},
    {pr:7,sha:"ghi",tier:"estimated",work:30}
  ]);
  assert.equal(result.linked.length, 1);
  assert.deepEqual(result.unmatched, ["no_work_record","repository_or_tier"]);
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
