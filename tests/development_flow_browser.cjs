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
    await tokenPlot.waitFor();
    assert.match(page.url(), /view=tokens$/);
    assert.equal(await tokenNav.getAttribute("aria-current"), "page");
    assert.equal(await live.getByRole("heading", { name: "Token management" }).count(), 1);
    assert.equal(await live.locator(".token-operator-intro, .token-intro-details").count(), 0);
    assert.doesNotMatch(await live.innerText(), /I develop AlopexDB on my own|I direct the agents/);
    assert.equal(await live.locator(".effect-card, #token-evidence").count(), 0);
    assert.equal(await live.locator(".token-page select[data-live-focus^='token-display-']").count(), 1);
    assert.equal(await live.locator(".token-page [data-live-focus='token-display-format']").count(), 0);
    const loop = live.getByRole("navigation", { name: "Token management loop" });
    const steps = tokenPanel.locator(".token-step > .flow-area-header > h2");
    assert.deepEqual(await steps.allInnerTexts(), ["Measured token use", "Work assigned to issues and categories",
      "Agent work, limits, and sessions", "Skill updates and process changes", "Work landed per token"]);
    assert.deepEqual(await loop.getByRole("link").evaluateAll(links => links.map(link => link.hash)),
      ["#token-measure", "#token-assign", "#token-workers", "#token-intervene", "#token-efficiency"]);
    assert.match(await tokenPanel.locator("#token-measure").innerText(), /Measured total\s+4,000[\s\S]*Measurement coverage\s+90%\s+36 \/ 40 turns/);
    assert.match(await tokenPanel.locator("#token-assign").innerText(), /Assigned work\s+3,600[\s\S]*Unattributed residual\s+400[\s\S]*Overall assignment rate\s+90%/);
    assert.equal(await tokenPanel.locator("table").count(), 0);
    assert.match(await tokenPanel.locator(".token-freshness").innerText(), /Snapshot .* · Daily window /);
    assert.doesNotMatch(await tokenPanel.innerText(), /Shared \/ cross-cutting|alopexDB|Alopex 暗号化 PoC/);
    assert.doesNotMatch(await tokenPanel.locator(".token-assignment-chart").innerText(), /%/);
    const workers = live.locator("#token-workers"), workerDetail = workers.locator("#token-worker-detail");
    assert.deepEqual(await workers.getByRole("button").locator(".provider-label > span:last-child").allInnerTexts(), ["Codex", "Claude", "Gemini", "Grok", "Muse"]);
    assert.match(await workers.getByRole("button", { name: /^Codex/ }).innerText(), /Codex\s+Implementation\s+1,800 work tokens/);
    assert.match(await workerDetail.innerText(), /Issue assignments[\s\S]*#42 · 800 work tokens[\s\S]*Design & documents · 250 work tokens/);
    assert.match(await workerDetail.innerText(), /Confirmed 600 · Allocated 150 · Estimated 50[\s\S]*Assignment tier unavailable[\s\S]*Recorded instructions[\s\S]*UTC · Implement · #42/);
    assert.doesNotMatch(await workerDetail.locator(".token-worker-assignments").innerText(), /%/);
    assert.match(await workerDetail.innerText(), /5-hour window[\s\S]*60 \/ 100 messages[\s\S]*30 messages \/ hour[\s\S]*Projected demand by reported reset · 150 messages[\s\S]*limit could be reached by/);
    assert.match(await workerDetail.innerText(), /Weekly window · Shared[\s\S]*40 \/ Unavailable credits[\s\S]*Awaiting a new limit observation/);
    assert.match(await workerDetail.locator(".token-worker-windows li").filter({ hasText: "Daily window" }).innerText(),
      /Observed pace · Unavailable[\s\S]*Projected demand by reported reset · Last reported reset time passed/);
    const limitHistory = workerDetail.locator(".token-limit-events");
    assert.match(await limitHistory.innerText(), /Reported reset moved[\s\S]*Reported reset · .* → [\s\S]*Usage dropped · Additional grant[\s\S]*Used · 65 % → 32 %/);
    assert.match(await limitHistory.innerText(), /Capacity recovery observed[\s\S]*Reassigned · Codex → Claude[\s\S]*Work resumed at · .*10:15 UTC[\s\S]*Limit change observed later[\s\S]*Handed over · Codex → Gemini[\s\S]*Work resumed at · Unavailable/);
    assert.equal(await limitHistory.getByRole("link", { name: "alopex #42" }).getAttribute("href"), "https://github.com/alopex-db/alopex/issues/42");
    assert.doesNotMatch(await limitHistory.innerText(), /Grok|private-thread/);
    assert.match(await workerDetail.innerText(), /Last observed limits and pace[\s\S]*Observed limit changes and work continuity[\s\S]*Issue assignments/);
    const percentWindow = workerDetail.locator(".token-worker-windows li").filter({ hasText: "Monthly window" });
    assert.match(await percentWindow.innerText(), /Used \/ limit · 32 \/ 100 %[\s\S]*Observed pace · 0\.0833 % \/ hour/);
    const interventions = tokenPanel.locator("#token-intervene"), interventionDate = interventions.getByLabel("Intervention date (UTC)");
    await loop.getByRole("link", { name: "Changes" }).click();
    assert.match(page.url(), /#token-intervene$/);
    const efficiency = tokenPanel.locator("#token-efficiency"), outputScope = efficiency.getByLabel("Work output scope");
    const output = efficiency.locator(".token-output"), outputDate = output.getByLabel("Output observation date");
    const changeComparison = efficiency.locator(".token-intervention-comparison");
    await changeComparison.getByText(/Landed issues · 2,000 → 3,000/).waitFor();
    assert.equal(await interventionDate.inputValue(), day(-3), "initial selection skips more recent changes without paired observations");
    assert.match(await changeComparison.innerText(), /Landed commits · 2,000 → 4,000/);
    const outputPlot = output.getByRole("img", { name: "Landed issues" });
    const sameDay = [outputPlot.locator(".token-skill-marker").filter({ hasText: day(-2) }),
      outputPlot.locator(".token-process-marker").filter({ hasText: day(-2) })];
    const shapes = await Promise.all(sameDay.map(marker => marker.locator("path").getAttribute("d")));
    assert.match(shapes[0], /l 4 4 -4 4 -4 -4 Z$/);
    assert.match(shapes[1], /h 8 v 8 h -8 Z$/);
    assert.match(await output.locator(".token-marker-legend").innerText(), /◆ Skill update[\s\S]*■ Process improvement[\s\S]*▲ Observed limit change/);
    await interventionDate.selectOption(day(0));
    assert.match(await changeComparison.innerText(), /Paired daily landing counts and work tokens unavailable/);
    await interventionDate.selectOption(day(-2));
    assert.match(await interventions.locator(".token-intervention-list").innerText(),
      /Skill update · Codex · PR #56 · verification[\s\S]*Changed skills · 2 · Commits · 3[\s\S]*Expected effect · Work per token[\s\S]*Skill update · Grok · PR #57[\s\S]*Process improvement · PR #902/);
    assert.match(await interventions.locator(".token-intervention-list").innerText(), /Changed by · Claude[\s\S]*Applied to · Codex/);
    assert.equal(await interventions.getByRole("link", { name: /PR #56/ }).getAttribute("href"), "https://github.com/alopex-db/alopex/pull/56");
    assert.doesNotMatch(await interventions.innerText(), /private-thread|\.\.\/secret/);
    assert.deepEqual(await output.locator(".token-trend-readout").allInnerTexts(), ["3,000", "4,000"]);
    assert.match(await changeComparison.innerText(), /Paired daily landing counts and work tokens unavailable/);
    await interventionDate.selectOption(day(-3));
    assert.match(await changeComparison.innerText(), /Landed issues · 2,000 → 3,000 · 1 observed day[\s\S]*Landed commits · 2,000 → 4,000/);
    assert.match(await changeComparison.locator(".token-limit-events").innerText(),
      /Codex · Capacity recovery observed · Usage dropped · Additional grant[\s\S]*Claude · Limit window changed[\s\S]*Window duration · 300 min → 240 min/);
    await interventionDate.selectOption(day(-4));
    assert.match(await interventions.innerText(), /Skill repository activity/);
    await interventionDate.selectOption(day(-2));
    await workerDetail.getByRole("link", { name: "View Codex outcomes" }).click();
    assert.equal(await outputScope.inputValue(), "codex");
    assert.deepEqual(await output.locator(".token-trend-readout").allInnerTexts(), ["1,250", "2,500"]);
    assert.match(await changeComparison.innerText(), /Landed issues · 0 → 1,250[\s\S]*Landed commits · 4,000 → 2,500/);
    assert.match(await changeComparison.locator(".token-limit-events").innerText(), /Codex · Capacity recovery observed · Usage dropped · Additional grant/);
    assert.doesNotMatch(await changeComparison.locator(".token-limit-events").innerText(), /Claude|Reported reset moved/);
    assert.match(await output.locator(".token-output-day").innerText(), /800 work tokens[\s\S]*Process improvement · PR #902/);
    assert.equal(await output.getByRole("link", { name: /PR #57/ }).count(), 0);
    assert.ok(await output.locator("svg .token-skill-marker").count() > 0);
    assert.match(await output.locator("svg .token-limit-marker title").first().textContent(), /Codex · Capacity recovery observed · Usage dropped · Additional grant/);
    const landed = output.locator(".token-landed-items");
    await landed.locator("summary").click();
    assert.equal(await landed.getByRole("link", { name: "alopex #42" }).getAttribute("href"), "https://github.com/alopex-db/alopex/issues/42");
    assert.equal(await landed.getByRole("link", { name: "alopex-db.github.io bbbbbbbb" }).getAttribute("href"),
      "https://github.com/alopex-db/alopex-db.github.io/commit/" + "b".repeat(40));
    await outputDate.selectOption(day(-3));
    assert.deepEqual(await output.locator(".token-trend-readout").allInnerTexts(), ["Unavailable", "Unavailable"]);
    assert.match(await output.locator(".token-output-day").innerText(), /Skill update · Codex · PR #56 · verification/);
    assert.match(await output.locator(".token-limit-events").innerText(), /Codex · Capacity recovery observed · Usage dropped · Additional grant/);
    await outputDate.selectOption(day(-4));
    assert.deepEqual(await output.locator(".token-trend-readout").allInnerTexts(), ["0", "4,000"]);
    assert.match(await landed.innerText(), /Issue references · No landings[\s\S]*Commit references · Landing references for this scope and date are unavailable/);
    await outputScope.selectOption("gemini");
    assert.match(await output.innerText(), /Daily landed counts and measured work are unavailable for the same scope/);
    assert.match(await changeComparison.innerText(), /An application date for this agent is unavailable/);
    await outputScope.selectOption("grok");
    assert.equal(await output.locator("svg[role='img']").count(), 0);
    assert.match(await output.locator(".token-output-day").innerText(), /Landed issues 1 · Landed commits Unavailable/);
    await landed.locator("summary").click();
    assert.equal(await landed.getByRole("link", { name: "alopex #43" }).count(), 1);
    await outputScope.selectOption("codex");
    assert.equal(await outputDate.inputValue(), day(-4));
    await outputScope.selectOption("organization");
    assert.match(await workerDetail.innerText(), /Context occupancy · 12,000 \/ 32,000 tokens[\s\S]*Handovers · 2[\s\S]*Dead sessions · 1[\s\S]*Active in last 24 hours · 0[\s\S]*Stopped · 2/);
    const sessionGroups = workerDetail.locator(".token-session-populations > div");
    assert.match(await sessionGroups.nth(0).innerText(), /Work threads[\s\S]*Threads · 8[\s\S]*Active in last 7 days · 4/);
    assert.match(await sessionGroups.nth(1).innerText(), /Observed sessions[\s\S]*Ready · 3[\s\S]*Stopped · 2[\s\S]*Archived · 1[\s\S]*State observed at · /);
    assert.ok((await sessionGroups.nth(1).innerText()).includes(hour(0).slice(0, 16).replace("T", " ") + " UTC"));
    await workers.getByRole("button", { name: /Claude/ }).click();
    assert.equal(await workers.getByRole("button", { name: /Claude/ }).getAttribute("aria-pressed"), "true");
    assert.match(await workerDetail.innerText(), /Claude · Coordination[\s\S]*Limit windows and usage are unavailable[\s\S]*#43 · 250 work tokens[\s\S]*No assignments recorded[\s\S]*instruction records are unavailable[\s\S]*Handovers · 0[\s\S]*Dead sessions · Unavailable/);
    assert.match(await limitHistory.innerText(), /Reassigned · Codex → Claude/);
    await workers.getByRole("button", { name: /Gemini/ }).click();
    assert.match(await workerDetail.innerText(), /Gemini · Advice[\s\S]*Assignments unavailable[\s\S]*Context occupancy · Unavailable/);
    await workers.getByRole("button", { name: /Grok/ }).click();
    assert.match(await limitHistory.innerText(), /Capacity reserved · Grok[\s\S]*Task · Design & documents/);
    assert.doesNotMatch(await limitHistory.innerText(), /Work resumed at|Codex → Claude/);
    assert.doesNotMatch(await workers.innerText(), /private-machine|private-thread/);
    const trends = tokenPanel.locator(".token-trends");
    const trendDate = trends.getByLabel("Observation date");
    assert.equal(await trends.getByRole("img", { name: "Daily assignment rate" }).count(), 1);
    const trendValues = trends.locator(".token-trend-readout");
    assert.deepEqual(await trendValues.allInnerTexts(), ["100", "90%", "● Review · 60\n■ CI · 40"]);
    await trendDate.selectOption(day(-4));
    assert.deepEqual(await trendValues.allInnerTexts(), ["250", "50%", "● Review · 0\n■ CI · 0"]);
    await trendDate.selectOption(day(-3));
    assert.deepEqual(await trendValues.allInnerTexts(), ["Unavailable", "Unavailable", "● Review · Unavailable\n■ CI · Unavailable"]);
    assert.equal(await trends.locator(".token-trend-attributionRate path").count(), 0, "daily observations must not be connected");
    assert.ok(await trends.locator(".token-trend-attributionRate circle").count() > 0, "daily observations remain visible");
    await trendDate.selectOption(day(-2));
    assert.match(await readout.innerText(), /Measured total 1,000 work tokens[\s\S]*#42 · 800[\s\S]*Non-issue assignments · 100[\s\S]*Unattributed residual · 100/);
    assert.equal(await tokenPlot.locator(".token-chart-gap").count(), 1);
    assert.equal(await tokenPlot.locator(".token-chart-issue-0").innerText(), "#42");
    const residualStyle = await tokenPlot.locator(".token-chart-residual").last().evaluate(node => getComputedStyle(node).backgroundImage);
    assert.match(residualStyle, /repeating-linear-gradient/);
    const heights = await tokenPlot.locator(".token-chart-day").evaluateAll(days => days.map(day =>
      [...day.querySelectorAll(".token-chart-segment")].reduce((height, part) => height + part.getBoundingClientRect().height, 0)));
    assert.equal(heights[1], 0);
    assert.ok(Math.abs(heights[2] - 2 * heights[0]) < 1, "daily bar heights are proportional to the measured total");
    await tokenPlot.getByRole("button", { name: /Measured total 500/ }).focus();
    assert.match(await readout.innerText(), /Measured total 500 work tokens[\s\S]*#43 · 250/);
    const latest = tokenPlot.getByRole("button", { name: /Measured total 1,000/ });
    await page.keyboard.press("End");
    assert.equal(await latest.evaluate(node => node === document.activeElement), true);
    await (viewport.width < 700 ? latest.tap() : latest.click());
    assert.match(await readout.innerText(), /#42 · 800/);
    await page.screenshot({ path: path.join(previewDir, "tokens-" + (viewport.width > 700 ? "desktop" : "mobile") + ".png"), fullPage: true });
    if (viewport.width < 700) assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), viewport.width);

    assert.equal(await tokenDetails.locator(".token-issue-table").isVisible(), false);
    await tokenPanel.getByRole("link", { name: "See assignment details" }).click();
    await tokenDetails.locator(".token-issue-table").waitFor();
    assert.equal(await tokenDetails.locator("table").count(), 4);
    assert.match(await tokenDetails.locator(".token-issue-table tbody").innerText(), /#42 · Token attribution[\s\S]*1,200[\s\S]*700[\s\S]*400[\s\S]*100/);
    assert.match(await tokenDetails.locator(".token-commits tbody").innerText(), /aaaaaaaa[\s\S]*Measure token attribution[\s\S]*#55[\s\S]*600[\s\S]*Confirmed/);
    assert.equal(await tokenDetails.locator(".token-commits a", { hasText: "bbbbbbbb" }).getAttribute("href"),
      "https://github.com/alopex-db/alopex-db.github.io/commit/" + "b".repeat(40));
    assert.match(await tokenDetails.locator(".token-allocation tbody").innerText(), /Pre-issue investigation\s+250\s+200\s+50/);
    assert.match(await tokenDetails.locator(".token-repositories tbody").innerText(), /alopex-db\.github\.io\s+950\s+900\s+50/);
    assert.doesNotMatch(await tokenDetails.innerText(), /%|Shared \/ cross-cutting/);
    if (viewport.width < 700) assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), viewport.width);
    await tokenDetails.locator(".token-issue-table a[href*='token_issue=42']").click();
    await tokenDetails.locator(".token-daily-bar").waitFor();
    assert.match(page.url(), /view=tokens&token_issue=42$/);
    assert.match(await tokenDetails.locator(".token-daily-bar").getAttribute("title"), /800 work tokens/);
    assert.equal(await tokenDetails.locator(".token-prs a[href$='/pull/55']").count(), 1);

    const tokens = data.tokens;
    data.tokens = { ...tokens, categories: tokens.categories.map(({ daily, ...category }) => category) };
    await page.goto(url + "&view=tokens");
    await tokenPlot.waitFor();
    assert.match(await trends.innerText(), /Daily review and CI assignments are unavailable\. Published totals \(work tokens\) · Review · 150 \/ CI · 150/);
    data.tokens = { ...tokens, daily: [{ date: day(-2), work: 900, turns: 8, measured_turns: 8 }] };
    delete data.tokens.categories;
    delete data.tokens.repositories;
    delete data.tokens.repository_unassigned;
    delete data.tokens.providers;
    await page.goto(url + "&view=effects&token_detail=1");
    await tokenPlot.locator(".token-chart-unknown").waitFor();
    assert.match(await readout.innerText(), /Measured total 900 work tokens[\s\S]*Daily assignments unavailable/);
    assert.equal(await trends.locator(".token-empty").count(), 2);
    assert.equal(await trendDate.count(), 0);
    assert.match(await workers.innerText(), /Codex\s+Implementation\s+Work data unavailable[\s\S]*Limit windows and usage are unavailable[\s\S]*Handovers · Unavailable/);
    await tokenDetails.locator(".token-issue-table").waitFor();
    assert.match(await tokenDetails.innerText(), /Work category assignments are unavailable in this snapshot/);
    assert.match(await tokenDetails.innerText(), /Repository assignments are unavailable in this snapshot/);
    data.tokens = tokens;
    await page.goto(url + "&view=effects&token_issue=42");
    await tokenDetails.locator(".token-daily-bar").waitFor();
    assert.match(await tokenDetails.getByRole("link", { name: "← Token management" }).getAttribute("href"), /view=tokens$/);
    unavailable.add("tokens");
    await page.goto(url + "&view=effects");
    await tokenEvidence.getByText("Daily assignment observations are unavailable for comparison.").waitFor();
    assert.match(await tokenEvidence.innerText(), /Work per token cannot be compared/);
    await live.locator(".effect-card").first().waitFor();
    await tokenEvidence.getByRole("link", { name: "Open token management →" }).click();
    await live.locator(".token-page .token-unavailable").waitFor();
    assert.equal(await steps.count(), 5);
    assert.match(await workerDetail.innerText(), /Task dispatch and handover instruction records are unavailable/);
    await interventions.getByRole("link", { name: /Process improvement/ }).first().waitFor();
    assert.match(await output.innerText(), /Daily landed counts and measured work are unavailable for the same scope/);
    unavailable.delete("tokens");
    await page.goto(url);
    await live.locator(".flow-live-card").first().waitFor();
    await page.getByRole("button", { name: "日本語" }).click();
    await live.getByRole("heading", { name: "開発プロセスの改善度" }).waitFor();
    assert.equal(await tokenNav.innerText(), "トークン管理");
    assert.match(await tokenNav.getAttribute("href"), /lang=ja&view=tokens$/);
    await tokenNav.click();
    await live.getByRole("heading", { name: "トークン管理" }).waitFor();
    await page.goto(origin + "/development/flow/?lang=ja&view=effects");
    await tokenEvidence.getByText(/割り付け率 50% → 90%/).waitFor();
    assert.match(await tokenEvidence.innerText(), /Issue から作業を追跡[\s\S]*日平均の未帰属残差 250 → 100 作業トークン/);
    assert.match(await tokenEvidence.innerText(), /着地した Issue \(100 万作業トークン当たり\) · 2,000 → 3,000/);
    await tokenEvidence.getByRole("link", { name: "トークン管理を開く →" }).click();
    await tokenPlot.waitFor();
    assert.deepEqual(await steps.allInnerTexts(), ["トークン消費の計測", "Issue・作業種別への割り付け",
      "エージェント別の作業・制限枠・セッション", "スキル更新・プロセス変更", "トークン当たりの仕事量"]);
    assert.match(await workerDetail.innerText(), /指示の記録[\s\S]*UTC · 実装 · #42/);
    await interventions.getByLabel("施策日（UTC）").selectOption(day(-2));
    assert.match(await interventions.locator(".token-intervention-list").innerText(), /スキル更新 · Codex · PR #56[\s\S]*プロセス改善 · PR #902/);
    await workerDetail.getByRole("link", { name: "Codex の成果を見る" }).click();
    assert.match(await limitHistory.innerText(), /リセット予定の移動[\s\S]*使用量の低下 · 追加付与/);
    assert.match(await changeComparison.locator(".token-limit-events").innerText(), /Codex · 利用枠の回復を観測 · 使用量の低下 · 追加付与/);
    assert.match(await limitHistory.innerText(), /振り替え · Codex → Claude[\s\S]*作業の再開時刻 · .*10:15 UTC[\s\S]*後から確認した制限枠の変化/);
    await landed.getByText("選択日の着地 Issue・コミット").click();
    assert.equal(await landed.getByRole("link", { name: "alopex #42" }).count(), 1);
    await efficiency.getByLabel("仕事量の集計範囲").selectOption("muse");
    assert.match(await output.innerText(), /未取得/);
    assert.match(await tokenPanel.locator(".token-freshness").innerText(), /取得時点 .* · 日別対象期間 /);
    assert.match(await tokenPanel.innerText(), /計測総量[\s\S]*計測カバー率[\s\S]*日別の計測作業量と割り付け先[\s\S]*Issue 以外への割り付け[\s\S]*日別の未帰属残差[\s\S]*日別の割り付け率/);
    assert.match(await workers.innerText(), /Codex\s+実装担当\s+1,800 作業トークン[\s\S]*5 時間枠[\s\S]*文脈占有 · 12,000 \/ 32,000 トークン/);
    const percentWindowJa = workerDetail.locator(".token-worker-windows li").filter({ hasText: "月次枠" });
    assert.match(await percentWindowJa.innerText(), /使用量 \/ 上限 · 32 \/ 100 %[\s\S]*観測した消費ペース · 0\.0833 % \/ 時間/);
    await workers.getByRole("button", { name: /Muse/ }).click();
    assert.match(await workerDetail.innerText(), /Muse · 調整担当[\s\S]*割り付けデータ未取得[\s\S]*継続不能セッション · 未取得/);
    assert.doesNotMatch(await tokenPanel.innerText(), /配分|内訳|共有・横断/);
    assert.doesNotMatch(await tokenPanel.locator(".token-assignment-chart").innerText(), /%/);
    await tokenDetails.locator("summary").click();
    await tokenDetails.locator(".token-issue-table").waitFor();
    assert.match(await tokenDetails.innerText(), /Issue ごとの割り付け[\s\S]*コミットごとの割り付け[\s\S]*種別ごとの割り付け[\s\S]*リポジトリごとの割り付け[\s\S]*リポジトリ未割り付け/);
    assert.doesNotMatch(await tokenDetails.innerText(), /%|配分|内訳|共有・横断/);
    await live.getByRole("link", { name: "← ダッシュボード" }).click();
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
      await page.goto(url + route);
      await live.waitFor({ state: "visible" });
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
  } finally { await context.close(); }
}
async function run() {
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
