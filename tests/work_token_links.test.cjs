const test = require("node:test");
const assert = require("node:assert/strict");
const { workTokenLinks } = require("../docs/assets/javascripts/flow-live-core.js");
test("links confirmed tokens only to a unique work record", () => {
  const result = workTokenLinks([{work_id:"w",pr:7}], [
    {pr:7,sha:"abc",tier:"confirmed",work:10},
    {pr:8,sha:"def",tier:"confirmed",work:20},
    {pr:7,sha:"ghi",tier:"estimated",work:30}
  ]);
  assert.equal(result.linked.length, 1);
  assert.deepEqual(result.unmatched, ["no_work_record","repository_or_tier"]);
});
