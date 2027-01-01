const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../docs/assets/javascripts/flow-live-core.js");

test("usage composition preserves published totals and withholds inconsistent splits", () => {
  const now = Date.parse("2026-12-22T18:00:00Z");
  const days = [{date:"2026-12-21",work:10}, {date:"2026-12-22",work:8}];
  const providers = {codex:{daily:[{date:"2026-12-21",work:6},{date:"2026-12-22",work:8}]},
    claude:{daily:[{date:"2026-12-21",work:2}]}};
  const result = core.usageComposition(days, providers, 7, now);
  assert.equal(result.reconciled, true);
  assert.deepEqual(result.points.map(p => p.remainder), [2,0]);
  assert.deepEqual(result.totals, {codex:14,claude:2});
  providers.claude.daily[0].work = 8;
  assert.deepEqual(core.usageComposition(days, providers, 7, now),
    {points:[], totals:{}, reconciled:false});
});

test("usage periods use UTC calendar dates rather than the last N observations", () => {
  const days = [{date:"2026-12-15",work:1},{date:"2026-12-16",work:2},
    {date:"2026-12-22",work:3},{date:"2026-12-23",work:4}];
  const now = Date.parse("2026-12-22T18:00:00Z");
  assert.deepEqual(core.usageCalendarDays(days, 7, now).map(d => d.work), [2,3]);
  assert.deepEqual(core.usageCalendarDays(days, 1, now).map(d => d.work), [3]);
  assert.deepEqual(core.usageCalendarDays(days, 14, now), []);
});

const today = "2026-12-17";
function sample() {
  const prs = {}, runs = {};
  for (let i = 1; i <= 40; i++) {
    const d = core.day(today, -i);
    prs[i] = { number: i, created: d + "T00:00:00Z", merged: d + "T03:00:00Z" };
    runs[i] = { id: i, created: d + "T00:00:00Z", status: "completed", conclusion: "success",
      event: "pull_request", scope: "product", facts: { minutes: 40, job_minutes: 60, wait: [2, 4], wait_unknown: 0 } };
  }
  return core.join({ prs: { data: { prs, issues: {}, complete: { prs: true, issues: true }, through: today } },
    ci: { data: { runs, complete: true, through: today } } }, today + "T01:00:00Z");
}

test("final failure shares partition decisive runs independently of retries and cancellations", () => {
  const ctx = sample(), runs = ctx.runs;
  function record(i, conclusion, groups, version = 4) {
    Object.assign(runs[i], { conclusion, facts: { failed_groups: groups, failed_groups_version: version } });
  }
  record(1, "failure", { Clippy: 3, "CI Success": 2 });
  record(2, "timed_out", { Build: 1, Clippy: 2 });
  record(3, "cancelled", { Clippy: 1 });
  record(4, "success", { Build: 2 });
  record(5, "startup_failure", { "CI Success": 2 });
  record(6, "failure", {});
  runs[6].facts = null;
  const week = () => core.failureBreakdown(ctx, core.day(today, -7), core.day(today, -1));
  assert.deepEqual([...week().counts], [["Clippy", 1], ["multipleGroups", 1], ["gateOnly", 1], ["unidentified", 1]]);
  assert.equal(week().failed, 4);
  assert.equal(week().n, 6);
  runs[6].conclusion = "success";
  assert.equal(week().failed, 3);
  runs[2].facts.failed_groups_version = 2;
  const raw = { schema: "flow-live-v1", stream: "ci", status: "partial", data: { runs, through: today, complete: true } };
  const snapshot = () => core.join({ ci: core.legacyEnvelope(raw, "ci") }, today);
  const observed = () => core.failureBreakdown(snapshot(), core.day(today, -7), core.day(today, -1));
  assert.equal(observed().complete, true);
  assert.equal(observed().n, 6);
  assert.equal(observed().failed, 3);
  raw.status = "error";
  assert.equal(observed().complete, false);
  raw.status = "ok";
  raw.retained = true;
  assert.equal(observed().complete, false);
  ctx.complete.runs = false;
  assert.equal(week().n, null);
  assert.equal(week().complete, false);
});

test("historical job evidence is scoped to the exact completed run and push", () => {
  const base = { id: 7, status: "completed", created: today, sha: "head", attempt: 1, before: "base" };
  const snapshot = (stream, row) => ({ schema: "flow-live-v1", stream, status: "ok", data: { runs: { 7: row } } });
  const archive = snapshot("routing", { ...base, after: "head", complete: true, contract: core.definitions.routing.split("-")[1] });
  for (const mismatch of [{ attempt: 2 }, { before: "other" }, { sha: "other" }, { after: "other" }, { id: 8 }]) {
    const live = snapshot("routing", { ...base, ...mismatch });
    core.restoreEvidence(live, archive);
    assert.equal(live.data.runs[7].complete, undefined);
  }
  const live = snapshot("routing", base);
  core.restoreEvidence(live, archive);
  assert.equal(live.data.runs[7].complete, true);
  const ci = snapshot("ci", { ...base, conclusion: "failure", facts: { job_minutes: 17, failed_groups: { Other: 1 } } });
  const jobs = snapshot("ci", { ...base, conclusion: "failure", facts: { failed_groups_version: 3,
    failed_groups: { "v0.8 Implementation Surface Contract": 1 }, gate_failures: 1 } });
  core.restoreEvidence(ci, jobs);
  assert.equal(core.finalFailureBucket(ci.data.runs[7]), "v0.8 Implementation Surface Contract");
  assert.equal(ci.data.runs[7].facts.job_minutes, 17);
});

test("validates envelopes and UTC boundaries", () => {
  assert.equal(core.day("2026-12-01", -1), "2026-11-30");
  assert.equal(core.day("2024-03-01", -1), "2024-02-29");
  assert.equal(core.envelope({ schema: "flow-live-v2", stream: "ci", definition: core.definitions.ci, status: "ok", data: {} }, "ci"), true);
  assert.equal(core.envelope({ schema: "flow-live-v1", stream: "ci", status: "ok", data: {} }, "ci"), false);
  assert.equal(core.envelope({ schema: "flow-live-v2", stream: "ci", definition: "old", status: "ok", data: {} }, "ci"), false);
  assert.equal(core.envelope({ schema: "flow-live-v2", stream: "prs", definition: core.definitions.prs, status: "ok", data: {} }, "ci"), false);
  assert.equal(core.filename("ci"), "ci-1.json");
  assert.equal(core.filename("tokens"), "tokens-1.json");
});

test("parses token snapshots and rejects unpublished categories", () => {
  const snapshot = { schema: "flow-live-v2", stream: "tokens", definition: "1", status: "complete",
    attempted_at: "2026-12-21T00:00:00Z", last_complete_success_at: "2026-12-21T00:00:00Z", data: {
      scope: "alopex-db", generated_at: "2026-12-21T00:00:00Z",
      coverage: { turns: 12, measured_turns: 10, total_work: 1700, attributed_work: 1500,
        issue_work: 1250, category_work: 250, unattributed_work: 200,
        repository_work: 1400, repository_unassigned_work: 300, attribution_rate: 1500 / 1700 },
      daily: [{ date: "2026-12-20", work: 400, turns: 4, measured_turns: 4 }],
      issues: [
        { number: 7, title: "Recent", state: "open", work: 500, estimated_work: 50, landed_work: 300,
          unlanded_work: 250, turns: 5, prs: 2, commits: 3, tiers: { confirmed: 300, allocated: 200, estimated: 50 },
          daily: [{ date: "2026-12-20", work: 200, turns: 2 }] },
        { number: 8, title: "Old", state: "closed", work: 700, estimated_work: 0, landed_work: 700,
          unlanded_work: 0, turns: 7, prs: 1, commits: 1, tiers: { confirmed: 700, allocated: 0, estimated: 0 },
          daily: [{ date: "2026-10-01", work: 700, turns: 7 }] }
      ],
      commits: [
        { sha: "a".repeat(40), subject: "Recent commit", pr: 11, issues: [7], work: 300, turns: 2,
          tier: "confirmed", source: "hook", committed_at: "2026-12-20T02:00:00Z" },
        { sha: "not-a-sha", subject: "Rejected", pr: null, issues: [7], work: 1, turns: 1,
          tier: "confirmed", source: "hook", committed_at: "2026-12-20T01:00:00Z" }
      ],
      categories: [
        { key: "design", work: 250, estimated_work: 50, turns: 2,
          tiers: { confirmed: 100, allocated: 100, estimated: 50 } },
        { key: "shared", work: 999, estimated_work: 0, turns: 1,
          tiers: { confirmed: 999, allocated: 0, estimated: 0 } }
      ],
      repositories: [
        { repo: "alopex", work: 1100, estimated_work: 50, turns: 8 },
        { repo: "alopex-db.github.io", work: 300, estimated_work: 0, turns: 2 },
        { repo: "folder/name", work: 999, estimated_work: 0, turns: 1 }
      ],
      repository_unassigned: { work: 300, turns: 2 }, unattributed: { work: 200, turns: 2 }
    } };
  assert.equal(core.envelope(snapshot, "tokens"), true);
  const data = core.tokenData(snapshot);
  assert.equal(data.commits.length, 1, "malformed public rows are not rendered");
  assert.deepEqual(data.categories.map(row => row.key), ["design"], "only public allocation categories are rendered");
  assert.deepEqual(data.repositories.map(row => row.repo), ["alopex", "alopex-db.github.io"],
    "repository labels cannot expose paths");
  assert.equal(data.repository_unassigned.work, 300);
  assert.equal(data.coverage.issue_work + data.categories.reduce((sum, row) => sum + row.work, 0) +
    data.unattributed.work, data.coverage.total_work, "allocation fixture reconciles to the measured whole");
  assert.equal(data.repositories.reduce((sum, row) => sum + row.work, 0) + data.repository_unassigned.work,
    data.coverage.total_work, "repository fixture reconciles to the measured whole");
  assert.deepEqual(core.tokenIssueRows(data).map(row => row.number), [8, 7]);
  assert.equal(core.tokenCommits(data, 7)[0].subject, "Recent commit");
  assert.equal(core.tokenCommits(data, 8).length, 0);
  assert.equal(core.tokenData({ ...snapshot, status: "failed" }), null);
  assert.equal(core.tokenData({ ...snapshot, data: { ...snapshot.data, scope: "alopexDB" } }), null,
    "folder project labels are not accepted as public scope");
  const legacy = core.tokenData({ ...snapshot, data: { ...snapshot.data } });
  delete snapshot.data.categories;
  delete snapshot.data.repositories;
  delete snapshot.data.repository_unassigned;
  const withoutBreakdowns = core.tokenData(snapshot);
  assert.equal(withoutBreakdowns.categories, null);
  assert.equal(withoutBreakdowns.repositories, null);
  assert.equal(withoutBreakdowns.repository_unassigned, null);
  assert.equal(legacy.categories.length, 1);
  const malformedBreakdowns = core.tokenData({ ...snapshot, data: { ...snapshot.data,
    categories: {}, repositories: "alopex" } });
  assert.equal(malformedBreakdowns.categories, null);
  assert.equal(malformedBreakdowns.repositories, null);
  assert.equal(core.envelope({ ...snapshot, status: "ok" }, "tokens"), false);
});

test("daily token bars preserve the measured total and rank issue numbers by daily assigned work", () => {
  const daily = [
    { date: "2026-12-04", work: 240, issue_work: 170, category_work: 40, residual_work: 30 },
    { date: "2026-12-01", work: 100, issue_work: 60, category_work: 20, residual_work: 20 },
    { date: "2026-12-02", work: 0, issue_work: 0, category_work: 0, residual_work: 0, measured_turns: 1 }
  ];
  const issues = [1, 2, 3, 4, 5, 6].map(number => ({
    number, work: number === 6 ? 1000 : 100, estimated_work: 0,
    daily: [{ date: "2026-12-01", work: number * 2 },
      { date: "2026-12-04", work: number * 5, estimated_work: number === 1 ? 50 : 0 }]
  }));
  const { days } = core.tokenChart({ daily, issues });
  assert.deepEqual(days.map(day => day.work), [100, 0, null, 240], "a missing date remains distinct from measured zero");
  assert.deepEqual(days[3].parts.map(part => [part.number ?? part.key, part.work]), [
    [1, 55], [6, 30], [5, 25], [4, 20], [3, 15], ["other", 25], ["category", 40], ["residual", 30]
  ]);
  days.filter(day => day.work !== null).forEach(day =>
    assert.equal(day.parts.reduce((sum, part) => sum + part.work, 0), day.work));
});

test("daily totals survive incomplete splits and unavailable or irreconcilable issue amounts", () => {
  const daily = [
    { date: "2026-12-01", work: 100 },
    { date: "2026-12-02", work: 100, issue_work: 60, category_work: 20, residual_work: 30 },
    { date: "2026-12-03", work: 100, issue_work: 60, category_work: 20, residual_work: 20 },
    { date: "2026-12-04", work: 100, issue_work: 60, category_work: 20, residual_work: 20 },
    { date: "2026-12-05", work: 0, measured_turns: 0 }
  ];
  const issues = [{ number: 9, daily: [{ date: "2026-12-04", work: 61 }] }];
  const { days } = core.tokenChart({ daily, issues });
  const keys = day => day.parts.map(part => [part.key, part.work]);
  assert.deepEqual(keys(days[0]), [["unknown", 100]]);
  assert.deepEqual(keys(days[1]), [["unknown", 100]]);
  assert.deepEqual(keys(days[2]), [["issues", 60], ["category", 20], ["residual", 20]]);
  assert.deepEqual(keys(days[3]), keys(days[2]));
  assert.equal(days[4].work, null);
  assert.equal(core.tokenChart({ daily: [], issues }), null);
});

test("daily traceability uses measured totals, valid published rates and reconciled assignments", () => {
  const data = core.tokenData({ schema: "flow-live-v2", stream: "tokens", definition: "1", status: "complete", data: {
    scope: "alopex-db", generated_at: "2026-12-21T00:00:00Z",
    coverage: { turns: 12, measured_turns: 10, total_work: 800, attributed_work: 560, unattributed_work: 240 },
    daily: [
      { date: "2026-12-10", total: 200, issue_work: 80, category_work: 40, residual_work: 80 },
      { date: "2026-12-12", work: 100, residual_work: 60, attribution_rate: .4 },
      { date: "2026-12-13", work: 100, issue_work: 60, category_work: 20, residual_work: 20, attribution_rate: 8 },
      { date: "2026-12-14", work: 100, issue_work: 60, category_work: 20, residual_work: 30 },
      { date: "2026-12-15", work: 100, residual_work: 50 },
      { date: "2026-12-16", work: 100 },
      { date: "2026-12-17", work: 0, issue_work: 0, category_work: 0, residual_work: 0, measured_turns: 1 },
      { date: "2026-12-18", work: 0, issue_work: 0, category_work: 0, residual_work: 0, measured_turns: 0 }
    ],
    categories: [{ key: "review", work: 5, estimated_work: 5, turns: 2,
      tiers: { confirmed: 5, allocated: 0, estimated: 5 },
      daily: [{ date: "2026-12-10", work: 5, estimated_work: 5 }, { date: "2026-12-12", work: 0 },
        { date: "2026-12-13", work: 5, estimated_work: -5 }] }]
  } });
  const { days } = core.tokenChart(data);
  assert.deepEqual(days.map(({ work, residualWork, attributionRate, review, ci }) =>
    [work, residualWork, attributionRate, review, ci]), [
    [200, 80, .6, 10, null],
    [null, null, null, null, null],
    [100, 60, .4, 0, null],
    [100, 20, .8, null, null],
    [100, null, null, null, null],
    [100, 50, null, null, null],
    [100, null, null, null, null],
    [0, 0, null, null, null],
    [null, null, null, null, null]
  ]);
});

test("effects evidence compares equal observed-day cohorts with pooled work and excludes the ongoing UTC day", () => {
  const observation = (date, work, residual_work) => ({ date, work, residual_work,
    issue_work: work - residual_work, category_work: 0 });
  const data = { generated_at: "2026-12-21T23:00:00+09:00", daily: [
    observation("2026-12-17", 100, 40), observation("2026-12-10", 100, 100),
    observation("2026-12-18", 100, 20), observation("2026-12-12", 300, 150),
    { date: "2026-12-20", work: 100 }, observation("2026-12-15", 500, 0),
    observation("2026-12-21", 100, 100)
  ] };
  assert.deepEqual(core.tokenEvidence(data), {
    count: 2,
    before: { from: "2026-12-10", to: "2026-12-12", rate: .375, residual: 125 },
    after: { from: "2026-12-17", to: "2026-12-18", rate: .7, residual: 30 }
  });
  assert.equal(core.tokenEvidence({ ...data, daily: [data.daily[0], data.daily.at(-1)] }), null);
  const longSeries = Array.from({ length: 19 }, (_, index) => observation(core.day("2026-12-01", index), 100, 20));
  const { count, before, after } = core.tokenEvidence({ ...data, daily: longSeries });
  assert.equal(count, 7);
  assert.equal(before.to, "2026-12-07");
  assert.equal(after.from, "2026-12-13");
});

test("optional worker measurements expose only approved identities and public aggregate fields", () => {
  const snapshot = { schema: "flow-live-v2", stream: "tokens", definition: "1", status: "complete", data: {
    scope: "alopex-db", generated_at: "2026-12-21T03:00:00Z",
    coverage: { turns: 4, measured_turns: 4, total_work: 100, attributed_work: 90, unattributed_work: 10 },
    providers: [{ provider: "Codex", work: 0, machine: "private-host", thread: "private-thread",
      issues: [{ number: 19, work: 20, tiers: { confirmed: 10, allocated: 8, estimated: 2, leaked: "private-host" } }, { number: 0, work: 50 }],
      categories: [{ key: "design", work: 30, tiers: { confirmed: 1, allocated: 1, estimated: 1 } }, { key: "private-thread", work: 50 }],
      instructions: [{ at: "2026-12-21T01:30:00Z", action: "implement", issue: 19, actor: "private-host", body: "private-thread" },
        { at: "2026-12-21T01:30:00Z", action: "private-thread" }],
      limit_windows: [{ kind: "weekly", unit: "credits", used: 30, limit: -2, machine: "private-host" },
        { kind: "five_hour", unit: "percent", used: 32, limit: 100, shared: true,
          started_at: "2026-12-21T00:00:00Z", observed_at: "2026-12-21T02:00:00Z", resets_at: "2026-12-21T05:00:00Z",
          window_id: "shared-short", duration_mins: 300, pace_started_at: "2026-12-21T01:00:00Z",
          observations: 3, pace_percent_per_hour: 0 }],
      limit_events: [{ observed_at: "2026-12-21T01:00:00Z", kind: "usage_drop", cause: "extra_grant", window_id: "shared-short",
        id: "recovery-1", recovered: true,
        window_kind: "five_hour", unit: "percent", shared: true, before: { used: 65, machine: "private-host" }, after: { used: 32 } },
        { observed_at: "2026-12-21T01:00:00Z", kind: "unknown" }, { observed_at: "invalid", kind: "reset_shift" }],
      sessions: { context_used: 0, context_capacity: 100, handovers: 0, dead: -1, machine: "private-host",
        threads: 9, stopped: 1, active_24h: 0, observed_at: "2026-12-21T02:00:00Z" },
      daily: [{ date: "2026-12-20", total: 20, landed_issues: 0, landed_commits: -1, thread: "private-thread" },
        { date: "2026-12-21", work: 50, landed_issues: 1, landed_commits: 2,
          landed_issue_refs: [{ repo: "alopex", number: 19, thread: "private-thread" }, { repo: "..", number: 5 }],
          landed_commit_refs: [{ repo: "alopex", sha: "a".repeat(40) }, { repo: "alopex", sha: "a".repeat(40) }] }] },
    { provider: "Muse", sessions: null }, { provider: "private-host", work: 700 }],
    work_transitions: [{ at: "2026-12-20T23:30:00Z", kind: "handover", from_provider: "codex", to_provider: "muse",
      issue: 19, repo: "alopex", category: "design", resumed_at: "2026-12-21T00:05:00Z", limit_event_id: "recovery-1", body: "private-thread" },
    { at: "2026-12-20T23:00:00Z", kind: "reserve", from_provider: "codex" },
    { at: "2026-12-20T23:00:00Z", kind: "reassign", from_provider: "codex", to_provider: "private-host" },
    { at: "2026-12-20T23:01:00Z", kind: "handover", from_provider: "codex", to_provider: "codex" }],
    efficiency_events: [{ date: "2026-12-20", kind: "skill", provider: "codex", pr: 5, title: "private-thread",
      applied_date: "2026-12-21", changed_by_provider: "claude", skills_changed: 1, commits: 2, skill_names: ["verify", "../secret"],
      expected_effects: ["work_per_token", "private-thread"] },
      { date: "2026-12-20", kind: "skill", provider: "private-host" }, { date: "2026-12-20", kind: "other" }]
  } };
  const { providers, efficiencyEvents, workTransitions } = core.tokenData(snapshot);
  assert.deepEqual(Object.keys(providers), ["codex", "muse"]);
  assert.deepEqual(providers.codex, { work: 0,
    issues: [{ number: 19, work: 20, tiers: { confirmed: 10, allocated: 8, estimated: 2 } }],
    categories: [{ key: "design", work: 30, tiers: null }],
    instructions: [{ at: "2026-12-21T01:30:00.000Z", action: "implement", issue: 19, category: null }],
    windows: [{ kind: "weekly", id: null, unit: "credits", used: 30, limit: null, shared: null, duration: null,
      startedAt: null, paceStartedAt: null, resetsAt: null, observedAt: null, observations: null, pace: null },
    { kind: "five_hour", unit: "percent", used: 32, limit: 100, shared: true, startedAt: "2026-12-21T00:00:00.000Z",
      observedAt: "2026-12-21T02:00:00.000Z", resetsAt: "2026-12-21T05:00:00.000Z", observations: 3, pace: 0,
      id: "shared-short", duration: 300, paceStartedAt: "2026-12-21T01:00:00.000Z" }],
    limitEvents: [{ provider: "codex", kind: "usage_drop", at: "2026-12-21T01:00:00.000Z", cause: "extra_grant", windowId: "shared-short",
      id: "recovery-1", recovered: true,
      windowKind: "five_hour", unit: "percent", shared: true, before: { used: 65, limit: null, resetsAt: null, duration: null },
      after: { used: 32, limit: null, resetsAt: null, duration: null } }],
    sessions: { contextUsed: 0, contextCapacity: 100, handovers: 0, dead: null, threads: 9, stopped: 1,
      active24h: 0, active7d: null, ready: null, archived: null, observedAt: "2026-12-21T02:00:00.000Z" },
    daily: [{ date: "2026-12-20", work: 20, landed_issues: 0, landed_commits: null, landed_issue_refs: [], landed_commit_refs: null },
      { date: "2026-12-21", work: 50, landed_issues: 1, landed_commits: 2,
        landed_issue_refs: [{ repo: "alopex", number: 19 }], landed_commit_refs: null }] });
  assert.deepEqual(providers.muse, { work: null, issues: null, categories: null, instructions: null, windows: [], limitEvents: null, sessions: null, daily: [] });
  assert.deepEqual(efficiencyEvents, [{ date: "2026-12-20", kind: "skill", provider: "codex", pr: 5,
    changedBy: "claude", appliedDate: "2026-12-21", skillsChanged: 1, skillCommits: 2, skillNames: ["verify"], expectedEffects: ["work_per_token"] }]);
  assert.deepEqual(workTransitions, [
    { at: "2026-12-20T23:30:00.000Z", kind: "handover", from: "codex", to: "muse", resumedAt: "2026-12-21T00:05:00.000Z",
      issue: 19, repo: "alopex", category: "design", limitEventId: "recovery-1" },
    { at: "2026-12-20T23:00:00.000Z", kind: "reserve", from: "codex", to: null, resumedAt: null, issue: null, repo: null,
      category: null, limitEventId: null }
  ]);
  assert.equal(core.tokenData({ ...snapshot, data: { ...snapshot.data, work_transitions: undefined } }).workTransitions, null);
  assert.deepEqual(core.tokenData({ ...snapshot, data: { ...snapshot.data, providers: undefined } }).providers, {});
});

test("usage-window pacing can flag exhaustion before reset and preserves unknown measurements", () => {
  const now = Date.parse("2026-12-21T02:00:00Z");
  const window = { id: "short", unit: "messages", used: 60, limit: 100, startedAt: "2026-12-21T00:00:00Z",
    observedAt: "2026-12-21T02:00:00Z", resetsAt: "2026-12-21T05:00:00Z", observations: 3, pace: 20 };
  const unavailable = { perHour: null, expired: false, needsNewSnapshot: false, needsNewPace: false, reached: false,
    projectedAtReset: null, exhaustAt: null };
  assert.deepEqual(core.tokenWindowPace(window, now),
    { ...unavailable, perHour: 20, projectedAtReset: 120, exhaustAt: Date.parse("2026-12-21T04:00:00Z") });
  assert.deepEqual(core.tokenWindowPace({ ...window, used: 100, observations: 1 }, now), { ...unavailable, reached: true });
  assert.deepEqual(core.tokenWindowPace({ ...window, used: 0, pace: 0 }, now), { ...unavailable, perHour: 0, projectedAtReset: 0 });
  assert.deepEqual(core.tokenWindowPace({ ...window, pace: null }, now), unavailable);
  assert.deepEqual(core.tokenWindowPace({ ...window, resetsAt: null }, now), { ...unavailable, perHour: 20 });
  assert.deepEqual(core.tokenWindowPace({ ...window, observedAt: null }, now), unavailable);
  assert.deepEqual(core.tokenWindowPace({ ...window, unit: null }, now), unavailable);
  assert.deepEqual(core.tokenWindowPace(window, Date.parse(window.resetsAt)), { ...unavailable, perHour: 20, expired: true });
  const shifted = { windowId: "short", at: "2026-12-21T01:30:00Z" };
  assert.deepEqual(core.tokenWindowPace(window, now, [shifted]), { ...unavailable, needsNewPace: true });
  assert.deepEqual(core.tokenWindowPace({ ...window, observedAt: "2026-12-21T01:15:00Z", used: 100 }, now, [shifted]),
    { ...unavailable, needsNewSnapshot: true, needsNewPace: true });
  assert.deepEqual(core.tokenWindowPace({ ...window, paceStartedAt: shifted.at }, now, [shifted]),
    { ...unavailable, perHour: 20, projectedAtReset: 120, exhaustAt: Date.parse("2026-12-21T04:00:00Z") });
  assert.equal(core.tokenWindowPace(window, now, [{ ...shifted, windowId: "another" }]).projectedAtReset, 120);
  assert.equal(core.tokenWindowPace(window, now, [{ ...shifted, at: "2026-12-21T03:00:00Z" }]).projectedAtReset, 120);
});

test("work per token pairs complete UTC daily observations and pools the numerator and denominator", () => {
  const generatedAt = "2026-12-21T02:00:00Z";
  const daily = [
    { date: "2026-12-10", work: 250000, landed_issues: 0, landed_commits: 1 },
    { date: "2026-12-11", work: 750000, landed_issues: 1, landed_commits: 2 },
    { date: "2026-12-13", work: 0, landed_issues: 2, landed_commits: 2 },
    { date: "2026-12-14", work: 500000, landed_issues: 1 },
    { date: "2026-12-15", work: 500000, landed_issues: 2, landed_commits: 5 },
    { date: "2026-12-20", work: 500000 },
    { date: "2026-12-21", work: 100000, landed_issues: 12, landed_commits: 12 }
  ];
  const days = core.tokenOutputDays(daily, generatedAt);
  assert.deepEqual(days.map(row => [row.issuesPerWork, row.commitsPerWork]), [
    [0, 4], [1 / 750000 * 1000000, 2 / 750000 * 1000000], [null, null],
    [null, null], [2, null], [4, 10], [null, null], [null, null], [null, null], [null, null], [null, null]
  ]);
  assert.deepEqual(core.tokenOutputEvidence(daily, generatedAt), {
    issues: { count: 2, before: { from: "2026-12-10", to: "2026-12-11", rate: 1 },
      after: { from: "2026-12-14", to: "2026-12-15", rate: 3 } },
    commits: { count: 1, before: { from: "2026-12-10", to: "2026-12-10", rate: 4 },
      after: { from: "2026-12-15", to: "2026-12-15", rate: 10 } }
  });
  assert.deepEqual(core.tokenOutputEvidence([{ date: "2026-12-20", work: 500 }], generatedAt), { issues: null, commits: null });
  assert.deepEqual(core.tokenInterventionComparison(days, "2026-12-13"), {
    issues: { count: 2, before: 1, after: 3, from: "2026-12-10", through: "2026-12-15" },
    commits: { count: 1, before: 2 / 750000 * 1000000, after: 10, from: "2026-12-11", through: "2026-12-15" }
  });
  assert.deepEqual(core.tokenInterventionComparison(days, "2026-12-20"), { issues: null, commits: null });
});

test("legacy routing is visible only as retained evidence and rejects old contracts", () => {
  const hash = core.definitions.routing.split("-")[1];
  const old = { schema: "flow-live-v1", stream: "routing", status: "ok", data: { runs: {
    1: { contract: hash, complete: true, scope: "process", scope_basis: "validated-workflow-domains", heavy_started: 0, missing_required: [] },
    2: { contract: "old", complete: true, scope: "process", scope_basis: "validated-workflow-domains", heavy_started: 0, missing_required: [] }
  } } };
  const snapshot = core.legacyEnvelope(old, "routing");
  assert.equal(snapshot.retained, true);
  assert.equal(core.routeCategory(snapshot.data.runs[1]), "process");
  assert.equal(core.routeCategory(snapshot.data.runs[2]), "unknown");
  assert.deepEqual(snapshot.data.runs[2].scope_reasons, ["legacy_contract"]);
  assert.equal(snapshot.data.runs[1].scope_reasons, undefined);
  assert.equal(core.legacyEnvelope(old, "ci"), null);
});

test("routing keeps the 9 process, 14 legacy-route and 1 unverified split across a downgrade", () => {
  const contract = core.definitions.routing.split("-")[1], runs = {};
  for (let i = 1; i <= 24; i++) {
    const base = { id: i, created: "2026-12-16T12:00:00Z", contract, complete: true };
    runs[i] = i <= 9 ? { ...base, scope: "process", scope_basis: "validated-workflow-domains",
      heavy_started: 0, missing_required: [] } : i <= 23 ? { ...base, scope: "historical",
      scope_basis: "historical-paths", before_source: "scope_log", before: "a".repeat(40),
      sha: "b".repeat(40), shell_blob: "c".repeat(40), changed_files: 4 } :
      { ...base, contract: "old", scope: "process", scope_basis: "validated-workflow-domains",
        heavy_started: 0, missing_required: [] };
  }
  const current = { schema: "flow-live-v2", stream: "routing", definition: core.definitions.routing,
    status: "ok", data: { runs } };
  assert.equal(core.envelope(current, "routing"), true);
  assert.equal(core.envelope({ ...current, definition: "old" }, "routing"), false);
  const legacy = core.legacyEnvelope({ schema: "flow-live-v1", stream: "routing", status: "ok",
    data: { runs } }, "routing");
  const [day] = core.routingDays(Object.values(legacy.data.runs), "2026-12-16", "2026-12-16");
  assert.deepEqual([day.process, day.historical, day.unknown], [9, 14, 1]);
  assert.equal(legacy.retained, true);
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

test("CI cost cohorts exclude other events and withhold comparisons for unknown scope", () => {
  const ctx = sample();
  ctx.runs[1].scope = "process";
  ctx.runs[2].event = "push";
  const start = "2026-12-10", end = "2026-12-16";
  assert.equal(core.windowValue("effort", { ...ctx, effortScope: "product" }, start, end).n, 5);
  assert.equal(core.windowValue("effort", { ...ctx, effortScope: "process" }, start, end).n, 1);
  assert.equal(core.windowValue("effort", { ...ctx, effortScope: "push" }, start, end).n, 1);
  ctx.runs[3].scope = "unknown";
  assert.equal(core.windowValue("effort", { ...ctx, effortScope: "product" }, start, end).complete, false);
  ctx.sourceFailed = { runs: true };
  assert.equal(core.series("effort", ctx, today).improvement, null);
});
test("daily change and acceleration use consecutive rolling values", () => {
  const ctx = sample();
  ctx.runs[1].facts.job_minutes = 120;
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
  assert.equal(target.cost, 60);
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

test("job time, step time, missing measurements and cancelled runs stay distinct", () => {
  const ctx = sample();
  ctx.runs[1].facts.minutes = 900;
  ctx.runs[1].facts.job_minutes = 120;
  ctx.runs[1].conclusion = "cancelled";
  const value = core.windowValue("effort", ctx, "2026-12-10", "2026-12-16");
  assert.equal(value.value, 8 / 7);
  const mix = core.effortMix(ctx.runs, "2026-12-10", "2026-12-16");
  assert.equal(mix.product, 7);
  assert.equal(mix.cancelled, 1);
  ctx.runs[1].facts.job_minutes = null;
  assert.equal(core.windowValue("effort", ctx, "2026-12-10", "2026-12-16").complete, false);
});

test("groups related changes only with a shared target and a nearby merge", () => {
  const rows = [
    { number: 1, merged: "2026-12-10T00:00:00Z", target_issues: [42] },
    { number: 2, merged: "2026-12-11T00:00:00Z", target_issues: [42] },
    { number: 3, merged: "2026-12-11T01:00:00Z", target_issues: [43] },
    { number: 4, merged: "2026-12-16T00:00:00Z", target_issues: [42] }
  ];
  assert.deepEqual(core.interventionGroups(rows).map(g => g.events.map(e => e.number)), [[1, 2], [3], [4]]);
});

test("a retried or unknown-scope run cannot establish the CI target", () => {
  const ctx = sample();
  Object.values(ctx.runs).forEach(r => { r.facts.wall = 20; });
  ctx.runs[1].attempt = 2;
  assert.equal(core.ciTarget(ctx.runs, "2026-12-16", true).verified, false);
  ctx.runs[1].attempt = 1;
  ctx.runs[2].scope = "unknown";
  assert.equal(core.ciTarget(ctx.runs, "2026-12-16", true).unknown, true);
});

test("gate-only runs remain visible across snapshot versions without inflating job counts", () => {
  const groups = facts => core.failureGroups({ status: "completed", facts });
  assert.deepEqual(groups({ failed_groups: { "CI Success": 2 } }), { gateOnly: 2 });
  assert.deepEqual(groups({ failed_groups: { Clippy: 2, "CI Success": 1 } }), { Clippy: 2 });
  assert.deepEqual(groups({ failed_groups: { Build: 1 }, gate_failures: 1 }), { Build: 1 });
  assert.deepEqual(core.failureGroups({ status: "queued", facts: { failed_groups: { Build: 1 } } }), {});
});

test("only verified process runs with job evidence enter the routing denominator", () => {
  const row = { complete: true, scope_basis: "validated-workflow-domains", scope: "process",
    heavy_started: 0, missing_required: [] };
  assert.equal(core.routeCategory(row), "process");
  assert.equal(core.routeCategory({ ...row, heavy_started: 3 }), "heavy");
  for (const patch of [{ complete: false }, { scope_basis: "unknown" }, { heavy_started: null }, { missing_required: null }])
    assert.equal(core.routeCategory({ ...row, ...patch }), "unknown");
});

test("outcomes follow the selected window and separate excluded conclusions", () => {
  const runs = ["success", "cancelled", "skipped", "neutral", null].map((conclusion, i) =>
    ({ created: i ? "2026-12-16" : "2026-12-15", status: "completed", conclusion }));
  runs.push({ created: "2026-12-16", status: "queued" });
  assert.deepEqual(core.outcomeCounts(runs, "2026-12-16", "2026-12-16"),
    { cancelled: 1, skipped: 1, neutral: 1, missingConclusion: 1, queued: 1 });
  assert.equal(core.outcomeCounts(runs, "2026-12-10", "2026-12-16").success, 1);
});

test("artifact absence is zero only for a complete per-run scope with no matching row", () => {
  const run = { id: 1, sha: "abc" }, data = { artifact_complete: true, by_run: {} };
  assert.equal(core.artifactBytes(data, run), 0);
  assert.equal(core.artifactBytes({ ...data, artifact_complete: false }, run), null);
  data.by_run[1] = { sha: "abc" };
  assert.equal(core.artifactBytes(data, run), null);
  data.by_run[1].bytes = 13;
  assert.equal(core.artifactBytes(data, run), 13);
  assert.equal(core.artifactBytes({ ...data, artifact_complete: false }, run), 13);
  assert.equal(core.artifactBytes(data, { ...run, sha: "def" }), null);
});

test("composition uses only measured runs and preserves distinct event names", () => {
  const rows = ["schedule", "workflow_dispatch", "push"].map((event, i) =>
    ({ created: "2026-12-16", event, status: "completed", facts: { job_minutes: i === 2 ? null : 0 } }));
  const mix = core.effortMix(rows, "2026-12-16", "2026-12-16");
  assert.equal(mix.total, 2);
  assert.deepEqual(mix.events, { schedule: 1, workflow_dispatch: 1 });
  assert.deepEqual(core.failureGroups({ status: "completed", facts: { failed_groups: { Other: 1 } } }),
    { legacyGroup: 1 });
});

test("daily main runs distinguish missing evidence, observed zero and overlapping required gaps", () => {
  const row = { complete: true, scope_basis: "validated-workflow-domains", scope: "process",
    created: "2026-12-15T23:59:59Z", heavy_started: 0, missing_required: [] };
  const runs = [row, { ...row, created: "2026-12-14", complete: false },
    { ...row, created: "2026-12-16", heavy_started: 3, missing_required: ["A", "B"] },
    { ...row, created: "2026-12-16" }, { ...row, created: "2026-12-16", scope: "product" },
    { ...row, created: "2026-12-16", missing_required: null }, { ...row, created: "2026-12-17" }];
  const days = core.routingDays(runs, "2026-12-13", "2026-12-16");
  assert.deepEqual(days.map(d => [d.n, d.startedRate, d.missingRate, d.unknown]), [
    [0, null, null, 0], [0, null, null, 1], [1, 0, 0, 0], [2, .5, .5, 1]]);
  assert.equal(days.at(-1).process, 1);
  assert.equal(days.at(-1).product, 1);
});

test("verified historical routes keep production separate from product and process", () => {
  const created = "2026-12-16";
  const row = { created, scope_basis: "historical-paths", complete: true, scope: "process",
    before_source: "scope_log", before: "a".repeat(40), sha: "b".repeat(40), shell_blob: "c".repeat(40),
    changed_files: 8, heavy_started: 0, missing_required: [] };
  const [d] = core.routingDays([row, { ...row, scope: "historical" }, { ...row, scope: "product" },
    { ...row, changed_files: 300 }, { ...row, before_source: null }], created, created);
  assert.deepEqual([d.n, d.historical, d.product, d.unknown], [1, 1, 0, 3]);
});

test("incomplete comparison windows remain provisional even with enough observations", () => {
  const changes = [{ merged: "2026-12-16T00:00:00Z" }];
  const points = ["2026-12-10", "2026-12-11", "2026-12-12", "2026-12-17", "2026-12-18", "2026-12-19"]
    .map(date => ({ date, value: 0 }));
  const early = core.issueComparison(points, changes, "route-heavy", "0%", Date.parse("2026-12-21"));
  assert.equal(early.partial, true);
  assert.equal(early.achieved, null);
  const complete = core.issueComparison(points, changes, "route-heavy", "0%", Date.parse("2026-12-24"));
  assert.equal(complete.achieved, true);
  assert.equal(complete.before, early.before);
  assert.equal(complete.after, early.after);
});

test("rate and count axes use appropriate ticks without changing observations", () => {
  assert.deepEqual(core.issueValueScale([0, 100], 100, false, "%").ticks, [0, 50, 100]);
  assert.deepEqual(core.issueValueScale([0, 1], 0, false, "件").ticks, [0, 1]);
  assert.equal(core.issueComparison([], [{ merged: "2020-01-01" }], "scan", "通知のみ").goal, null);
});

test("merge card explains missing observations and computes signed comparisons", () => {
  const ctx = sample();
  const start = core.day(today, -7), end = core.day(today, -1);
  const current = core.mergeObservation(ctx, start, end);
  assert.equal(current.value, 3); assert.equal(current.upper, 3); assert.equal(current.n, 7);
  assert.equal(current.reason, null);
  assert.equal(core.mergeObservation(ctx, today, today).reason, "unfinished");
  assert.equal(core.mergeObservation(ctx, "2000-01-01", "2000-01-02").reason, "no-prs");
  const broken = { ...ctx, prs: { 1: { merged: start + "T03:00:00Z", created: "invalid" } } };
  assert.equal(core.mergeObservation(broken, start, end).reason, "timestamps");
  assert.equal(core.mergeObservation({ ...ctx, complete: { ...ctx.complete, prs: false } }, start, end).reason, "inventory");
  assert.equal(core.mergeReduction({ complete: true, value: 10 }, { complete: true, value: 8 }), 20);
  assert.equal(core.mergeReduction({ complete: true, value: 10 }, { complete: true, value: 12 }), -20);
  assert.equal(core.mergeReduction({ complete: true, value: 0 }, { complete: true, value: 1 }), null);
  assert.equal(core.mergeReduction({ complete: true, value: 10 }, { complete: false, value: 8 }), null);
});

test("stratification fixes baseline composition and excludes missing sizes", () => {
  const today = "2026-12-21";
  const pr = (merged, hours, size) => ({merged, created: new Date(Date.parse(merged)-hours*3600000).toISOString(),
    change_size: size == null ? null : {additions:size,deletions:0}});
  const context = {complete:{prs:true}, through:{prs:today}, prs:{
    a:pr("2026-12-08T12:00:00Z",10,10), b:pr("2026-12-08T12:00:00Z",30,100),
    c:pr("2026-12-16T12:00:00Z",5,10), d:pr("2026-12-16T12:00:00Z",25,100),
    e:pr("2026-12-16T12:00:00Z",5,null)}};
  const result = core.stratified("merge",context,today);
  assert.equal(result.standardized,15);
  assert.equal(result.within,-5);
  assert.equal(result.composition,0);
  assert.equal(result.missing,1);
});

require('node:test')('links a squash merge SHA to the explicit work record', () => {
  const core = require('../docs/assets/javascripts/flow-live-core.js');
  const result = core.workTokenLinks([{work_id:'w', sha:'head', merge_sha:'merged'}],
    [{repo:'alopex', tier:'confirmed', sha:'merged', work:10}]);
  require('node:assert/strict').equal(result.linked[0].work_id, 'w');
});

