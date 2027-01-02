// Browser checks for the live dashboard and its separate evidence views.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.resolve(process.env.FLOW_SITE_DIR || "site");
const mime = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml",
  ".png": "image/png", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  const file = path.resolve(root, "." + pathname + (pathname.endsWith("/") ? "index.html" : ""));
  if (!file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404).end(); return; }
    res.writeHead(200, { "Content-Type": mime[path.extname(file)] || "application/octet-stream" }); res.end(data);
  });
});
async function verify(browser, origin, viewport) {
  console.log(`Checking ${viewport.width}px viewport`);
  const context = await browser.newContext({ viewport, hasTouch: viewport.width < 700, locale: "en-US" });
  const today = new Date().toISOString().slice(0, 10);
  const day = n => new Date(Date.parse(today + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
  const now = Date.now(), hour = n => new Date(now + n * 3600000).toISOString();
  const prs = {}, runs = {}, reviews = {}, issues = { 1: { number: 1, state: "open", version: "0.8.18", labels: ["bug"] } };
  for (let i = 1; i <= 40; i++) {
    prs[i] = { number: i, created: day(-i) + "T00:00:00Z", merged: day(-i) + "T03:00:00Z",
      state: "closed", version: "0.8.18", issue_labels: ["bug"] };
    runs[i] = { id: i, created: day(-i) + "T00:00:00Z", event: "pull_request", scope: "product",
      status: "completed", conclusion: "success", facts: { minutes: 60, job_minutes: 60, wall: 20,
        wait: [2], wait_unknown: 0, failed_groups: {} } };
  }
  for (let i = 101; i <= 131; i++) {
    prs[i] = { number: i, title: "Review " + i, state: "open", updated: day(-2) + "T00:00:00Z", version: "0.9.0" };
    reviews[i] = { updated: prs[i].updated, state: "unrequested" };
  }
  // One PR in each neutral/ambiguous review state so the queue bar must keep them visually distinct.
  prs[132] = { number: 132, title: "Review 132", state: "open", draft: true, updated: day(-2) + "T00:00:00Z", version: "0.9.0" };
  reviews[132] = { updated: prs[132].updated, state: "unrequested" };
  prs[133] = { number: 133, title: "Review 133", state: "open", updated: day(-2) + "T00:00:00Z", version: "0.9.0" };
  reviews[133] = { updated: prs[133].updated, state: "requested_first", requested_at: day(-1) + "T00:00:00Z" };
  prs[134] = { number: 134, title: "Review 134", state: "open", updated: day(-2) + "T00:00:00Z", version: "0.9.0" };
  runs[1].facts.failed_groups = { "CI Success": 1, Clippy: 1 };
  runs[2].facts.gate_failures = 2;
  runs[2].facts.failed_groups_version = 4;
  runs[2].conclusion = "failure";
  runs[5].facts.failed_groups = { unmappedJob: 2 };
  runs[5].facts.unmapped_failures = { "Custom <check>": 2 };
  runs[3].facts.failed_groups = { Other: 1 };
  runs[4].conclusion = "cancelled";
  const data = {
    ci: { runs, complete: true, through: new Date().toISOString() },
    prs: { prs, issues, complete: { prs: true, issues: true }, through: new Date().toISOString(), gates: [] },
    reviews: { reviews, complete: true },
    routing: { runs: { 1: { id: 1, created: day(-2) + "T00:00:00Z", scope: "process", complete: true,
      scope_basis: "validated-workflow-domains", heavy_started: 2, missing_required: ["CI Success"] },
      2: { id: 2, created: day(-3), scope: "process", complete: true,
        scope_basis: "historical-paths", routing_mode: "shell-basic", heavy_started: 0, missing_required: [],
        before_source: "scope_log", before: "a".repeat(40), sha: "b".repeat(40), changed_files: 4,
        shell_blob: "c".repeat(40), workflow_blob: "d".repeat(40), required: ["Change scope", "CI Success"] },
      4: { id: 4, created: day(-2), scope: "historical", complete: true, scope_basis: "historical-paths",
        routing_mode: "shell-scoped", before_source: "scope_log", before: "e".repeat(40), sha: "f".repeat(40),
        shell_blob: "c".repeat(40), workflow_blob: "d".repeat(40), changed_files: 5 },
      5: { id: 5, created: day(-2), complete: true, scope: "product", scope_basis: "validated-workflow-domains" },
      3: { id: 3, created: day(-1), complete: false } }, complete: true,
      through: new Date().toISOString() },
    interventions: { events: [4, 3, 2, 1].map((n, i) => ({ number: 900 + i, title: "Change " + i,
      merged: day(-n) + "T00:00:00Z", targets: ["effort", "routing"], target_basis: "declared", target_issues: [900 + i] })) },
    dependencies: { history: [] }, resources: { history: [], artifact_complete: true, by_run: {} },
    local: { records: [] }, owners: { runs: {} }, lifecycle: { prs: {}, issues: {}, complete: true },
    tokens: { scope: "alopex-db", generated_at: new Date().toISOString(),
      coverage: { turns: 40, measured_turns: 36, total_work: 4000, attributed_work: 3600,
        issue_work: 2000, category_work: 1600, unattributed_work: 400,
        repository_work: 3600, repository_unassigned_work: 400, attribution_rate: .9 },
      providers: [{ provider: "Codex", work: 1800, machine: "private-machine", thread: "private-thread",
        issues: [{ number: 42, work: 800, tiers: { confirmed: 600, allocated: 150, estimated: 50 }, title: "private-thread" }],
        categories: [{ key: "design", work: 250 }],
        instructions: [{ at: hour(-6), action: "implement", issue: 42, body: "private-thread" }],
        daily: [{ date: day(-4), work: 250, landed_issues: 0, landed_commits: 1 },
          { date: day(-2), work: 800, landed_issues: 1, landed_commits: 2,
            landed_issue_refs: [{ repo: "alopex", number: 42 }],
            landed_commit_refs: [{ repo: "alopex", sha: "a".repeat(40) }, { repo: "alopex-db.github.io", sha: "b".repeat(40) }] }],
        limit_windows: [{ kind: "five_hour", unit: "messages", used: 60, limit: 100,
          started_at: hour(-2), observed_at: hour(0), resets_at: hour(3), observations: 3, pace_per_hour: 30 },
        { kind: "weekly", window_id: "shared", unit: "credits", used: 40, started_at: hour(-20), observed_at: hour(-2), resets_at: hour(148), shared: true },
        { kind: "monthly", window_id: "monthly-primary", unit: "percent", used: 32, limit: 100,
          started_at: hour(-384), pace_started_at: hour(-6), observed_at: hour(0), resets_at: hour(360), observations: 2, pace_percent_per_hour: .0833 },
        { kind: "daily", unit: "messages", used: 30, limit: 100,
          started_at: hour(-30), observed_at: hour(-26), resets_at: hour(-6) }],
        limit_events: [{ kind: "usage_drop", observed_at: day(-3) + "T12:00:00Z", window_id: "monthly-primary", id: "codex-recovery", recovered: true,
          window_kind: "monthly", unit: "percent", cause: "extra_grant", before: { used: 65 }, after: { used: 32 } },
        { kind: "reset_shift", observed_at: hour(-1), window_id: "shared", window_kind: "weekly", unit: "credits",
          shared: true, before: { resets_at: hour(148) }, after: { resets_at: hour(170) } }],
        sessions: { context_used: 12000, context_capacity: 32000, handovers: 2, dead: 1, name: "private-thread",
          active_24h: 0, active_7d: 4, ready: 3, stopped: 2, archived: 1, threads: 8, observed_at: hour(0) } },
      { provider: "Claude", work: 500, issues: [{ number: 43, work: 250 }], categories: [], sessions: { handovers: 0 },
        // Two same-kind windows that differ only by scope, one of them exhausted.
        limit_windows: [{ kind: "weekly", unit: "percent", used: 100, limit: 100, shared: false,
          started_at: hour(-20), observed_at: hour(-1), resets_at: hour(100), observations: 3, pace_percent_per_hour: 2 },
        { kind: "weekly", unit: "percent", used: 0, limit: 100, shared: true, observed_at: hour(-1) }],
        limit_events: [{ kind: "window_change", observed_at: day(-3) + "T13:00:00Z", before: { duration_mins: 300 },
          after: { duration_mins: 240 }, cause: "private-thread" }] },
      { provider: "Grok", work: 0,
        daily: [{ date: day(-2), work: 0, landed_issues: 1, landed_issue_refs: [{ repo: "alopex", number: 43 }] }] },
      { provider: "private-machine", work: 100 }],
      work_transitions: [
        { kind: "reassign", at: day(-3) + "T09:00:00Z", from_provider: "codex", to_provider: "claude",
          issue: 42, repo: "alopex", resumed_at: day(-3) + "T10:15:00Z", limit_event_id: "codex-recovery", actor: "private-thread" },
        { kind: "handover", at: day(-3) + "T08:00:00Z", from_provider: "codex", to_provider: "gemini", category: "review" },
        { kind: "reserve", at: day(-3) + "T07:00:00Z", from_provider: "grok", category: "design" }
      ],
      efficiency_events: [{ date: day(0), kind: "skill", skills_changed: 4 },
        { date: day(-2), kind: "skill", provider: "codex", pr: 56, title: "private-thread",
        applied_date: day(-3), changed_by_provider: "claude", skills_changed: 2, commits: 3, skill_names: ["verification", "../secret"], expected_effects: ["work_per_token"] },
        { date: day(-2), kind: "skill", provider: "grok", pr: 57 },
        { date: day(-4), kind: "skill", skills_changed: 0, commits: 3 }],
      daily: [
        { date: day(-4), work: 500, issue_work: 250, category_work: 0, residual_work: 250, turns: 4, measured_turns: 4, landed_issues: 1, landed_commits: 1 },
        { date: day(-2), work: 1000, issue_work: 800, category_work: 100, residual_work: 100, turns: 8, measured_turns: 8, landed_issues: 3, landed_commits: 4 }
      ],
      issues: [
        { number: 42, title: "Token attribution", state: "open", work: 1100, estimated_work: 100,
          landed_work: 600, unlanded_work: 600, turns: 9, prs: 2, commits: 2,
          tiers: { confirmed: 700, allocated: 400, estimated: 100 }, last_activity_at: day(-1) + "T00:00:00Z",
          daily: [{ date: day(-2), work: 700, estimated_work: 100, turns: 8 }] },
        { number: 43, title: "Older token work", state: "closed", work: 1000, estimated_work: 0,
          landed_work: 1000, unlanded_work: 0, turns: 10, prs: 1, commits: 1,
          tiers: { confirmed: 1000, allocated: 0, estimated: 0 }, last_activity_at: day(-40) + "T00:00:00Z",
          daily: [{ date: day(-40), work: 550, turns: 6 }, { date: day(-4), work: 250, turns: 4 }] }
      ],
      commits: [
        { sha: "a".repeat(40), subject: "Measure token attribution", pr: 55, issues: [42], work: 600, turns: 5,
          tier: "confirmed", source: "hook", committed_at: day(-1) + "T01:00:00Z" },
        { sha: "b".repeat(40), repo: "alopex-db.github.io", subject: "Split multi-issue work", pr: 56, issues: [42, 43], work: 300, turns: 3,
          tier: "allocated", source: "github", committed_at: day(-2) + "T01:00:00Z" }
      ],
      categories: [
        { key: "shared", work: 400, estimated_work: 0, turns: 4,
          tiers: { confirmed: 300, allocated: 100, estimated: 0 } },
        { key: "investigation", work: 200, estimated_work: 50, turns: 2,
          tiers: { confirmed: 50, allocated: 100, estimated: 50 } },
        { key: "design", work: 250, estimated_work: 0, turns: 3,
          tiers: { confirmed: 200, allocated: 50, estimated: 0 } },
        { key: "visualization", work: 200, estimated_work: 0, turns: 2,
          tiers: { confirmed: 200, allocated: 0, estimated: 0 } },
        { key: "release", work: 250, estimated_work: 0, turns: 3,
          tiers: { confirmed: 250, allocated: 0, estimated: 0 } },
        { key: "ci", work: 150, estimated_work: 0, turns: 2,
          daily: [{ date: day(-4), work: 0 }, { date: day(-2), work: 40 }],
          tiers: { confirmed: 150, allocated: 0, estimated: 0 } },
        { key: "review", work: 150, estimated_work: 0, turns: 2,
          daily: [{ date: day(-4), work: 0 }, { date: day(-2), work: 50, estimated_work: 10 }],
          tiers: { confirmed: 150, allocated: 0, estimated: 0 } }
      ],
      repositories: [
        { repo: "alopex", work: 2400, estimated_work: 100, turns: 24 },
        { repo: "alopex-db.github.io", work: 900, estimated_work: 50, turns: 8 },
        { repo: "docs", work: 300, estimated_work: 0, turns: 3 }
      ],
      repository_unassigned: { work: 400, turns: 5 }, unattributed: { work: 400, turns: 4 } }
  };
  data.local.work_evidence = {status:"ok", records:[
    {work_id:"work-one",attempt_id:"a1",agent_id:"codex-explicit",pr:55,title:"Sample implementation",kind:"implementation",difficulty:"medium",risk:"low",started_at:hour(-48),ended_at:hour(-47),elapsed_seconds:3661,tokens:1234567,cost:.004,currency:"USD",cost_basis:"api_estimate",interventions:[],acceptance_result:"accepted",acceptance_basis:"merged_ci",human_review_submissions:0},
    {work_id:"work-two",attempt_id:"a1",agent_id:"reviewer-explicit",pr:56,title:"Sample fix",kind:"fix",difficulty:"high",risk:"medium",started_at:hour(-48),acceptance_result:"pending"},
    {work_id:"work-three",attempt_id:"a1",agent_id:"codex-explicit",pr:57,title:"Measured zero",kind:"test",difficulty:"low",risk:"low",started_at:hour(-48),tokens:0,cost:0,currency:"USD",elapsed_seconds:0,interventions:[],acceptance_result:"accepted"}
  ],history:Object.fromEntries([55,56,57].map(pr=>[String(pr),{created_at:hour(-48),recorded:true}]))};
  data.local.cost_estimate = {schema:"flow-t3-usage-v1",currency:"USD",cost_basis:"api_estimate",
    source_updated_at:new Date().toISOString(),session_counts_as_of:day(0),
    provider_session_counts:{"30":{codex:63,grok:4,muse:4,claude:3}},daily:[{
      date:day(-1),work_tokens:29837492,priced_tokens:1477874666,unpriced_tokens:2764146,
      priced_turns:9918,unpriced_turns:4,api_estimate_usd:142.4605,
      input_usd:110,output_usd:25,cache_read_usd:6,cache_write_usd:1.4605,
      providers:{codex:{work_tokens:24998971,api_estimate_usd:117.9272,priced_turns:9915},
        grok:{work_tokens:2764146,unpriced_turns:4},muse:{work_tokens:2028926,api_estimate_usd:22.2061,priced_turns:2},
        claude:{work_tokens:45449,api_estimate_usd:2.3272,priced_turns:1}}
    }]};
  let unavailable = new Set(), legacyStreams = new Set();
  await context.route("**/*", async route => {
    const u = new URL(route.request().url());
    if (u.origin === origin) return route.continue();
    if (u.hostname === "raw.githubusercontent.com" && u.pathname.includes("/live/v2/")) {
      const name = u.pathname.split("/").pop().split("-")[0];
      if (unavailable.has(name)) return route.abort();
      if (legacyStreams.has(name)) return route.fulfill({ status: 404, headers: { "access-control-allow-origin": "*" } });
      return route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" },
        body: JSON.stringify({ schema: "flow-live-v2", stream: name, definition: require("../docs/assets/javascripts/flow-live-core.js").definitions[name],
          status: name === "tokens" ? "complete" : name === "owners" ? "partial" : "ok",
          attempted_at: new Date().toISOString(),
          ...(name === "tokens" ? { last_complete_success_at: new Date().toISOString() } :
            { last_success_at: name === "owners" ? null : new Date().toISOString() }),
          data: data[name] }) });
    }
    if (u.hostname === "raw.githubusercontent.com" && u.pathname.includes("/live/v1/")) {
      const name = u.pathname.split("/").pop().replace(".json", "");
      return route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" },
        body: JSON.stringify({ schema: "flow-live-v1", stream: name, status: "ok",
          attempted_at: new Date().toISOString(), data: data[name] }) });
    }
    return route.abort();
  });
  const page = await context.newPage(), errors = [];
  page.setDefaultTimeout(60000);
  page.setDefaultNavigationTimeout(60000);
  page.on("pageerror", e => errors.push(e.message));
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      const expanded = document.querySelector(".flow-overview-expanded");
      if (expanded && !expanded.open) expanded.open = true;
    });
    observer.observe(document, { childList: true, subtree: true });
  });
  const url = origin + "/development/flow/?lang=en";
  try {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    const live = page.locator("#flow-live");
    await live.locator(".flow-live-card").nth(3).waitFor();
    console.log("Dashboard loaded");
    const overviewUsage = live.locator("#overview-usage .token-usage-summary");
    await overviewUsage.waitFor();
    assert.equal(await overviewUsage.locator(".usage-current-value > .usage-value-unit").count(), 1,
      "the work-token unit is separate from the primary number");
    assert.equal(await overviewUsage.locator(".usage-totals .usage-total-card").count(), 2,
      "Totals keeps two stacked-label metric cards");
    assert.equal(await overviewUsage.locator(".flow-source-freshness, .flow-source-freshness-group, .usage-period-note").count(), 0,
      "freshness and period dates do not precede the current usage value");
    assert.equal(await live.locator(".flow-overview-toolbar .flow-source-freshness").count(), 0,
      "overview does not list source timestamps beside the title");
    assert.equal(await live.locator(".flow-source-freshness, .flow-source-freshness-group, .flow-area-freshness").count(), 0,
      "no section repeats an acquisition time; exact times live in the data-sources view");
    assert.doesNotMatch(await live.locator(".flow-live-body").innerText(), /Source updated|last attempt \d{4}-|\d{4}-\d\d-\d\d \d\d:\d\d UTC/,
      "overview sections carry no acquisition timestamps");
    await overviewUsage.getByRole("button", { name: "Limits", exact: true }).click();
    await overviewUsage.locator("[aria-label='Usage period']").waitFor({ state: "detached" });
    assert.equal(await overviewUsage.locator("[aria-label='Usage period']").count(), 0,
      "limit observations have no ineffective usage-period selector");
    await overviewUsage.locator(".usage-limit-card").first().waitFor();
    const limitNames = await overviewUsage.locator(".usage-limit-name").allInnerTexts();
    const claudeWeekly = limitNames.filter(name => /Claude/.test(name) && /Weekly window/.test(name));
    assert.equal(claudeWeekly.length, 2, "same-kind windows both stay visible");
    assert.equal(new Set(claudeWeekly).size, 2, "same-provider, same-kind cards are named apart");
    assert.ok(claudeWeekly.some(name => /Individual/.test(name)) && claudeWeekly.some(name => /Shared/.test(name)),
      "cards name their individual or shared scope");
    const claudeExhausted = overviewUsage.locator(".usage-limit-card", { hasText: "Individual" })
      .filter({ hasText: "Claude" });
    assert.match(await claudeExhausted.locator(".usage-limit-state-label").innerText(), /Limit reached/,
      "an exhausted window says the limit was reached");
    assert.equal(await overviewUsage.locator(".usage-limit-state-label", { hasText: /^Ahead$/ }).count(), 0,
      "the old unexplained Ahead label is gone");
    for (const label of await overviewUsage.locator(".usage-limit-state").all())
      assert.ok(((await label.getAttribute("title")) || "").length > 20, "every limit state explains its meaning");
    await overviewUsage.getByRole("button", { name: "Tokens", exact: true }).click();
    const toolbar = live.locator(".flow-overview-toolbar");
    assert.equal(await toolbar.getByText("Display period", { exact: true }).count(), 1);
    await toolbar.getByText("Comparison filters", { exact: true }).click();
    assert.equal(await toolbar.locator(".flow-live-filters").evaluate(e => e.open), true);
    await toolbar.getByText("Comparison filters", { exact: true }).click();
    assert.equal(await live.locator(".flow-overview-tile").count(), 4);
    const previewDir = process.env.FLOW_PREVIEW_DIR || "flow-preview";
    fs.mkdirSync(previewDir, { recursive: true });
    if (viewport.width < 700) {
      await page.setViewportSize({ ...viewport, width: 320 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
      await page.setViewportSize(viewport);
    }
    await page.screenshot({ path: path.join(previewDir, (viewport.width > 700 ? "desktop" : "mobile") + ".png"), fullPage: true });
    // Full-page capture can trigger a resize and the dashboard redraw is debounced.
    await page.waitForTimeout(500);
    assert.equal(await page.locator("#flow-static:visible, .flow-live-archive, .flow-history").count(), 0);
    assert.equal(await page.locator("#cohort-comparison").count(), 1);
    assert.equal(await live.locator(".flow-live-card").nth(1).locator(".flow-live-marker").count(), 2,
      "adjacent intervention markers are grouped");
    assert.equal(await live.locator(".flow-live-body :is(table:not(.flow-merge-details table), ul, ol, .flow-live-failure-row, .flow-failure-evidence, details:not(.flow-live-filters, .flow-live-status, .flow-merge-details, .flow-overview-evidence, .flow-overview-expanded, .flow-index-study, .usage-breakdown), :not(.flow-merge-details) > table)").count(),
      0, "keep record lists and disclosures off the dashboard");
    assert.equal(await live.locator(".flow-live-body :is(.flow-index-study, .usage-breakdown)[open]").count(),
      0, "comparison and provider details start collapsed");
    assert.equal(await live.locator("#routing-impact .flow-live-marker").count(), 0);
    assert.match(await live.locator("#routing-impact .flow-area-header h2").innerText(), /Process-only main pushes/);
    const judgments = live.locator(".flow-route-judgment");
    assert.equal(await judgments.count(), 3);
    assert.match(await judgments.nth(0).innerText(), /1\/2[\s\S]*Product checks started · 30d/);
    assert.match(await judgments.nth(1).innerText(), /1\/2[\s\S]*Required success unconfirmed · 30d[\s\S]*CI Success/);
    assert.match(await judgments.nth(2).innerText(), /2[\s\S]*Verified process/);
    const chart = live.locator(".flow-route-days");
    assert.equal(await live.locator("#routing-impact .flow-live-distribution").count(), 0);
    const strips = chart.locator(".flow-route-strip");
    assert.equal(await strips.count(), 3);
    assert.equal(await chart.locator(".flow-route-strip > span").count(), 90);
    const legend = chart.locator(".flow-route-legend").first();
    assert.deepEqual(await legend.locator("a").allTextContents(), [
      "Process · product checks 1", "Process · no product checks 1", "Product changes 1",
      "Legacy production route 1", "Unverified 1"
    ]);
    assert.equal(await live.locator(".flow-route-summary").count(), 0);
    assert.equal(await live.locator(".flow-shared-key").count(), 1);
    const merge = live.locator(".flow-merge-card");
    assert.match(await merge.innerText(), /Current P50[\s\S]*3 h[\s\S]*n=7[\s\S]*No declared change/);
    assert.match(await merge.locator(".flow-merge-comparison").innerText(), /No change/);
    assert.equal(await merge.locator(":scope > svg .flow-live-accel, :scope > svg .flow-live-positive").count(), 0);
    assert.equal(await merge.locator(".flow-merge-details").evaluate(n => n.open), false);
    const stats = live.locator(".flow-live-card .flow-note-button").first();
    await stats.focus();
    assert.match(await live.locator(".flow-live-card [role=tooltip]:visible").innerText(), /n=7.*n=7/);
    await page.keyboard.press("Escape");
    const colors = await chart.locator(".flow-route-mix > span").evaluateAll(bars =>
      bars.map(bar => getComputedStyle(bar).backgroundColor));
    assert.equal(new Set(colors).size, 5);
    const stack = strips.first().locator(":scope > span").nth(28);
    assert.equal(await stack.locator("span").count(), 1);
    assert.ok(await stack.evaluate(n => Math.abs(n.offsetHeight -
      Array.from(n.children).reduce((h, bar) => h + bar.getBoundingClientRect().height, 0)) < 1));
    assert.equal(await chart.locator(".flow-route-thin").locator(":scope > span").nth(28).locator(".flow-route-missing").count(), 1);
    assert.equal(await chart.locator(".flow-route-strip .flow-route-unknown").count(), 1);
    assert.equal(await chart.locator(".flow-route-strip .flow-route-missing").count(), 1);
    const summary = chart.locator(".flow-route-day-summary");
    assert.deepEqual(await summary.locator("span").allTextContents(),
      ["Process 1 (started 1, unconfirmed 1)", "Product changes 1", "Legacy production route 1"]);
    assert.match(await summary.getByRole("link").innerText(), /Total 3/);
    const status = chart.getByRole("status");
    assert.equal(await status.getAttribute("aria-atomic"), "true");
    assert.match(await status.innerText(), /Total 3.*product jobs started 1\/1.*no product jobs started 0.*Product changes 1.*Legacy production route 1.*Unverified 0.*required success unconfirmed 1\/1/);
    const slider = chart.getByRole("slider");
    assert.equal(await slider.getAttribute("aria-describedby"), await status.getAttribute("id"));
    assert.equal(await status.getAttribute("aria-live"), "polite");
    const prev = chart.getByRole("button", { name: "Previous day" });
    const next = chart.getByRole("button", { name: "Next day" });
    for (const control of [prev, slider, next]) {
      const box = await control.boundingBox();
      assert.ok(box.width >= 44 && box.height >= 44);
    }
    const tickBoxes = await chart.locator(".flow-route-axis span:visible").evaluateAll(ticks =>
      ticks.map(t => { const b = t.getBoundingClientRect(); return { left: b.left, right: b.right }; }));
    assert.ok(tickBoxes.length >= 3 && tickBoxes.every((box, i) => !i || tickBoxes[i - 1].right < box.left),
      "Route axis at " + viewport.width + "px: " + JSON.stringify(tickBoxes));
    if (viewport.width < 700) {
      await prev.tap();
      assert.equal(await slider.inputValue(), "27");
      await next.tap();
      assert.equal(await slider.inputValue(), "28");
    }
    await slider.focus();
    await page.keyboard.press("ArrowLeft");
    assert.deepEqual(await summary.locator("span").allTextContents(), ["Process 1 (started 0, unconfirmed 0)"]);
    assert.match(await status.innerText(), /product jobs started 0\/1.*no product jobs started 1/);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    assert.match(await status.innerText(), /Total 1.*Product changes 0.*Legacy production route 0.*Unverified 1.*No verified process runs/);
    assert.deepEqual(await summary.locator("span").allTextContents(), ["Unverified 1"]);
    const cdp = await context.newCDPSession(page);
    // Chromium can update its accessibility tree after the DOM input handler.
    // Wait for the described-by text to reflect the selected date.
    let accessibleSlider;
    const expectedDescription = await status.innerText();
    for (let attempt = 0; attempt < 50; attempt++) {
      const { nodes } = await cdp.send("Accessibility.getFullAXTree");
      accessibleSlider = nodes.find(n => n.role.value === "slider" && n.name.value === "CI date (UTC)");
      if (accessibleSlider?.description?.value === expectedDescription) break;
      await page.waitForTimeout(100);
    }
    assert.equal(accessibleSlider?.description?.value, expectedDescription);
    await cdp.detach();
    assert.ok(await next.isDisabled());
    await page.keyboard.press("Home");
    assert.ok(await prev.isDisabled());
    assert.match(await summary.innerText(), /0 runs/);
    assert.equal(await summary.locator("a").count(), 0);
    assert.match(await status.innerText(), /Total 0.*Product changes 0.*Unverified 0/);
    assert.doesNotMatch(await chart.locator("[aria-live]").innerText(), /0%/);
    await page.keyboard.press("End");
    assert.equal(await slider.inputValue(), "29");
    assert.ok(await chart.evaluate(n => n.scrollWidth <= n.clientWidth + 1));
    const failurePanel = live.locator("#recent-ci-failures");
    assert.match(await failurePanel.innerText(), /All failures/);
    assert.equal(await failurePanel.locator(".flow-failure-delta.up").last().innerText(), "+16.7 · Worse");
    const cells = failurePanel.locator(".flow-failure-grid");
    assert.doesNotMatch(await cells.innerText(), /1\/6/);
    const units = failurePanel.locator(".flow-failure-unit").getByRole("button");
    if (viewport.width < 700) await units.tap(); else await units.press("Enter");
    assert.match(await cells.innerText(), /1\/6/);
    await units.click();
    await failurePanel.locator("a[href*='bucket=gateOnly']").click();
    await page.locator(".flow-details-table tbody tr").first().waitFor();
    assert.equal(await page.locator(".flow-details-table tbody tr").count(), 1);
    assert.match(await page.locator(".flow-details-table tbody").innerText(), /run 2.*failure.*× 2/);
    await page.getByRole("link", { name: "← Dashboard" }).click();
    assert.equal(await failurePanel.locator("details, .flow-live-failure-row").count(), 0);
    assert.doesNotMatch(await failurePanel.innerText(), /Legacy classification pending|Unmapped job|Other/);
    const outcomes = live.locator(".flow-live-card").last();
    assert.match(await outcomes.innerText(), /Cancelled 1/);
    assert.equal(await live.locator(".flow-overview-tile").count(), 4);
    await live.locator('[data-live-focus="display-7"]').click();
    await live.locator('[data-live-focus="display-7"][aria-pressed="true"]').waitFor();
    assert.equal(await live.locator(".flow-overview-tile").count(), 4);
    await live.locator('[data-live-focus="display-30"]').click();
    await live.locator('[data-live-focus="display-30"][aria-pressed="true"]').waitFor();
    await live.locator("#routing-impact a[href*='state=historical']").click();
    await page.locator(".flow-details-table tbody tr").first().waitFor();
    assert.match(await page.locator(".flow-details-table tbody").innerText(), /shell-scoped.*5 files/);
    await page.getByRole("link", { name: "← Dashboard" }).click();
    await live.locator("#routing-impact a[href*='condition=process']").click();
    await page.locator(".flow-details-table tbody tr").first().waitFor();
    assert.match(await page.locator(".flow-details-table tbody").innerText(), /shell-basic.*Required Change scope, CI Success/);
    await page.getByRole("link", { name: "← Dashboard" }).click();
    await failurePanel.locator(".flow-drill").click();
    await live.locator(".flow-details-view .flow-failure-evidence").waitFor();
    assert.match(await live.locator(".flow-failure-evidence").innerText(), /Clippy/);
    await page.getByText("Custom <check> × 2", { exact: false }).first().waitFor();
    await page.getByRole("link", { name: "← Dashboard" }).click();
    await failurePanel.locator(".flow-drill").click();
    await live.locator("a[href*='group=gateOnly']").click();
    await page.locator(".flow-details-table tbody tr").first().waitFor();
    assert.equal(await page.locator(".flow-details-table tbody tr").count(), 1);
    await page.getByRole("link", { name: "← Dashboard" }).click();
    await live.locator("#routing-impact .flow-route-markers button").first().click();
    await live.locator("#routing-impact").getByRole("button", { name: /^Changes / }).click();
    assert.equal(await page.locator("dialog[open]").count(), 1);
    await page.keyboard.press("Escape");
    assert.equal(await live.locator("#routing-impact .flow-note-button").count(), 0);
    assert.equal(await live.locator(".flow-slice-note").count(), 0);
    assert.doesNotMatch(await live.locator("#cohort-comparison").innerText(),
      /No version or linked issue|Linked issue without a version|incomplete observations are withheld|Cells cannot be summed|Push inventory incomplete|Showing a previous observation/);
    const plot = live.locator(".flow-live-card svg[data-live-focus]").first();
    await plot.focus(); await page.keyboard.press("ArrowLeft");
    assert.equal(await live.locator(".flow-live-inspect:visible").count(), 1);
    const queue = live.locator("#next-release-work");
    const savedScheme = await page.evaluate(() => document.body.getAttribute("data-md-color-scheme"));
    for (const scheme of ["slate", "default"]) {
      const paint = await queue.locator(".flow-live-distribution").first().evaluate((bar, scheme) => {
        document.documentElement.setAttribute("data-md-color-scheme", scheme);
        document.body.setAttribute("data-md-color-scheme", scheme);
        const saturation = ([r, g, b]) => {
          r /= 255; g /= 255; b /= 255;
          const max = Math.max(r, g, b), min = Math.min(r, g, b), light = (max + min) / 2, d = max - min;
          return d === 0 ? 0 : (light > .5 ? d / (2 - max - min) : d / (max + min));
        };
        const opaque = css => [...String(css).matchAll(/rgba?\(([^)]+)\)/g)].map(m =>
          m[1].split(/[,\s/]+/).filter(Boolean).map(Number)).filter(c => c.length < 4 || c[3] > .2);
        const described = style => {
          const colors = opaque(style.backgroundColor + " " + style.backgroundImage);
          return { image: style.backgroundImage, sat: colors.map(saturation),
            gray: colors.length > 0 && colors.every(c => saturation(c) < .35) };
        };
        const luminance = ([r, g, b]) => {
          const lin = v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; };
          return .2126 * lin(r) + .7152 * lin(g) + .0722 * lin(b);
        };
        const contrast = (a, b) => (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
        let surface = document.body;
        while (surface && !opaque(getComputedStyle(surface).backgroundColor).length) surface = surface.parentElement;
        const pageL = luminance(opaque(getComputedStyle(surface || document.body).backgroundColor)[0]);
        const segments = [...bar.children];
        const fills = segments.map(n => described(getComputedStyle(n)));
        const rgb = n => opaque(getComputedStyle(n).backgroundColor)[0];
        const neighbours = segments.slice(1).map((n, i) => [segments[i], n]).filter(pair =>
          pair.every(s => getComputedStyle(s).backgroundImage === "none"))
          .map(([a, b]) => Math.hypot(...rgb(a).map((v, i) => v - rgb(b)[i])));
        const keys = [...bar.nextElementSibling.children].map(i => described(getComputedStyle(i, "::before")));
        return { neighbours, grays: fills.filter(f => f.gray).length, keyGrays: keys.filter(k => k.gray).length,
          patterned: fills.filter(f => f.image.includes("gradient")).length, count: segments.length,
          distinct: new Set(fills.map(f => f.image + "|" + f.sat.map(s => s.toFixed(2)).join(","))).size,
          keyDistinct: new Set(keys.map(k => k.image + "|" + k.sat.map(s => s.toFixed(2)).join(","))).size,
          solid: fills.map((_, i) => getComputedStyle(segments[i])).filter(s => s.backgroundImage === "none")
            .map(s => contrast(luminance(opaque(s.backgroundColor)[0]), pageL)) };
      }, scheme);
      assert.equal(paint.count, 4, scheme + ": review queue shows every populated state");
      assert.equal(paint.distinct, paint.count, scheme + ": no two review states share one fill");
      assert.equal(paint.keyDistinct, paint.count, scheme + ": legend swatches stay distinct");
      assert.equal(paint.patterned, 2, scheme + ": draft and unknown keep colored patterns");
      assert.equal(paint.grays, 0, scheme + ": no gray review segment, including patterned grays");
      assert.equal(paint.keyGrays, 0, scheme + ": legend swatches are not gray");
      assert.ok(paint.neighbours.every(d => d >= 60), scheme + ": adjacent solid fills differ: " + paint.neighbours);
      assert.ok(paint.solid.every(c => c >= 3), scheme + ": solid fills keep 3:1 against the page: " + paint.solid);
    }
    await page.evaluate(scheme => {
      if (scheme) {
        document.documentElement.setAttribute("data-md-color-scheme", scheme);
        document.body.setAttribute("data-md-color-scheme", scheme);
      }
    }, savedScheme);
    const review = live.locator("#next-release-work a[href*='view=reviews'][href*='state=unrequested']").first();
    await review.click();
    await page.getByRole("heading", { name: "PR review states" }).waitFor();
    assert.equal(await page.locator(".flow-details-table tbody tr").count(), 25);
    await page.getByRole("button", { name: "Next" }).click();
    assert.equal(await page.locator(".flow-details-table tbody tr").count(), 6);
    await page.getByRole("searchbox").fill("131");
    assert.equal(await page.locator(".flow-details-table tbody tr").count(), 1);
    assert.equal(await page.locator(".flow-details-table a").getAttribute("href"), "https://github.com/alopex-db/alopex/pull/131");
    await page.getByRole("link", { name: "← Dashboard" }).click();
    await live.locator(".flow-live-card").first().waitFor();
    await page.goto(url + "&view=effects");
    const tokenPanel = live.locator("#token-work"), tokenDetails = live.locator("#token-work-detail");
    const tokenEvidence = live.locator("#token-evidence"), tokenNav = page.locator(".flow-dashboard-nav [data-flow-view='tokens']");
    const tokenPlot = tokenPanel.locator(".token-chart-plot"), readout = tokenPanel.locator(".token-chart-readout");
    await tokenEvidence.getByText(/Assignment rate 50% → 90%/).waitFor();
    assert.equal(await tokenEvidence.evaluate(panel => panel.previousElementSibling.matches(".effect-card")), true);
    assert.match(await tokenEvidence.innerText(), /Average daily unattributed residual 250 → 100 work tokens[\s\S]*First vs. latest · 1 observed day each/);
    assert.match(await tokenEvidence.innerText(), /Landed issues \(per million work tokens\) · 2,000 → 3,000[\s\S]*Landed commits \(per million work tokens\) · 2,000 → 4,000/);
    assert.equal(await tokenEvidence.locator("table, svg, .token-chart-plot").count(), 0);
    assert.equal(await tokenPanel.count(), 0);
    await tokenEvidence.getByRole("link", { name: "Open token management →" }).click();
    await live.getByRole("heading", { name: "Development outcomes and usage", exact:true }).waitFor();
    console.log("Outcomes loaded");
    const workTable = live.locator(".work-burden-section");
    const workRows = workTable.locator(".work-burden-table tbody tr");
    await workRows.first().waitFor();
    assert.equal(await workRows.count(), 3, "measured work is listed first and the unmeasured row is in a closed disclosure");
    assert.equal(await workTable.locator(".work-unmeasured[open]").count(), 0);
    // The dashboard is a standalone screen: the current value leads a full-width priority order.
    const screen = await page.evaluate(() => {
      const value = document.querySelector(".work-resource-section .usage-current-value .flow-overview-value");
      const summary = document.querySelector(".work-resource-section .work-outcome-summary");
      const controls = document.querySelector(".work-resource-section .usage-controls");
      const valueBox = value.getBoundingClientRect(), summaryBox = summary.getBoundingClientRect(), controlsBox = controls.getBoundingClientRect();
      return { valueTop: valueBox.top + scrollY, statusGap: summaryBox.top - valueBox.bottom,
        controlsAfterStatus: controlsBox.top >= summaryBox.bottom,
        chrome: document.querySelectorAll("header, aside, .md-header, .md-sidebar, .md-content, .md-footer, .md-typeset, [data-asopi-consent]").length,
        mdClasses: document.querySelectorAll("[class*='md-']").length,
        before: (() => { const out = []; for (const n of document.querySelectorAll("main *")) { if (n === value) break; if (n.closest(".flow-visually-hidden") || !n.checkVisibility()) continue; if (n.children.length === 0 && n.textContent.trim()) out.push(n.textContent.trim()); } return out; })() };
    });
    assert.ok(screen.valueTop <= 48, "the current value is at the top of the screen: " + screen.valueTop);
    assert.ok(screen.statusGap >= 0 && screen.statusGap < 28,"work status follows the current value: " + screen.statusGap);
    assert.equal(screen.controlsAfterStatus, true, "period control follows the decision metrics");
    assert.equal(screen.chrome, 0, "no documentation header, sidebar, article frame, footer or consent banner");
    assert.equal(screen.mdClasses, 0, "no documentation theme classes");
    assert.deepEqual(screen.before, [], "no heading, date or scope text precedes the value");
    assert.equal(await live.locator(".token-usage-summary [aria-label='Usage period']").count(), 1);
    assert.equal(await live.locator(".work-resource-section .work-outcome-summary").evaluate(n =>
      n.closest(".token-usage-summary") !== null), true, "outcome metrics share the full-width usage order");
    assert.equal(await live.locator(".work-resource-section .usage-providers").evaluate(n =>
      n.previousElementSibling.classList.contains("work-outcome-summary")), true, "provider and cost follow work status");
    assert.doesNotMatch(await live.locator(".work-resource-section").innerText(), /Observed PRs with work evidence|作業記録のあるPR|受入根拠は仕事ごとに確認/);
    assert.match(await live.locator(".usage-totals-block").innerText(), /Reference|参考[\s\S]*Total tokens \(including cached\)|総トークン（キャッシュ込み）/);
    assert.equal(await live.locator(".work-global-controls, .work-page-header").count(), 0,
      "no separate page header or second period control above the value");
    assert.equal(await live.locator(".usage-provider-row").first().evaluate(row => {
      const [a, b] = [row.querySelector(".usage-provider-identity"), row.querySelector(".usage-provider-measures")]
        .map(n => n.getBoundingClientRect());
      return Math.round(b.left - a.right) <= row.getBoundingClientRect().width * 0.6;
    }), true, "provider rows are narrow enough that the middle is not left empty");
    assert.doesNotMatch(await live.innerText(), /Codex · Implementation|Claude · Coordination|Agent performance/);
    assert.match(await workTable.innerText(), /Sample implementation[\s\S]*codex-explicit[\s\S]*Accepted/);
    assert.match(await workRows.first().innerText(), /1.23M[\s\S]*<0.01 USD/);
    await workTable.getByRole("link", { name:"Details: Sample implementation", exact:true }).press("Enter");
    await live.locator(".work-exact-detail").waitFor();
    assert.match(await live.innerText(), /1,234,567[\s\S]*0.004 USD[\s\S]*3,661 seconds/);
    await live.getByRole("link", {name:"← Outcomes and usage"}).click();
    await live.getByLabel("Work type", {exact:true}).selectOption("fix");
    assert.equal(await workRows.count(), 1);
    await live.getByLabel("Work type", {exact:true}).selectOption("all");
    assert.equal(await workRows.count(), 3);
    await live.getByRole("button", {name:"Today (UTC)",exact:true}).click();
    await workRows.first().waitFor({state:"detached"});
    assert.equal(await workRows.count(), 0);
    assert.equal(await live.locator(".work-period-label").count(), 0,
      "selected date range is not repeated beneath the single period control");
    await live.getByRole("button", {name:"30d",exact:true}).click();
    assert.equal(await workRows.count(), 3);
    await live.getByRole("button", {name:"Cost",exact:true}).click();
    await live.getByText("Local T3 estimate",{exact:true}).waitFor();
    assert.match(await live.locator(".work-resource-section").innerText(), /Local T3 estimate/);
    await live.locator(".work-usage-exact summary").press("Enter");
    assert.equal(await live.locator(".work-usage-exact").getAttribute("open"), "");
    await live.locator(".work-data-details summary").click();
    assert.match(await live.locator(".work-data-details").innerText(), /Review status checked \(including zero reviews\)/);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),"work page fits viewport");
    await page.getByRole("button", {name:"日本語",exact:true}).click();
    await live.getByRole("heading", {name:"開発成果と使用量",exact:true}).waitFor();
    assert.match(await workTable.innerText(), /1.23M/);
    assert.match(await live.innerText(), /ローカルT3推定/);
    await workTable.getByRole("link", {name:"詳細: Sample implementation",exact:true}).click();
    await live.locator(".work-exact-detail").waitFor();
    assert.match(await live.innerText(), /1,234,567[\s\S]*0.004 USD/);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),"detail fits viewport");
    await live.getByRole("link",{name:"← 開発成果と使用量"}).click();
    await page.locator(".flow-section-links a[href*='process-outcomes']").click();
    await live.getByRole("heading", { name: "開発プロセスの改善度" }).waitFor();
    assert.match(await live.locator("#routing-impact .flow-area-header h2").innerText(), /工程の main 更新/);
    assert.match(await judgments.nth(0).innerText(), /1\/2[\s\S]*製品検証を起動 · 30日/);
    assert.match(await judgments.nth(1).innerText(), /1\/2[\s\S]*必須成功未確認 · 30日[\s\S]*CI Success/);
    assert.match(await chart.locator(".flow-route-legend").first().innerText(), /旧版の製品向け検証経路/);
    assert.match(await status.innerText(), /工程・製品向けジョブ起動あり.*工程・製品向けジョブ起動なし.*製品変更.*旧版の製品向け検証経路.*未検証/);
    assert.doesNotMatch(await summary.innerText(), /未検証 0/);
    if (viewport.width >= 390) assert.ok(await summary.evaluate(n => n.offsetHeight <= 2 * parseFloat(getComputedStyle(n).lineHeight) + 4),
      "selected-day summary fits two lines at 390px and above");
    await live.locator(".flow-live-filters > summary").click();
    await live.locator("[data-overview-version]").selectOption("0.8.18");
    assert.equal(await live.locator(".flow-overview-filtered .flow-slice-facet").count(), 4);
    await page.goto(url + "&view=sources");
    const owner = page.locator(".flow-details-table tbody tr").filter({ hasText: "owners" });
    await owner.getByText("Partial", { exact: true }).waitFor();
    assert.equal(await owner.locator("td").last().innerText(), "—");
    assert.match(await owner.locator("td").first().innerText(), /UTC/);
    data.routing.complete = false;
    await page.goto(url);
    const partial = /3 runs retrieved \(total unknown\)/;
    assert.match(await summary.innerText(), partial);
    assert.match(await status.innerText(), partial);
    assert.match(await summary.getByRole("link").getAttribute("aria-label"), partial);
    await slider.focus();
    await page.keyboard.press("End");
    assert.match(await status.innerText(), /1 run retrieved \(total unknown\)/);
    await page.keyboard.press("Home");
    assert.match(await summary.innerText(), /Run count unavailable/);
    assert.match(await status.innerText(), /Run count unavailable/);
    assert.equal(await summary.locator("a").count(), 0);
    await page.goto(url.replace("lang=en", "lang=ja"));
    assert.match(await summary.innerText(), /取得済み3件（全数未確認）/);
    assert.match(await status.innerText(), /取得済み3件（全数未確認）/);
    await slider.focus();
    await page.keyboard.press("Home");
    assert.match(await summary.innerText(), /実行数未確認/);
    assert.match(await status.innerText(), /実行数未確認/);
    legacyStreams = new Set(Object.keys(data));
    await live.locator(".flow-live-card .flow-outcome-change").first().waitFor();
    await live.locator(".flow-live-status summary").click();
    await live.getByRole("button", { name: "再取得" }).first().click();
    await live.locator(".flow-live-card .flow-outcome-change").first().waitFor({ state: "detached" });
    assert.equal(await live.locator(".flow-live-card .flow-outcome-change").count(), 0);
    assert.doesNotMatch(await live.innerText(), /版・関連 Issue なし|関連 Issue に版なし|取得不足の期間は比較を保留|PR または CI の取得に失敗|main 更新の取得不足/);
    assert.doesNotMatch(await live.innerText(), /旧形式の分類契約/);
    data.routing.complete = true;
    await page.goto(url);
    await live.locator(".flow-live-card").first().waitFor();
    assert.ok(await live.locator(".flow-live-card .flow-outcome-change").count() > 0);
    await live.locator("#routing-impact").getByText("Unverified 5").waitFor();
    assert.equal(await live.locator(".flow-failure-grid.with-change").count(), 1);
    assert.equal(await failurePanel.locator(".flow-failure-delta.up").last().innerText(), "+16.7 · Worse");
    assert.match(await live.locator(".flow-slices").innerText(), /n=7/);
    const modeButtons = live.locator("[data-slice-mode]");
    assert.equal(await modeButtons.count(), 4);
    for (const [i, name] of ["Overall", "By version", "By issue label", "By CI condition"].entries())
      assert.match(await modeButtons.nth(i).innerText(), new RegExp(name + "$"));
    assert.equal(await live.locator('[data-slice-mode][aria-checked="true"]').count(), 1);
    assert.equal(await live.locator('[data-slice-mode][aria-checked="true"]').getAttribute("data-slice-mode"), "version");
    assert.match(await live.locator("[data-slice-mode-help]").innerText(), /up to four versions/);
    assert.match(await live.locator("[data-slice-summary]").innerText(), /By version \u00b7 PR merge time \u00b7/);
    await live.locator('[data-slice-mode="label"]').click();
    assert.equal(await live.locator('[data-slice-mode="label"]').getAttribute("aria-checked"), "true");
    assert.match(await live.locator("[data-slice-mode-help]").innerText(), /per issue label/);
    await live.locator('[data-slice-mode="version"]').click();
    const overlay = live.locator(".flow-slice-overlay");
    assert.equal(await overlay.count(), 1);
    assert.ok(await overlay.locator(".slice-overlay-line").count() >= 2, "thin version series share one chart");
    assert.match(await overlay.locator(".flow-slice-overlay-legend").innerText(), /Overall[\s\S]*0\.8\.18/);
    assert.equal(await live.locator("#cohort-comparison .flow-slice-facet").count(), 1,
      "overlaid groups no longer need one thin card each");
    assert.doesNotMatch(await live.locator("#routing-impact").innerText(), /Legacy routing contract/);
    assert.equal(await plot.getAttribute("viewBox"), "0 0 440 200");
    if (viewport.width < 700) {
      await plot.tap();
      await live.locator(".flow-live-inspect").first().waitFor();
    }
    data.interventions.events.push({ number: 999, title: "Merge change", merged: day(-20) + "T00:00:00Z",
      targets: ["merge"], target_basis: "declared", target_issues: [999] });
    await page.goto(url);
    await live.locator(".flow-merge-card .flow-merge-comparison").getByText(/Before \/ after change/).waitFor();
    assert.match(await live.locator(".flow-merge-comparison").innerText(), /#999[\s\S]*n=14[\s\S]*n=14/);
    Object.values(prs).forEach(p => { if (p.merged) p.created = "invalid"; });
    await page.goto(url);
    await live.locator(".flow-merge-card").getByText(/Missing PR timestamps/).first().waitFor();
    for (const route of ["", "&view=tokens", "&view=effects"]) {
      const tokenRoute = route === "&view=tokens";
      await page.goto(tokenRoute ? origin + "/development/flow/?lang=ja&view=tokens" : url + route);
      await live.waitFor({ state: "visible" });
      if (tokenRoute) {
        assert.match(await live.locator(".usage-current-value").innerText(), /29\.8M/);
        assert.match(await live.locator(".usage-totals-block").innerText(), /1\.48B/);
        const order = await page.evaluate(() => {
          const box = selector => document.querySelector(selector).getBoundingClientRect();
          const value = box(".work-resource-section .usage-current-value");
          const status = box(".work-resource-section .work-outcome-summary");
          const providers = box(".work-resource-section .usage-providers");
          const chart = box(".work-resource-section .usage-daily-plot");
          const links = Array.from(document.querySelectorAll(".flow-section-links a"));
          return { valueTop: value.top, valueLeft: value.left, statusLeft: status.left, statusTop: status.top,
            providersTop: providers.top, chartTop: chart.top,
            navLastRight: links.at(-1).getBoundingClientRect().right, width: innerWidth,
            scrollWidth: document.documentElement.scrollWidth };
        });
        assert.ok(order.valueTop <= 48, "29.8M current value begins at the top of the viewport");
        assert.ok(Math.abs(order.valueLeft - order.statusLeft) < 2, "the current value anchors the left edge of the full-screen priority order");
        assert.ok(order.statusTop < order.providersTop && order.providersTop < order.chartTop,
          "work status, provider and cost, then daily trend follow in priority order");
        assert.ok(order.navLastRight <= order.width + 1, "the final bottom navigation item stays inside the viewport");
        assert.ok(order.scrollWidth <= order.width + 1, "the token view has no horizontal overflow");
        assert.doesNotMatch(await live.locator(".work-resource-section").innerText(),
          /Observed PRs with work evidence|作業記録のあるPR|受入根拠は仕事ごとに確認/);
        if (viewport.width === 1280 || viewport.width === 375) {
          const screenshotDir = process.env.FLOW_TOKEN_SCREENSHOT_DIR || "research/flow-token-priority-jan02";
          fs.mkdirSync(screenshotDir, { recursive: true });
          await page.screenshot({ path: path.join(screenshotDir, `tokens-${viewport.width}.png`) });
        }
      }
      const hierarchy = await live.evaluate(node => Array.from(node.querySelectorAll(
        ".flow-overview-tile, .flow-review-metric, .flow-live-spark, .issue-chart"
      )).map(card => {
        const title = card.querySelector(":scope > h3, :scope > figcaption");
        const value = card.querySelector(".flow-card-number");
        return title && value ? [parseFloat(getComputedStyle(title).fontSize), parseFloat(getComputedStyle(value).fontSize)] : null;
      }).filter(Boolean));
      hierarchy.forEach(([title, value]) => assert.ok(value > title, "current value must exceed card title"));
      const headingOrder = await live.evaluate(node => {
        const sizes = sel => Array.from(node.querySelectorAll(sel))
          .filter(e => e.getClientRects().length).map(e => parseFloat(getComputedStyle(e).fontSize));
        return {
          h1: sizes(".flow-area-header > h1, .flow-details-view > h1"),
          h2: sizes(".flow-area-header > h2, .token-usage-summary h2, .usage-performance h2"),
          h3: sizes(".flow-overview-tile > h3, .token-usage-summary h3, .flow-live-mini > h3")
        };
      });
      if (headingOrder.h1.length && headingOrder.h2.length) {
        assert.ok(Math.min(...headingOrder.h1) >= Math.max(...headingOrder.h2),
          "h1 must not be smaller than h2: " + JSON.stringify(headingOrder));
      }
      if (headingOrder.h2.length && headingOrder.h3.length) {
        assert.ok(Math.min(...headingOrder.h2) > Math.max(...headingOrder.h3),
          "h2 must exceed h3 (no heading hierarchy inversion): " + JSON.stringify(headingOrder));
      }
      const impact = await live.evaluate(node => {
        const value = node.querySelector(".flow-card-number");
        if (!value) return null;
        const size = element => parseFloat(getComputedStyle(element).fontSize);
        return { current: size(value), supporting: Array.from(node.querySelectorAll(
          ".flow-area-header h1, .flow-area-header h2, .usage-controls button, .flow-live-period-switch button, .flow-verdict-label, .usage-limit-name"
        )).filter(e => e.getClientRects().length).map(size) };
      });
      if (impact) impact.supporting.forEach(size => assert.ok(size < impact.current,
        "headings, controls and labels must remain smaller than current readings"));
      const disclosures = await live.locator(".flow-index-study > summary").evaluateAll(nodes => nodes.map(node => ({
        background: getComputedStyle(node).backgroundColor,
        width: node.getBoundingClientRect().width,
        cardWidth: node.closest("article").getBoundingClientRect().width
      })));
      disclosures.forEach(item => {
        assert.equal(item.background, "rgba(0, 0, 0, 0)", "supporting disclosure is not a primary button");
        assert.ok(item.width < item.cardWidth, "short disclosure must not occupy the whole card width");
      });
      const allText = await live.textContent();
      assert.doesNotMatch(allText, /私は.{0,40}一人で開発|エージェントに作業を指示し|I develop .{0,60} on my own|I direct the agents/);
    }
    legacyStreams = new Set();
    unavailable = new Set(Object.keys(data));
    await page.goto(url);
    await live.locator(".flow-live-empty").waitFor();
    assert.equal(await page.locator("#flow-static:visible, .flow-history:visible").count(), 0);
    assert.equal(await live.locator(".flow-live-card").count(), 0);
    assert.deepEqual(errors, []);
  } catch (error) { console.error(error); throw error; }
  finally { await context.close(); }
}
async function run() {
  console.log("Starting browser verification");
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
    ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}) });
  try {
    for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }, { width: 375, height: 812 }])
      await verify(browser, origin, viewport);
    const noJs = await browser.newContext({ javaScriptEnabled: false });
    const page = await noJs.newPage();
    await page.goto(origin + "/development/flow/");
    assert.equal(await page.locator("#flow-static:visible, .flow-history:visible").count(), 0);
    assert.match(await page.locator("noscript").first().textContent(), /JavaScript is required to display the live dashboard/);
    await noJs.close();
  } finally { await browser.close(); server.close(); }
}
run().catch(e => { console.error(e); server.close(); process.exitCode = 1; });


