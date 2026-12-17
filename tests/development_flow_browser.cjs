// Browser checks for the generated MkDocs page. Run after building site/.
// Requires Playwright and its Chromium browser.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.resolve(process.env.FLOW_SITE_DIR || "site");
const mime = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript",
  ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  const file = path.resolve(root, "." + pathname + (pathname.endsWith("/") ? "index.html" : ""));
  if (!file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404).end(); return; }
    res.writeHead(200, { "Content-Type": mime[path.extname(file)] || "application/octet-stream" });
    res.end(data);
  });
});

async function run() {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}),
  });
  const url = origin + "/development/flow/";
  try {
    for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
      const context = await browser.newContext({ viewport, locale: "en-US" });
      await context.route("**/*", (route) =>
        new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(url);
      await page.locator("html.flow-js").waitFor();
      assert.equal(await page.getByRole("heading", { name: "Work to inspect" }).count(), 1);
      assert.equal(await page.getByRole("heading", { name: "Recent CI failures" }).count(), 1);
      assert.equal(await page.getByRole("heading", { name: "Development process improvement" }).count(), 1);
      const lead = page.locator(".flow-outcome-overview");
      assert.equal(await lead.getByRole("heading", { name: "PR merge time · median" }).count(), 1);
      assert.equal(await lead.locator(".flow-outcome-card").count(), 4);
      assert.equal(await lead.locator(".flow-outcome-svg:visible").count(), 4);
      assert.equal(await lead.locator("polyline:visible").count() > 0, true, "the cards show observed trends");
      assert.equal(await lead.locator("polyline:visible").first().evaluate((el) => getComputedStyle(el).fill),
        "none", "time-series lines must have no fill");
      const cards = await lead.locator(".flow-outcome-card").all();
      const firstCard = await cards[0].boundingBox();
      const secondCard = await cards[1].boundingBox();
      assert.ok(viewport.width > 700 ? secondCard.x > firstCard.x : secondCard.y > firstCard.y,
        "outcome cards adapt to the viewport");
      const ratePlot = lead.locator(".flow-outcome-plot").first();
      await ratePlot.press("End");
      assert.match(await ratePlot.locator("output").innerText(), /Δ .*Δ² /);
      await ratePlot.press("ArrowLeft");
      assert.equal(await ratePlot.locator(".flow-outcome-point.is-selected:visible").count(), 1);
      await ratePlot.press("Escape");
      assert.equal(await ratePlot.locator("output:visible").count(), 0);
      assert.equal(await page.locator(".flow-impact-summary, .flow-impact-bars, .flow-impact-track").count(), 0,
        "the dashboard has no summary cards or comparison bars");
      assert.equal(await page.locator(".flow-impact-derived").count(), 0);
      assert.equal(await page.getByRole("heading", { name: "Changes and observed effects" }).count(), 1);
      assert.ok(await page.locator("#process-outcomes .flow-impact-chart").count() >= 6);
      assert.equal(await page.locator(".flow-age-bar").count(), 0);
      assert.ok(await page.locator(".flow-review-slice").count() > 0);
      await page.locator("[data-overview-version]").selectOption("0.8.18");
      assert.equal(await page.locator(".flow-overview-filtered .flow-slice-facet").count(), 4);
      await page.locator("[data-overview-label]").selectOption("bug");
      await page.locator("[data-overview-version]").selectOption("all");
      await page.locator("[data-overview-label]").selectOption("all");
      await page.locator('[data-slice-mode="label"]').click();
      await page.locator(".flow-slice-backlog > summary").click();
      assert.ok(await page.locator(".flow-slice-backlog-row").count() > 0);
      await page.locator(".flow-slice-backlog-row").first().click();
      assert.ok(await page.locator(".flow-slice-facet").count() > 0);
      await page.locator('[data-slice-mode="condition"]').click();
      assert.ok(await page.locator(".flow-slice-composition").count() > 0);
      assert.equal(await page.locator(".flow-history").evaluate((el) => el.open), false);
      await page.locator(".flow-history > summary").click();
      assert.equal(await page.getByRole("heading", { name: "Improvement impact" }).count(), 1);
      assert.equal(await page.getByRole("heading", { name: "Daily improvement" }).count(), 1);
      assert.equal(await page.locator('.flow-delta-grid [data-chart-kind="delta"]').count(), 4);
      assert.equal(await page.locator('[id^="flow-acceleration-"]').count(), 0);
      assert.equal(await page.getByRole("heading", { name: "Runner wait median" }).count(), 1);
      assert.equal(await page.getByRole("heading", { name: "Changes by intervention" }).count(), 1);
      assert.equal(await page.locator(".flow-event[open]").count(), 1);
      assert.ok(await page.locator("#process-outcomes").evaluate((section) =>
        Boolean(section.compareDocumentPosition(document.querySelector(".flow-status-grid")) & Node.DOCUMENT_POSITION_FOLLOWING)),
        "outcomes precede operational queues");
      const overview = page.locator(".flow-chart-grid").filter({ has: page.locator("#open-to-merge-latency") });
      assert.equal(await overview.locator("[data-flow-chart]:visible").count(), 4);
      assert.equal(await page.locator(".flow-dashboard").count(), 1);
      assert.equal(await page.locator(".md-sidebar, .md-tabs").count(), 0);
      const dashboard = await page.locator(".flow-dashboard").boundingBox();
      assert.ok(dashboard && dashboard.width >= viewport.width * 0.95, "dashboard uses the viewport width");
      const panels = await page.locator(".flow-status-panel").all();
      assert.equal(panels.length, 2);
      const first = await panels[0].boundingBox();
      const second = await panels[1].boundingBox();
      assert.ok(viewport.width > 1100 ? second.x > first.x : second.y > first.y, "status panels adapt to width");
      assert.equal(await page.locator(".flow-history").evaluate((el) => el.open), true);
      await page.locator(".flow-history > summary").click();
      assert.equal(await page.locator("[data-flow-chart]:visible").count(), 0);
      await page.locator(".flow-history > summary").click();
      assert.equal(await page.locator("[data-flow-chart]:visible").count(), 13);
      assert.equal(await overview.locator(".flow-range-daily:visible [data-flow-chart]").count(), 4);
      await page.getByLabel("All history").check();
      assert.equal(await overview.locator(".flow-range-history:visible [data-flow-chart]").count(), 4);
      assert.equal(await page.locator(".flow-range-daily:visible").count(), 0);
      const chart = overview.locator("[data-flow-chart]:visible").first();
      await chart.focus();
      await page.keyboard.press("Home");
      await page.keyboard.press("ArrowRight");
      assert.equal(await page.locator(".flow-crosshair.is-selected").count(), 9);
      assert.equal(await chart.locator(".flow-inspect time").count(), 1);
      assert.ok(await chart.locator(".flow-inspect-series").count() > 0);
      assert.doesNotMatch(await chart.locator(".flow-inspect").innerText(), / on \d{4}-\d{2}-\d{2}/);
      await page.getByRole("button", { name: "Clear date selection" }).click();
      assert.equal(await page.locator(".flow-crosshair.is-selected").count(), 0);
      assert.equal(await page.locator(".flow-has-selection").count(), 0);
      await page.getByRole("button", { name: "日本語" }).click();
      assert.equal(await page.getByRole("heading", { name: "開発プロセスの改善度" }).count(), 1);
      assert.equal(await page.getByRole("heading", { name: "施策と観測された変化" }).count(), 1);
      assert.equal(await page.locator("#process-outcomes").getByRole("heading", { name: "加速度" }).count(), 0);
      assert.equal(await lead.getByRole("heading", { name: "PR マージ時間・中央値" }).count(), 1);
      assert.equal(await lead.getByRole("heading", { name: "CI 失敗率" }).count(), 1);
      assert.equal(await page.getByRole("heading", { name: "日次の改善度" }).count(), 1);
      assert.equal(await page.getByRole("heading", { name: "ランナー待機時間（中央値）" }).count(), 1);
      assert.equal(await page.locator(".flow-history .flow-chart-subtitle").getByText("加速度", { exact: true }).count(), 0);
      assert.equal(await page.getByRole("button", { name: "日本語" }).getAttribute("aria-pressed"), "true");
      fs.mkdirSync("flow-preview", { recursive: true });
      await page.locator("#next-release-work").scrollIntoViewIfNeeded();
      await page.screenshot({ path: "flow-preview/" + (viewport.width > 700 ? "desktop" : "mobile") + "-review-ja.png" });
      await page.reload();
      await page.locator("html.flow-js").waitFor();
      await page.locator(".flow-history > summary").click();
      assert.equal(await page.getByRole("heading", { name: "日次の改善度" }).count(), 1);
      const delta = page.locator('.flow-delta-grid [data-flow-chart]').first();
      await delta.press("End");
      assert.equal(await delta.locator(".flow-inspect time").count(), 1);
      await page.getByRole("button", { name: "English" }).click();
      assert.equal(await page.getByRole("heading", { name: "Daily improvement" }).count(), 1);
      await page.getByRole("button", { name: "Clear date selection" }).click();
      await page.getByLabel("Last 90 days").check();
      const eventLink = page.locator(".flow-range-daily:visible a.flow-event-link").first();
      if (await eventLink.count()) {
        const target = (await eventLink.getAttribute("href")).slice(1);
        await eventLink.click();
        assert.equal(await page.locator("#" + target).evaluate((el) => el.open), true);
        assert.equal(await page.locator(".flow-crosshair.is-selected").count(), 13);
      }
      const bounds = await chart.locator("svg").first().boundingBox();
      assert.ok(bounds && bounds.width <= viewport.width, "chart fits the viewport");
      fs.mkdirSync("flow-preview", { recursive: true });
      await page.goto(url);
      await page.locator("html.flow-js").waitFor();
      await page.screenshot({ path: "flow-preview/" + (viewport.width > 700 ? "desktop" : "mobile") + ".png" });
      const dark = await page.locator(".flow-chart-panel").first().evaluate((el) => getComputedStyle(el).backgroundColor);
      await page.evaluate(() => { document.body.dataset.mdColorScheme = "default"; });
      const light = await page.locator(".flow-chart-panel").first().evaluate((el) => getComputedStyle(el).backgroundColor);
      assert.notEqual(dark, light, "light and dark chart palettes differ");
      await page.screenshot({ path: "flow-preview/" + (viewport.width > 700 ? "desktop" : "mobile") + "-light.png" });
      assert.deepEqual(errors, []);
      await context.close();
    }
    await require("./flow_live_browser.cjs").verifyLive(browser, url, origin);
    const staticContext = await browser.newContext({ javaScriptEnabled: false });
    await staticContext.route("**/*", (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const staticPage = await staticContext.newPage();
    await staticPage.goto(url);
    assert.equal(await staticPage.locator("[data-flow-chart]:visible").count(), 0);
    await staticPage.locator(".flow-history > summary").click();
    assert.equal(await staticPage.locator("[data-flow-chart]:visible").count(), 13);
    await staticPage.locator(".flow-history > summary").click();
    assert.equal(await staticPage.locator("[data-flow-chart]:visible").count(), 0);
    await staticPage.locator(".flow-history > summary").click();
    assert.equal(await staticPage.locator("[data-flow-chart]:visible").count(), 13);
    await staticPage.getByLabel("All history").check();
    assert.equal(await staticPage.locator(".flow-range-history:visible [data-flow-chart]").count(), 9);
    await staticContext.close();
  } finally {
    await browser.close();
    server.close();
  }
}

run().catch((error) => { console.error(error); server.close(); process.exitCode = 1; });
