// Run against the built site served by development_flow_browser.cjs.
const assert = require("node:assert/strict");

async function verifyLive(browser, url, origin) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 850 }, locale: "en-US" });
  const today = new Date().toISOString().slice(0, 10);
  const day = n => new Date(Date.parse(today + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
  const prs = {}, runs = {}, issues = {};
  for (let i = 1; i <= 40; i++) {
    prs[i] = { number: i, created: day(-i) + "T00:00:00Z", merged: day(-i) + "T03:00:00Z",
      state: "closed", version: "0.8.18", issue_labels: ["bug"] };
    runs[i] = { id: i, created: day(-i) + "T00:00:00Z", event: "pull_request", scope: "product",
      status: "completed", conclusion: "success", facts: { minutes: 60, job_minutes: 60, wall: 20, wait: [2],
        wait_unknown: 0, failed_groups: {} } };
  }
  issues[1] = { number: 1, state: "open", version: "0.8.18", labels: ["bug"] };
  const data = {
    ci: { runs, complete: true, through: new Date().toISOString() },
    prs: { prs, issues, complete: { prs: true, issues: true }, through: new Date().toISOString(), gates: [] },
    reviews: { reviews: {}, complete: true }, routing: { runs: {
      1: { id: 1, created: day(-2) + "T00:00:00Z", scope: "process", complete: true,
        scope_basis: "validated-workflow-domains", heavy_started: 2, missing_required: [] },
      2: { id: 2, created: day(-1) + "T00:00:00Z", scope: "unknown", complete: true }
    }, complete: true, through: new Date().toISOString() },
    interventions: { events: [{ number: 966, title: "Reduce CI work", merged: day(-3) + "T12:00:00Z",
      targets: ["effort"], issues: [{ number: 965, title: "CI admission", summary: "Reduce repeated work. " + "More context for the related issue. ".repeat(6) }] }] },
    dependencies: { history: [] }, resources: { history: [], artifact_complete: true, by_run: {} },
    local: { records: [] }, owners: { runs: {} }, lifecycle: { prs: {}, issues: {}, complete: true }
  };
  let fail = false, unavailable = new Set(["ci"]);
  await context.route("**/*", async route => {
    const u = new URL(route.request().url());
    if (u.origin === origin) return route.continue();
    if (u.hostname === "raw.githubusercontent.com" && u.pathname.includes("/live/v1/")) {
      const name = u.pathname.split("/").pop().replace(".json", "");
      if (unavailable.has(name) || (fail && name === "ci")) return route.abort();
      return route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" },
        body: JSON.stringify({ schema: "flow-live-v1", stream: name, status: "ok",
          last_success_at: new Date().toISOString(), data: data[name] }) });
    }
    return route.abort();
  });
  const page = await context.newPage(), errors = [];
  page.on("pageerror", e => errors.push(e.message));
  try {
    await page.goto(url);
    const live = page.locator("#flow-live");
    await live.locator(".flow-live-card").first().waitFor();
    assert.equal(await live.locator(".flow-live-card").count(), 1);
    assert.equal(await page.locator("#flow-static").evaluate(n => !!n.closest("details")), true);
    await live.locator(".flow-live-status > summary").click();
    unavailable.clear();
    await live.getByRole("button", { name: "Refresh" }).click();
    await live.locator(".flow-live-card").nth(3).waitFor();
    assert.equal(await live.locator(".flow-live-card").count(), 4);
    await live.locator("#routing-impact").getByText("Process only · heavy jobs 1", { exact: true }).waitFor();
    assert.equal(await live.locator("#routing-impact > svg").count(), 1);
    assert.equal(await page.locator("#flow-static").evaluate(n => !!n.closest("details")), true);
    const plot = live.locator(".flow-live-card svg").first();
    await plot.focus(); await page.keyboard.press("ArrowLeft");
    assert.equal(await live.locator(".flow-live-inspect:visible").count(), 1);
    await live.locator(".flow-live-marker").first().click();
    const dialog = live.locator("dialog");
    assert.equal(await dialog.isVisible(), true);
    assert.equal(await dialog.getByRole("link", { name: "#965" }).count(), 1);
    assert.equal(await dialog.locator(".flow-live-pending").first().evaluate(n =>
      !!(n.compareDocumentPosition(document.querySelector(".flow-live-related")) & Node.DOCUMENT_POSITION_FOLLOWING)), true);
    await dialog.locator(".flow-live-issue-summary summary").click();
    assert.equal(await dialog.locator(".flow-live-issue-summary[open]").count(), 1);
    await dialog.getByRole("button", { name: "Close" }).click();
    const timeOrigin = await page.evaluate(() => performance.timeOrigin);
    Object.values(runs).forEach(r => { r.facts.job_minutes = 120; });
    await live.getByRole("button", { name: "Refresh" }).click();
    await live.locator(".flow-live-card").nth(1).getByText("2 h/run", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => performance.timeOrigin), timeOrigin);
    data.routing.runs[1].scope = "unknown";
    await live.getByRole("button", { name: "Refresh" }).click();
    await live.locator("#routing-impact").getByText("Verified scope · 0/2").waitFor();
    assert.equal(await live.locator("#routing-impact > svg").count(), 0);
    await page.getByRole("button", { name: "日本語" }).click();
    await live.getByRole("heading", { name: "開発プロセスの改善度" }).waitFor();
    fail = true;
    await live.getByRole("button", { name: "再取得" }).click();
    await live.getByText(/ci · 取得失敗/).waitFor();
    assert.equal(await live.locator(".flow-live-card").count(), 4);
    fail = false; unavailable = new Set(["prs"]);
    await page.goto(url);
    await live.locator(".flow-live-card").nth(2).waitFor();
    assert.equal(await live.locator(".flow-live-card").count(), 3);
    unavailable = new Set(Object.keys(data).filter(name => name !== "resources"));
    await page.goto(url);
    await page.locator(".flow-live-archive").waitFor({ state: "attached" });
    assert.equal(await live.locator(".flow-live-card").count(), 0);
    unavailable = new Set(Object.keys(data));
    await page.goto(url);
    await page.locator("#flow-static").waitFor({ state: "visible" });
    await live.locator(".flow-live-status > summary").click();
    await live.getByText(/ci · (Fetch failed|取得失敗)/).waitFor();
    assert.equal(await live.locator(".flow-live-card").count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}
module.exports = { verifyLive };
