// Independent public snapshots are fetched without rebuilding the documentation.
(function () {
  "use strict";
  const core = window.FlowLiveCore;
  const historyUrl = document.currentScript?.src ? new URL("../data/flow-issue-history.json", document.currentScript.src).href : null;
  const t3UsageUrl = document.currentScript?.src ? new URL("../data/t3-usage-snapshot.json", document.currentScript.src).href : null;
  let issueHistory = null;
  let t3UsageSnapshot = null;
  const ns = "http://www.w3.org/2000/svg";
  const repo = "https://github.com/alopex-db/alopex";
  const source = "https://raw.githubusercontent.com/alopex-db/alopex-db.github.io/development-flow-data/live/v2/";
  const intervals = { ci: 15, prs: 30, reviews: 30, routing: 60, interventions: 60,
    dependencies: 180, resources: 360, local: 360, owners: 120, lifecycle: 180, tokens: 30 };
  const streams = {}, pending = new Set(), timers = {}, failures = {}, issueViews = new Map();
  let host, fallback, body, status, empty, dialog, templates, context, redrawTimer, active = false, ownerChoice = "all", waitOS = "all", period = "rolling";
  let tokenDisplayDays = 30, tokenCompact = false;
  let effortScope = "all", showCandidates = false, routeSelectedDate = null, tokenSelectedDate = null;
  let tokenTrendDate = null;
  let selectedTokenProvider = null, tokenInterventionSelection = null, tokenOutputScope = "organization";
  const tokenOutputSelection = new Map();
  const tr = (en, ja) => document.documentElement.lang === "ja" ? ja : en;
  function el(tag, text, cls) {
    const n = document.createElement(tag);
    if (text !== undefined && text !== null) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  }
  function svg(tag, attrs, text) {
    const n = document.createElementNS(ns, tag);
    Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, String(v)));
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function link(path, text) {
    const a = el("a", text);
    a.href = repo + "/" + path;
    return a;
  }
  function button(text, action) {
    const b = el("button", text); b.type = "button"; b.addEventListener("click", action); return b;
  }
  function fmt(n, unit = "") {
    if (n == null || !Number.isFinite(n)) return "—";
    if (unit === "B") {
      if (n < 1024) return new Intl.NumberFormat(document.documentElement.lang || "en",
        { maximumFractionDigits: 1 }).format(n) + " B";
      const scale = n >= 1073741824 ? [1073741824, "GiB"] : n >= 1048576 ? [1048576, "MiB"] :
        n >= 1024 ? [1024, "KiB"] : [1, "B"];
      return fmt(n / scale[0], scale[1]);
    }
    return new Intl.NumberFormat(document.documentElement.lang || "en", { maximumFractionDigits: 1 }).format(Object.is(n, -0) ? 0 : n) +
      (unit === "%" ? "%" : unit ? " " + unit : "");
  }
  function signed(n, unit) { return n == null ? "—" : (n > 0 ? "+" : "") + fmt(n, unit); }
  function dateLabel(d) { return d ? d.slice(0, 10) : "—"; }
  function section(id, title) {
    const s = el("section", undefined, "flow-live-section"); s.id = id; s.append(el("h2", title)); return s;
  }
  function note(heading, text, label) { window.FlowNotes.add(heading, text, label || tr("Details", "補足")); }
  function detail(view, params, label) { return window.FlowDetails.action(view, params, label); }
  function drill(heading, view, params, label) {
    const link = detail(view, params, "↗");
    link.classList.add("flow-drill");
    link.title = label;
    link.setAttribute("aria-label", label);
    heading.append(link);
  }
  function events() { return streams.interventions?.data?.events || []; }
  const metrics = {
    merge: () => tr("PR creation to merge", "PR 作成からマージまで"),
    effort: () => tr("CI · mean job-hours per run", "CI・ジョブ合計時間の実行平均"),
    wait: () => tr("Build job start delay · estimate", "Build ジョブ開始遅延（推計）"),
    failure: () => tr("CI run failure rate", "CI 実行失敗率")
  };
  const units = { merge: "h", effort: "h/run", wait: "min", failure: "%" };
  const changeUnits = { merge: "h", effort: "h/run", wait: "min", failure: "pp" };
  function markerGroups(kind, rows = events()) {
    return core.interventionGroups(rows.filter(e => e.targets?.includes(kind) &&
      (showCandidates || e.target_basis === "declared")));
  }
  function markerClusters(markers, position) {
    const clusters = [];
    [...markers.entries()].sort((a, b) => a[0] - b[0]).forEach(([i, groups]) => {
      const last = clusters.at(-1);
      if (last && position(i) - position(last.first) < 20) {
        last.indices.push(i); last.groups.push(...groups);
      } else clusters.push({ first: i, indices: [i], groups: [...groups] });
    });
    return clusters;
  }
  function openGroups(groups, kind, date) {
    const open = g => showDialog(g.events[0], kind, g.events);
    if (groups.length === 1) { open(groups[0]); return; }
    dialog.replaceChildren(button(tr("Close", "閉じる"), () => dialog.close()), el("h2", date));
    groups.forEach(g => dialog.append(button(g.events.map(e => "#" + e.number).join(" · ") +
      " · " + g.events[0].title, () => open(g))));
    if (!dialog.open) dialog.showModal();
  }
  function showDialog(event, kind, relatedEvents = [event]) {
    dialog.replaceChildren();
    const close = button(tr("Close", "閉じる"), () => dialog.close());
    close.className = "flow-live-close"; dialog.append(close);
    const h = el("h2"); h.append(link("pull/" + Number(event.number), "#" + event.number), " · " + event.title);
    dialog.append(h, el("time", dateLabel(event.merged)));
    if (relatedEvents.length > 1) {
      const changes = el("div", undefined, "flow-live-related");
      changes.append(el("h3", tr("Related changes", "同じ施策の変更")));
      relatedEvents.forEach(e => changes.append(link("pull/" + Number(e.number), "#" + e.number),
        " · " + dateLabel(e.merged) + " · " + e.title, el("br")));
      dialog.append(changes);
    }
    if (event.target_basis !== "candidate" && kind === "routing") {
      const first = dateLabel(relatedEvents[0].merged), last = dateLabel(relatedEvents.at(-1).merged);
      const before = routeWindow(core.day(first, -14), core.day(first, -1));
      const after = routeWindow(core.day(last, 1), core.day(last, 14));
      const block = el("div", undefined, "flow-live-comparison");
      block.append(el("h3", tr("Process-only main pushes", "工程のみの main 更新")));
      block.append(el("small", core.day(first, -14) + " – " + core.day(first, -1) + " → " +
        core.day(last, 1) + " – " + core.day(last, 14) + " UTC · n=" + (before?.n ?? "—") + " → " + (after?.n ?? "—")));
      if (!streams.routing?.retained && streams.routing?.status === "ok" && before && after && !before.unknown && !after.unknown && before.n && after.n) {
        block.append(el("p", tr("Pushes with heavy jobs started", "重いジョブが起動した更新") +
          " · " + before.heavy + "/" + before.n + " → " + after.heavy + "/" + after.n),
          el("p", tr("Required success unconfirmed", "必須検証の成功未確認") + " · " +
            before.missing + "/" + before.n + " → " + after.missing + "/" + after.n));
      }
      dialog.append(block);
    } else if (event.target_basis !== "candidate" && kind && metrics[kind]) {
      const first = dateLabel(relatedEvents[0].merged), last = dateLabel(relatedEvents.at(-1).merged);
      const start = core.day(first, -14), finish = core.day(last, 14);
      const groups = (event.target_issues || []).includes(965) && kind === "effort" ? [
        [tr("Product PR", "製品 PR"), r => r.event === "pull_request" && r.scope === "product"],
        [tr("Candidate integration", "候補統合"), r => r.event === "push" && /^integration\/.*candidate/.test(r.branch || "")]
      ] : [[metrics[kind](), () => true]];
      groups.forEach(([title, test]) => {
        const subset = { ...context, runner: kind === "wait" ? waitOS : "all",
          runs: Object.fromEntries(Object.entries(context.runs).filter(([, r]) => test(r))) };
        const before = core.windowValue(kind, subset, start, core.day(first, -1));
        const after = core.windowValue(kind, subset, core.day(last, 1), finish);
        if (!before.complete || !after.complete || before.value === null || after.value === null) return;
        const block = el("div", undefined, "flow-live-comparison");
        block.append(el("h3", title), el("small", start + " – " + core.day(first, -1) + " → " +
          core.day(last, 1) + " – " + finish));
          const max = Math.max(1, before.value, after.value);
          const chart = svg("svg", { viewBox: "0 0 260 42", role: "img", "aria-label": title });
          const x = v => 12 + 230 * v / max;
          chart.append(svg("path", { d: "M" + x(before.value) + " 21 H" + x(after.value), class: "flow-live-pair-line" }),
            svg("circle", { cx: x(before.value), cy: 21, r: 5, class: "flow-live-pair-base" }),
            svg("circle", { cx: x(after.value), cy: 21, r: 5, class: "flow-outcome-point" }));
          block.append(chart, el("strong", fmt(before.value, units[kind]) + " → " + fmt(after.value, units[kind])),
            el("small", " · n=" + before.n + " → " + after.n));
        dialog.append(block);
      });
    }
    const related = (event.issues || []).slice().sort((a, b) =>
      Number((event.target_issues || []).includes(b.number)) - Number((event.target_issues || []).includes(a.number)));
    if (related.length) {
      const section = el("div", undefined, "flow-live-related");
      section.append(el("h3", tr("Related issues", "関連 Issue")));
      const appendIssue = (parent, issue) => {
        const item = el("div", undefined, "flow-live-issue");
        const title = el("p");
        title.append(link("issues/" + Number(issue.number), "#" + issue.number),
          " · " + (issue.title || tr("Title unavailable", "タイトル取得待ち")));
        item.append(title);
        item.append(detail("effects", { issue: issue.number }, tr("Issue effects", "Issue の効果")));
        parent.append(item);
      };
      related.slice(0, 2).forEach(issue => appendIssue(section, issue));
      if (related.length > 2) {
        const more = el("details");
        more.append(el("summary", tr("More issues", "ほかの Issue") + " · " + (related.length - 2)));
        related.slice(2).forEach(issue => appendIssue(more, issue)); section.append(more);
      }
      dialog.append(section);
    }
    if (!dialog.open) dialog.showModal();
  }
  function reportedEvidence(parent, tables, label) {
    (tables || []).forEach(rows => {
      if (!rows.length) return;
      parent.append(el("h3", label));
      const table = el("table", undefined, "flow-details-table");
      rows.forEach((cells, index) => {
        const row = el("tr");
        cells.forEach(cell => row.append(el(index ? "td" : "th", cell)));
        table.append(row);
      });
      parent.append(table);
    });
  }

  function issueSummary(spec, changes, series) {
    const panel = el("div", undefined, "issue-comparison");
    const date = t => new Date(t).toISOString().slice(0, 10);
    series.forEach(s => {
      const c = core.issueComparison(s.points, changes, spec.kind, spec.target);
      if (!c) { panel.append(el("small", tr("No intervention date", "施策日が未確認です"))); return; }
      const row = el("div", undefined, "issue-comparison-row");
      if (s.name) row.append(el("strong", s.name === "read_overhead_pct" ? "Read" : "Write"));
      row.append(el("small", date(c.start) + " – " + date(c.boundary) + " / " + date(c.boundary) + " – " + date(c.end) + " · UTC · " +
        (c.rate ? tr("Weighted rate", "件数加重の率") : tr("Median", "中央値"))));
      const max = Math.max(Math.abs(c.before || 0), Math.abs(c.after || 0), 1);
      for (const [label, value, n, cls] of [[tr("Before", "施策前"), c.before, c.nBefore, "before"], [tr("After", "施策後"), c.after, c.nAfter, "after"]]) {
        const line = el("div", undefined, "issue-comparison-bar");
        const bar = el("span", undefined, "issue-comparison-fill " + cls);
        bar.style.width = (100 * Math.abs(value || 0) / max) + "%";
        line.append(el("span", label), bar, el("span", (value == null ? "—" : fmt(value, spec.unit)) + " · n=" + n));
        row.append(line);
      }
      const improvement = c.change == null ? null : (c.low ? -c.change : c.change);
      const delta = improvement == null ? "—" : (improvement > 0 ? "+" : "") + fmt(improvement, c.rate ? " pp" : "%");
      const verdict = c.partial ? tr("Provisional · judgment pending", "暫定 · 判定保留") : !c.sufficient ? tr("Insufficient samples", "件数不足で判定保留") :
        c.improved === null ? tr("Unchanged", "変化なし") : c.improved ? tr("Improved", "改善方向") : tr("Worsened", "悪化方向");
      row.append(el("strong", (c.rate ? tr("Improvement ", "改善幅 ") : tr("Improvement ", "改善率 ")) + delta + " · " + verdict));
      row.append(el("small", c.goal === null ? tr("Goal unset · judgment pending", "ゴール未設定・判定保留") :
        tr("Goal ", "ゴール ") + spec.target + " · " +
        (c.achieved === null ? tr("Judgment pending", "判定保留") : c.achieved ? tr("Met", "達成") : tr("Not met", "未達"))));
      row.append(el("small", tr("Complete window and at least 3 observations on each side.",
        "判定条件 · 前後各3観測以上かつ比較期間の完了。")));
      panel.append(row);
    });
    return panel;
  }

  function issueChart(spec, changes, sharedDates, range, compress) {
    const figure = el("figure", undefined, "effect-measure issue-chart");
    const series = core.issueSeries(spec.kind, context, streams, issueHistory);
    const observation = series.some(s => s.points.some(p => p.href)) ? "run" : tr("day", "日");
    figure.append(el("figcaption", spec.label + " · " + spec.unit + " / " + observation));
    const inRange = date => {
      const t = Date.parse(date);
      return Number.isFinite(t) && (!range || (t >= range.start && t <= range.end));
    };
    const readings = el("div", undefined, "issue-current-readings");
    series.forEach(seriesItem => {
      const latest = seriesItem.points.filter(p => inRange(p.date) && Number.isFinite(p.value))
        .reduce((last, p) => !last || Date.parse(p.date) > Date.parse(last.date) ? p : last, null);
      if (!latest) return;
      const reading = el("div");
      reading.append(el("small", [seriesItem.name, tr("Latest observation", "最終観測"), dateLabel(latest.date)].filter(Boolean).join(" · ")),
        el("strong", fmt(latest.value, spec.unit), "flow-card-number"));
      readings.append(reading);
    });
    if (readings.childElementCount) figure.append(readings);
    figure.append(issueSummary(spec, changes, series));
    const points = series.flatMap(s => s.points).filter(p => inRange(p.date));
    const events = changes.filter(e => inRange(e.merged));
    const dates = range ? [range.start, ...sharedDates.filter(t => t >= range.start && t <= range.end),
      ...events.map(e => Date.parse(e.merged)), range.end] : sharedDates.concat(events.map(e => Date.parse(e.merged)));
    if (!dates.length) {
      figure.append(el("div", tr("No verified observations", "検証済みの観測なし"), "effect-missing"));
      return figure;
    }
    const width = Math.max(280, Math.min(1200, (host?.clientWidth || window.innerWidth) - 48));
    const left = width < 600 ? 52 : 70, right = width - 18;
    const scale = core.issueTimeScale(dates, left, right, compress);
    const { start, end } = scale;
    const flags = core.issueFlags(events, start, end, left, right, scale.position);
    const lanes = flags.length ? Math.max(...flags.map(f => f.lane)) + 1 : 0;
    const top = 22 + lanes * 20, bottom = top + (width < 600 ? 170 : 250), height = bottom + 38;
    const target = spec.target === "100%" ? 100 : ["0%", "0 件"].includes(spec.target) ? 0 : null;
    const values = points.map(p => p.value);
    const valueScale = core.issueValueScale(values, target, spec.kind === "product-jobs", ["qualification", "release-source", "route-heavy", "route-required"].includes(spec.kind) ? "%" : spec.unit === "件" ? "件" : "");
    const { low, high, transform } = valueScale;
    if (valueScale.base) figure.firstElementChild.append(el("small",
      " · log(1 + y / " + new Intl.NumberFormat(document.documentElement.lang || "en").format(valueScale.base) + ")", "issue-scale-note"));
    if (!valueScale.base) figure.firstElementChild.append(el("small", tr(" · linear scale", " · 線形尺度"), "issue-scale-note"));
    const x = d => scale.position(Date.parse(d));
    const y = v => bottom - (bottom - top) * (transform(v) - transform(low)) / (transform(high) - transform(low));
    const number = v => new Intl.NumberFormat(document.documentElement.lang || "en",
      { maximumSignificantDigits: 4 }).format(v);
    const chart = svg("svg", { viewBox: "0 0 " + width + " " + height, role: "group", "aria-label": spec.label });
    if (points.length) {
      valueScale.ticks.forEach(v => {
        chart.append(svg("path", { d: "M " + left + " " + y(v) + " H " + right, class: "issue-grid" }),
          svg("text", { x: left - 5, y: y(v) + 4, "text-anchor": "end", class: "issue-tick" }, number(v)));
      });
      if (target !== null) chart.append(svg("path", { d: "M " + left + " " + y(target) + " H " + right, class: "issue-target" }));
    }
    flags.forEach(f => {
      const fy = 10 + f.lane * 20;
      chart.append(svg("path", { d: "M " + f.x + " " + (fy + 8) + " V " + bottom, class: "issue-merge" }));
    });
    series.forEach((s, index) => {
      const color = index ? "issue-series-alt" : "issue-series";
      const sorted = s.points.filter(p => inRange(p.date)).slice()
        .sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
      for (let i = 0; i < sorted.length; i++) {
        const p = sorted[i];
        const dot = svg("circle", { cx: x(p.date), cy: y(p.value), r: 3.5, class: color });
        dot.append(svg("title", {}, dateLabel(p.date) + " · " + (s.name ? s.name + " · " : "") + number(p.value) + " " + spec.unit + " · n=" + p.n));
        if (p.href) {
          const a = svg("a", { href: p.href, target: "_blank", rel: "noopener" });
          a.append(dot); chart.append(a);
        } else chart.append(dot);
      }
    });
    flags.forEach(f => {
      const fy = 10 + f.lane * 20, direction = f.forward ? 1 : -1;
      const label = "PR #" + f.event.number + " · " + dateLabel(f.event.merged) + " · " + (f.event.title || "");
      const a = svg("a", { href: repo + "/pull/" + Number(f.event.number), target: "_blank", rel: "noopener",
        "aria-label": label, tabindex: "0", class: "issue-flag" });
      a.append(svg("title", {}, label),
        svg("path", { d: "M " + f.x + " " + (fy + 10) + " V " + fy + " L " + (f.x + direction * 7) + " " + (fy + 3) + " L " + f.x + " " + (fy + 6), class: "issue-flag-shape" }),
        svg("text", { x: f.labelX, y: fy + 7, "text-anchor": f.forward ? "start" : "end", class: "issue-flag-label" }, "#" + f.event.number));
      chart.append(a);
    });
    chart.append(svg("text", { x: left, y: bottom + 27, class: "issue-tick" }, new Date(start).toISOString().slice(0, 10)),
      svg("text", { x: right, y: bottom + 27, "text-anchor": "end", class: "issue-tick" }, new Date(end).toISOString().slice(0, 10)));
    if (right - left > 400 && end > start) {
      const mid = Math.floor((start + end) / 2 / 86400000) * 86400000;
      chart.append(svg("text", { x: scale.position(mid), y: bottom + 27, "text-anchor": "middle", class: "issue-tick" },
        new Date(mid).toISOString().slice(0, 10)));
    }
    scale.breaks.forEach(gap => {
      const mark = svg("text", { x: gap.x, y: bottom + 8, "text-anchor": "middle", class: "issue-break" }, "//");
      mark.append(svg("title", {}, new Date(gap.start).toISOString().slice(0, 10) + " – " + new Date(gap.end).toISOString().slice(0, 10)));
      chart.append(mark);
    });
    figure.append(chart);
    if (!points.length) figure.append(el("small", tr("No verified observations", "検証済みの観測なし")));
    const legend = el("div", undefined, "issue-legend");
    if (series.length > 1) series.forEach((s, i) => {
      const name = s.name === "read_overhead_pct" ? "Read" : s.name === "write_overhead_pct" ? "Write" : spec.label;
      legend.append(el("span", "● " + name, i ? "issue-legend-alt" : "issue-legend-main"));
    });
    if (flags.length) legend.append(el("span", tr("⚑ PR merge", "⚑ PR マージ"), "issue-legend-flag"));
    if (scale.breaks.length) legend.append(el("span", tr("// Long gaps compressed", "// 長い空白期間を圧縮")));
    if (target !== null && points.length) legend.append(el("span", tr("Dashed goal", "破線はゴール") + " " + spec.target));
    figure.append(legend);
    return figure;
  }
  function issueViewControls(number, times, view) {
    const bar = el("div", undefined, "issue-time-controls");
    const presets = el("div", undefined, "issue-time-presets");
    presets.setAttribute("role", "group");
    presets.setAttribute("aria-label", tr("Time range", "表示期間"));
    [["all", tr("All", "全期間")], ["7", usagePeriodLabel(7)], ["30", usagePeriodLabel(30)],
      ["90", usagePeriodLabel(90)], ["custom", tr("Custom", "指定")]].forEach(([key, label]) => {
      const b = button(label, () => {
        if (key === "custom") {
          view.customOpen = true;
          if (!view.draftFrom || !view.draftTo) {
            const range = core.issueRange(times, { preset: view.preset, from: view.from, to: view.to })
              || core.issueRange(times.length ? times : [Date.now()], { preset: "30" });
            view.draftFrom = new Date(range.start).toISOString().slice(0, 10);
            view.draftTo = new Date(range.end).toISOString().slice(0, 10);
          }
        } else {
          view.preset = key;
          view.customOpen = false;
        }
        queueRender(true);
      });
      b.dataset.liveFocus = "issue-" + number + "-range-" + key;
      b.setAttribute("aria-pressed", String(key === "custom" ? view.customOpen : !view.customOpen && view.preset === key));
      presets.append(b);
    });
    const issueWindow = core.issueRange(times, {
      preset: view.customOpen ? "custom" : view.preset, from: view.from, to: view.to
    });
    bar.append(el("small", tr("This issue only · comparison windows stay fixed.", "この Issue の表示期間・時間軸のみ変更。前後比較値は不変。")), presets);
    if (issueWindow && Number.isFinite(issueWindow.start) && Number.isFinite(issueWindow.end)) {
      bar.append(el("small", new Date(issueWindow.start).toISOString().slice(0, 10) + " – " +
        new Date(issueWindow.end).toISOString().slice(0, 10) + " UTC", "flow-period-range"));
    }
    const modeLabel = el("label", tr("Time axis", "時間軸"), "issue-time-mode");
    const mode = el("select");
    [["compressed", tr("Compress long gaps", "長い空白を圧縮")], ["linear", tr("Linear", "等間隔")]].forEach(([key, label]) => {
      const option = el("option", label); option.value = key; mode.append(option);
    });
    mode.value = view.mode;
    mode.dataset.liveFocus = "issue-" + number + "-mode";
    mode.addEventListener("change", () => { view.mode = mode.value; queueRender(true); });
    modeLabel.append(mode); bar.append(modeLabel);
    if (view.customOpen) {
      const form = el("form", undefined, "issue-date-form");
      const input = (label, key, value) => {
        const wrap = el("label", label);
        const field = el("input"); field.type = "date"; field.required = true; field.value = value || "";
        field.dataset.liveFocus = "issue-" + number + "-" + key;
        field.addEventListener("input", () => { view[key] = field.value; field.setCustomValidity(""); });
        wrap.append(field); form.append(wrap); return field;
      };
      const from = input(tr("Start", "開始日"), "draftFrom", view.draftFrom);
      const to = input(tr("End", "終了日"), "draftTo", view.draftTo);
      const apply = el("button", tr("Apply", "適用")); apply.type = "submit";
      apply.dataset.liveFocus = "issue-" + number + "-apply"; form.append(apply);
      form.addEventListener("submit", e => {
        e.preventDefault();
        const range = core.issueRange(times, { preset: "custom", from: from.value, to: to.value });
        if (!range) {
          to.setCustomValidity(tr("Choose an end date on or after the start date", "終了日は開始日以降を指定してください"));
          to.reportValidity(); return;
        }
        view.from = from.value; view.to = to.value; view.preset = "custom";
        queueRender(true);
      });
      bar.append(form);
    }
    return bar;
  }

  function tokenCount(value) { return Array.isArray(value) ? value.length : Number.isInteger(value) ? value : null; }
  const streamFreshnessNames = {
    prs: () => "PR", ci: () => "CI", reviews: () => tr("Reviews", "レビュー"),
    routing: () => tr("Routing", "経路"), interventions: () => tr("Interventions", "施策"),
    dependencies: () => tr("Dependencies", "依存"), resources: () => tr("Resources", "資源"),
    local: () => tr("Work & local", "実作業・ローカル"), owners: () => tr("Owners", "owner"),
    lifecycle: () => tr("Lifecycle", "履歴"), tokens: () => tr("Tokens", "トークン")
  };
  function formatUtcMinute(iso) {
    const ms = iso ? Date.parse(iso) : NaN;
    return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC" : null;
  }
  function sourceFreshness(sources = []) {
    const group = el("span", undefined, "flow-source-freshness-group");
    const keys = sources.length ? sources : [];
    if (!keys.length) {
      group.append(el("small", tr("No timestamp published", "時刻の公開なし"), "flow-source-freshness"));
      return group;
    }
    keys.forEach(key => {
      const entry = streams[key];
      const name = streamFreshnessNames[key]?.() || key;
      const complete = formatUtcMinute(entry?.last_complete_success_at || entry?.last_success_at || entry?.data?.generated_at);
      const attempt = formatUtcMinute(entry?.attempted_at);
      const partial = entry?.status === "partial" ? tr(" · partial", " · 一部取得") : "";
      const text = complete ? name + " " + complete + partial
        : attempt ? name + " " + tr("last attempt ", "最終取得試行 ") + attempt
        : name + " " + tr("unavailable", "未取得");
      group.append(el("small", text, "flow-source-freshness"));
    });
    return group;
  }
  function reviewToolbar(label, sources = []) {
    const bar = el("div", undefined, "flow-live-toolbar flow-review-toolbar");
    bar.setAttribute("role", "region");
    bar.setAttribute("aria-label", label);
    bar.append(el("strong", label));
    bar.append(sourceFreshness(sources));
    return bar;
  }
  function reviewMetric(label, value, previous = null, verdict = null, unit = "") {
    const card = el("article", undefined, "flow-live-mini flow-review-metric");
    card.append(el("h3", label + (unit ? " · " + unit : "")), el("strong", value == null ? "—" : fmt(value, "")));
    card.append(verdictMark(verdict || tr("Comparison unavailable · judgment pending", "比較根拠なし・判定保留")));
    if (previous != null) card.append(el("small", tr("Previous period ", "前期間 ") + fmt(previous, unit)));
    return card;
  }
  function tokenStats(items) {
    const grid = el("div", undefined, "token-summary");
    items.forEach(([label, value, detailText]) => {
      const card = el("div", undefined, "token-stat");
      card.append(el("small", label), el("strong", value));
      if (detailText) card.append(el("span", detailText));
      grid.append(card);
    });
    return grid;
  }
  const tokenCategoryLabels = {
    investigation: () => tr("Pre-issue investigation", "Issue 前の調査"),
    design: () => tr("Design & documents", "設計・文書"),
    visualization: () => tr("Visualization & reporting", "可視化・レポート"),
    release: () => tr("Release & certification", "リリース・認証"),
    ci: () => tr("CI & development infrastructure", "CI・開発基盤"),
    review: () => tr("Review & acceptance", "レビュー・受入")
  };
  const tokenFormat = {
    en: new Intl.NumberFormat("en", { maximumFractionDigits: 20 }),
    ja: new Intl.NumberFormat("ja", { maximumFractionDigits: 20 })
  };
  const tokenAmount = value => core.valid(value) ? tokenFormat[tr("en", "ja")].format(value) : "—";
  const tokenUnits = () => tr("work tokens", "作業トークン");
  const tokenUnavailable = () => tr("Unavailable", "未取得");
  const tokenObservedAmount = value => core.valid(value) ? tokenAmount(value) : tokenUnavailable();
  const tokenRate = (part, total) => total > 0 && part <= total ? fmt(part / total * 100, "%") : tokenUnavailable();
  function tokenTable(headers, rows, classes = "token-table") {
    const wrap = el("div", undefined, "token-table-wrap"), table = el("table", undefined, classes);
    const head = el("tr"), thead = el("thead"), tbody = el("tbody");
    headers.forEach(label => {
      const th = el("th", label); th.scope = "col"; head.append(th);
    });
    rows.forEach(cells => {
      const row = el("tr");
      cells.forEach(value => {
        const cell = el("td");
        cell.append(value); row.append(cell);
      });
      tbody.append(row);
    });
    thead.append(head); table.append(thead, tbody); wrap.append(table);
    return wrap;
  }
  function tokenAllocationSection(data) {
    const section = el("section", undefined, "token-allocation");
    section.append(el("h3", tr("Assignment by work category", "種別ごとの割り付け")));
    if (!data.categories?.length) {
      section.append(el("p", tr("Work category assignments are unavailable in this snapshot.",
        "このスナップショットでは種別ごとの割り付けを取得できません。"), "token-empty"));
      return section;
    }
    const rows = data.categories.map(item => [tokenCategoryLabels[item.key](), tokenAmount(core.tokenAssignedWork(item)),
      tokenAmount(item.work), tokenAmount(item.estimated_work), tokenAmount(item.turns)]);
    section.append(tokenTable([tr("Category", "種別"), tr("Assigned", "割り付け量"), tr("Recorded", "記録"),
      tr("Estimated", "推計"), tr("Turns", "ターン")], rows, "token-assignment-table"));
    return section;
  }
  function tokenRepositorySection(data) {
    const section = el("section", undefined, "token-repositories");
    section.append(el("h3", tr("Assignment by repository", "リポジトリごとの割り付け")));
    const rows = (data.repositories || []).map(item => [item.repo, tokenAmount(core.tokenAssignedWork(item)),
      tokenAmount(item.work), tokenAmount(item.estimated_work), tokenAmount(item.turns)]);
    if (data.repository_unassigned) {
      const item = data.repository_unassigned;
      rows.push([tr("Repository unassigned", "リポジトリ未割り付け"), tokenAmount(item.work),
        "—", "—", tokenAmount(item.turns)]);
    }
    if (!rows.length) {
      section.append(el("p", tr("Repository assignments are unavailable in this snapshot.",
        "このスナップショットではリポジトリへの割り付けを取得できません。"), "token-empty"));
      return section;
    }
    section.append(tokenTable([tr("Repository", "リポジトリ"), tr("Assigned", "割り付け量"),
      tr("Recorded", "記録"), tr("Estimated", "推計"), tr("Turns", "ターン")], rows, "token-assignment-table"));
    return section;
  }
  const tokenTier = key => ({
    confirmed: tr("Confirmed", "確定"), allocated: tr("Allocated", "割り付け"), estimated: tr("Estimated", "推計")
  })[key];
  function tokenCommitTable(commits, title) {
    const block = el("section", undefined, "token-commits");
    block.append(el("h3", title));
    if (!commits.length) {
      block.append(el("p", tr("No attributed commits in the published range", "公開範囲に割り付け済みのコミットはありません"), "token-empty"));
      return block;
    }
    const rows = commits.map(commit => {
      const repository = Object.hasOwn(commit, "repo") ? commit.repo : "alopex";
      const commitLink = (path, label) => {
        if (!core.tokenRepository(repository)) return label;
        const anchor = el("a", label);
        anchor.href = "https://github.com/alopex-db/" + repository + "/" + path;
        return anchor;
      };
      const pr = Number.isInteger(commit.pr) && commit.pr > 0 ? commitLink("pull/" + commit.pr, "#" + commit.pr) : "—";
      const issues = el("span");
      commit.issues.forEach((number, index) => {
        if (index) issues.append(", ");
        issues.append(detail("tokens", { token_issue: number }, "#" + number));
      });
      const badge = el("span", tokenTier(commit.tier), "token-tier token-tier-" + commit.tier);
      return [commitLink("commit/" + commit.sha, commit.sha.slice(0, 8)), commit.subject,
        issues.childNodes.length ? issues : "—", pr, tokenAmount(commit.work), tokenAmount(commit.turns),
        badge, commit.source === "github" ? "GitHub" : tr("Git hook", "Git フック")];
    });
    block.append(tokenTable([tr("Commit", "コミット"), tr("Subject", "件名"), "Issue", "PR",
      tr("Assigned", "割り付け量"), tr("Turns", "ターン"), tr("Tier", "区分"), tr("Source", "取得元")], rows));
    return block;
  }
  function tokenDaily(issue) {
    const figure = el("figure", undefined, "token-daily");
    figure.append(el("figcaption", tr("Daily work", "日別作業量")));
    const points = issue.daily.slice().sort((a, b) => a.date.localeCompare(b.date));
    if (!points.length) {
      figure.append(el("div", tr("Daily data unavailable", "日別データは取得できません"), "token-empty"));
      return figure;
    }
    const max = Math.max(...points.map(core.tokenAssignedWork), 1), bars = el("div", undefined, "token-daily-bars");
    bars.setAttribute("role", "img");
    bars.setAttribute("aria-label", tr("Daily work token series", "日別作業量トークン系列"));
    points.forEach(point => {
      const bar = el("span", undefined, "token-daily-bar");
      const work = core.tokenAssignedWork(point);
      bar.style.height = (100 * work / max) + "%";
      bar.title = point.date + " · " + tokenAmount(work) + " " + tokenUnits();
      bar.setAttribute("aria-label", bar.title); bars.append(bar);
    });
    const axis = el("div", undefined, "token-daily-axis"); axis.append(el("span", points[0].date), el("span", points.at(-1).date));
    figure.append(bars, axis); return figure;
  }
  function tokenDetail(data, issueNumber) {
    const issue = data.issues.find(row => row.number === Number(issueNumber)), block = el("div", undefined, "token-detail");
    block.append(detail("tokens", {}, tr("← Token management", "← トークン管理")));
    if (!issue) {
      block.append(el("p", tr("Token issue unavailable", "該当 Issue のトークン情報は取得できません"), "token-empty"));
      return block;
    }
    const heading = el("h3"); heading.append(link("issues/" + issue.number, "#" + issue.number + " · " + issue.title)); block.append(heading);
    block.append(tokenStats([
      [tr("Work", "作業量"), tokenAmount(issue.work), tr("Confirmed and allocated", "確定・割り付け")],
      [tr("Estimated", "推計"), tokenAmount(issue.estimated_work)],
      [tr("Unlanded", "未反映"), tokenAmount(issue.unlanded_work)],
      [tr("Turns", "ターン"), tokenAmount(issue.turns)]
    ]), tokenDaily(issue));
    const commits = core.tokenCommits(data, issue.number), prs = new Set();
    if (Array.isArray(issue.prs)) issue.prs.forEach(value => {
      const number = Number(value?.number ?? value); if (Number.isInteger(number) && number > 0) prs.add(number);
    });
    commits.forEach(commit => {
      if ((!Object.hasOwn(commit, "repo") || commit.repo === "alopex") &&
          Number.isInteger(commit.pr) && commit.pr > 0) prs.add(commit.pr);
    });
    const prBlock = el("section", undefined, "token-prs"); prBlock.append(el("h3", tr("Pull requests", "プルリクエスト")));
    if (prs.size) {
      const list = el("ul"); [...prs].sort((a, b) => b - a).forEach(number => {
        const item = el("li"); item.append(link("pull/" + number, "#" + number)); list.append(item);
      }); prBlock.append(list);
    } else prBlock.append(el("p", tr("No attributed PR list in the published data", "公開データに帰属済み PR 一覧はありません"), "token-empty"));
    block.append(prBlock, tokenCommitTable(commits, tr("Attributed commits", "帰属コミット"))); return block;
  }
  function tokenIssueSection(data) {
    const block = el("section", undefined, "token-issues");
    block.append(el("h3", tr("Assignment by issue", "Issue ごとの割り付け")));
    const rows = core.tokenIssueRows(data).map(issue => [
      detail("tokens", { token_issue: issue.number }, "#" + issue.number + " · " + issue.title),
      tokenAmount(core.tokenAssignedWork(issue)), ...["confirmed", "allocated", "estimated"].map(key => tokenAmount(issue.tiers[key])),
      tokenAmount(issue.landed_work), tokenAmount(issue.unlanded_work), tokenAmount(issue.turns),
      tokenAmount(tokenCount(issue.prs)), tokenAmount(tokenCount(issue.commits)),
      ({ open: tr("Open", "オープン"), closed: tr("Closed", "クローズ") })[issue.state] || issue.state
    ]);
    if (rows.length) block.append(tokenTable(["Issue", tr("Assigned", "割り付け量"),
      ...["confirmed", "allocated", "estimated"].map(tokenTier),
      tr("Landed", "反映済み"), tr("Unlanded", "未反映"), tr("Turns", "ターン"), "PR",
      tr("Commits", "コミット"), tr("State", "状態")], rows, "token-table token-issue-table"));
    else block.append(el("p", tr("No issue assignments in the published range",
      "公開範囲に Issue への割り付けはありません。"), "token-empty"));
    return block;
  }

  function tokenChart(chart) {
    const figure = el("figure", undefined, "token-assignment-chart");
    figure.append(el("figcaption", tr("Daily measured work by assignment", "日別の計測作業量と割り付け先")));
    if (!chart) {
      figure.append(el("p", tr("Daily measurements are unavailable.", "日別の計測データは未取得です。"), "token-empty"));
      return figure;
    }
    const { days } = chart;
    const partLabel = part => part.number ? "#" + part.number : ({
      other: tr("Other issues", "その他の Issue"),
      issues: tr("Issue assignments (numbers unavailable)", "Issue への割り付け（番号別の値を表示できません）"),
      category: tr("Non-issue assignments", "Issue 以外への割り付け"),
      residual: tr("Unattributed residual", "未帰属の残差"),
      unknown: tr("Daily assignments unavailable", "日別の割り付けを取得できません")
    })[part.key];
    const max = Math.max(...days.map(day => day.work ?? 0));
    const magnitude = 10 ** Math.floor(Math.log10((max || 1) / 4));
    const step = [1, 2, 2.5, 5, 10].map(n => n * magnitude).find(n => n >= (max || 1) / 4);
    const ceiling = step * Math.ceil((max || 1) / step);
    const position = work => (100 * (work / ceiling)) + "%";
    const plot = el("div", undefined, "token-chart-plot"), scale = el("div", undefined, "token-chart-scale");
    const scroll = el("div", undefined, "token-chart-scroll"), bars = el("div", undefined, "token-chart-bars");
    bars.style.setProperty("--token-day-count", days.length);
    bars.setAttribute("role", "group");
    bars.setAttribute("aria-label", tr("Daily measured work in tokens", "日別の計測作業量（作業トークン）"));
    bars.setAttribute("aria-description", tr("Use left and right arrow keys to select a day.",
      "左右の矢印キーで日付を選択できます。"));
    const grid = el("div", undefined, "token-chart-grid");
    grid.setAttribute("aria-hidden", "true");
    const axisNumber = new Intl.NumberFormat("en-US", { notation: "compact", maximumSignificantDigits: 2 });
    for (let i = 0; i <= Math.round(ceiling / step); i++) {
      const work = i * step, tick = el("span", axisNumber.format(work));
      tick.title = tokenAmount(work) + " " + tokenUnits();
      tick.style.bottom = position(work); scale.append(tick);
      const line = el("span");
      line.style.bottom = position(work); grid.append(line);
    }

    const readout = el("div", undefined, "token-chart-readout");
    readout.setAttribute("aria-live", "polite");
    const measuredText = day => day.work === null ? tr("No measurement", "計測データなし")
      : tr("Measured total", "計測総量") + " " + tokenAmount(day.work) + " " + tokenUnits();
    let selectedButton;
    function select(day, control) {
      if (selectedButton === control) return;
      if (selectedButton) {
        selectedButton.setAttribute("aria-pressed", "false");
        selectedButton.tabIndex = -1;
      }
      selectedButton = control;
      control.setAttribute("aria-pressed", "true");
      control.tabIndex = 0;
      tokenSelectedDate = day.date;
      const legend = el("ul", undefined, "token-chart-legend");
      day.parts.forEach(part => {
        const row = el("li"), swatch = el("span", undefined, "token-chart-swatch token-chart-" + part.key);
        row.append(swatch, el("span", partLabel(part) + " · " + tokenAmount(part.work)));
        legend.append(row);
      });
      readout.replaceChildren(el("strong", day.date + " · " + measuredText(day)), legend);
    }

    const labelEvery = Math.max(1, Math.ceil(days.length / 6));
    const buttons = days.map((day, index) => {
      const control = button(null, () => select(day, control));
      control.className = "token-chart-day";
      control.tabIndex = -1;
      control.dataset.liveFocus = "token-day-" + day.date;
      control.setAttribute("aria-pressed", "false");
      control.setAttribute("aria-label", day.date + " · " + measuredText(day));
      control.title = [control.getAttribute("aria-label"),
        ...day.parts.map(part => partLabel(part) + " · " + tokenAmount(part.work))].join("\n");
      control.addEventListener("focus", () => select(day, control));
      const stack = el("span", undefined, "token-chart-stack");
      stack.setAttribute("aria-hidden", "true");
      if (day.work === null) stack.classList.add("token-chart-gap");
      day.parts.filter(part => part.work > 0).forEach(part => {
        const segment = el("span", undefined, "token-chart-segment token-chart-" + part.key);
        segment.style.height = position(part.work);
        if (part.number && part.work / ceiling >= .19) segment.textContent = "#" + part.number;
        stack.append(segment);
      });
      const remaining = days.length - 1 - index;
      const tick = index === 0 || remaining === 0 || (remaining >= labelEvery && index % labelEvery === 0);
      control.append(stack, el("span", tick ? day.date.slice(5) : "", "token-chart-date"));
      bars.append(control);
      return control;
    });
    bars.addEventListener("keydown", event => {
      const current = buttons.indexOf(event.target);
      const destinations = {
        ArrowLeft: Math.max(0, current - 1), ArrowRight: Math.min(days.length - 1, current + 1),
        Home: 0, End: days.length - 1
      };
      if (current < 0 || !Object.hasOwn(destinations, event.key)) return;
      event.preventDefault();
      buttons[destinations[event.key]].focus();
    });
    bars.prepend(grid);
    const key = el("ul", undefined, "token-chart-key");
    const parts = new Map(days.flatMap(d => d.parts).map(part => [part.key, part]));
    parts.forEach(part => {
      const item = el("li"), swatch = el("span", undefined, "token-chart-swatch token-chart-" + part.key);
      item.append(swatch, el("span", partLabel(part))); key.append(item);
    });
    scroll.append(bars); plot.append(scale, scroll); figure.append(plot, readout);
    const saved = days.findIndex(day => day.date === tokenSelectedDate);
    const latestMeasured = days.findLastIndex(day => day.work !== null);
    const index = saved >= 0 ? saved : latestMeasured >= 0 ? latestMeasured : days.length - 1;
    select(days[index], buttons[index]);
    requestAnimationFrame(() => {
      scroll.scrollLeft = buttons[index].offsetLeft - scroll.clientWidth / 2;
    });
    return figure;
  }
  function tokenTrendFigure(parent, days, title, series, { isRate = false, markers, limitMarkers, valueText = tokenAmount } = {}) {
    const figure = el("figure", undefined, "token-trend-figure");
    figure.append(el("figcaption", title + " · " + tr("daily observation", "日次観測")));
    parent.append(figure);
    const values = series.flatMap(([key]) => days.map(day => day[key])).filter(core.valid);
    if (!values.length) {
      figure.append(el("p", tr("Daily observations are unavailable.", "日別データを取得できません。"), "token-empty"));
      return;
    }

    const { high, ticks } = core.issueValueScale(values, isRate ? 1 : null);
    const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumSignificantDigits: 3 });
    const amount = value => value === null ? tokenUnavailable() : isRate ? fmt(value * 100, "%") : valueText(value);
    const left = 76, right = 350, bottom = 108;
    const top = markers || limitMarkers ? 36 : 12;
    const x = index => days.length === 1 ? (left + right) / 2 : left + (right - left) * index / (days.length - 1);
    const y = value => bottom - (bottom - top) * value / high;
    const graph = svg("svg", { viewBox: "0 0 360 135", role: "img", "aria-label": title });
    ticks.forEach(value => {
      graph.append(svg("line", { x1: left, x2: right, y1: y(value), y2: y(value), class: "issue-grid" }),
        svg("text", { x: left - 6, y: y(value) + 4, "text-anchor": "end", class: "token-trend-tick" },
          isRate ? amount(value) : compact.format(value)));
    });
    if (markers || limitMarkers) days.forEach(({ date }, index) => {
      const changes = markers?.get(date) ?? [], limits = limitMarkers?.get(date) ?? [];
      const at = x(index);
      const skills = changes.filter(change => change.kind === "skill");
      const process = changes.filter(change => change.kind === "process");
      const groups = [
        [skills.map(tokenOutputMarkerLabel), "token-skill-marker", top => `M ${at} ${top} l 4 4 -4 4 -4 -4 Z`],
        [process.map(tokenOutputMarkerLabel), "token-process-marker", top => `M ${at - 4} ${top} h 8 v 8 h -8 Z`],
        [limits.map(tokenLimitEventLabel), "token-limit-marker", top => `M ${at} ${top} l 4.5 8 h -9 Z`]
      ];
      const markersOnDay = groups.filter(([labels]) => labels.length);
      if (markersOnDay.length) graph.append(svg("line", { x1: at, x2: at, y1: 5, y2: bottom, class: "token-marker-guide" }));
      markersOnDay.forEach(([labels, style, shape], row) => {
        const marker = svg("g", { class: style });
        marker.append(svg("title", {}, date + " · " + labels.join(" / ")),
          svg("path", { d: shape(2 + row * 11) }));
        graph.append(marker);
      });
    });
    const cursor = svg("line", { y1: top, y2: bottom, class: "token-trend-cursor" });
    graph.append(cursor);
    series.forEach(([key, label]) => {
      const group = svg("g", { class: "token-trend-series token-trend-" + key });
      const segments = [];
      days.forEach((day, index) => {
        if (day[key] === null) return;
        const cx = x(index), cy = y(day[key]);
        segments.push((index > 0 && days[index - 1][key] !== null ? "L" : "M") + cx + " " + cy);
        const point = key === "ci" ? svg("rect", { x: cx - 2.75, y: cy - 2.75, width: 5.5, height: 5.5 }) :
          svg("circle", { cx, cy, r: 2.75 });
        point.append(svg("title", {}, `${day.date} · ${label} · ${amount(day[key])}`));
        group.append(point);
      });

      graph.append(group);
    });
    const labels = days.length === 1 ? [0] : [0, days.length - 1];
    labels.forEach(index => graph.append(svg("text", { x: x(index), y: 128, class: "token-trend-tick",
      "text-anchor": days.length === 1 ? "middle" : index === 0 ? "start" : "end" }, days[index].date.slice(5))));
    const readout = el("div", undefined, "token-trend-readout");
    readout.setAttribute("aria-live", "polite");
    const selectedDate = el("span", undefined, "token-trend-date");
    if (!markers && !limitMarkers) {
      const reading = el("div", undefined, "token-trend-reading");
      reading.append(selectedDate, readout); figure.append(reading);
    } else figure.append(readout);
    figure.append(graph);
    return index => {
      cursor.setAttribute("x1", x(index)); cursor.setAttribute("x2", x(index));
      selectedDate.textContent = days[index].date;
      readout.replaceChildren(...series.map(([key, label, symbol]) =>
        el("span", (symbol ? symbol + " " + label + " · " : "") + amount(days[index][key]), "token-trend-" + key)));
    };
  }
  function tokenTrends(chart, categories) {
    const section = el("div", undefined, "token-trends"), days = chart?.days ?? [];
    const metrics = el("div", undefined, "token-trend-metrics");
    section.append(metrics);
    const residual = tr("Daily unattributed residual", "日別の未帰属残差");
    const rate = tr("Daily assignment rate", "日別の割り付け率");
    const review = tr("Review", "レビュー");
    const updates = [
      tokenTrendFigure(metrics, days, residual + " (" + tokenUnits() + ")", [["residualWork", residual]]),
      tokenTrendFigure(metrics, days, rate, [["attributionRate", rate]], { isRate: true })
    ];
    if (days.some(day => day.review !== null || day.ci !== null)) {
      updates.push(tokenTrendFigure(section, days,
        tr("Daily review and CI assignments", "レビュー・CI への日別割り付け") + " (" + tokenUnits() + ")",
        [["review", review, "●"], ["ci", "CI", "■"]]));
    } else {
      const totals = [["review", review], ["ci", "CI"]].flatMap(([key, label]) => {
        const row = categories?.find(category => category.key === key);
        return row ? [label + " · " + tokenAmount(core.tokenAssignedWork(row))] : [];
      });
      const note = el("p", tr("Daily review and CI assignments are unavailable.", "レビュー・CI への日別の割り付けを取得できません。"));
      if (totals.length) note.append(" ", tr("Published totals (", "公開計測の合計（") + tokenUnits() +
        tr(") · ", "） · ") + totals.join(" / "));
      section.append(note);
    }
    if (updates.some(Boolean)) {
      const control = el("label", tr("Observation date", "観測日"), "token-trend-date");
      const select = el("select");
      select.dataset.liveFocus = "token-trend-date";
      days.forEach(day => select.append(el("option", day.date)));
      const saved = days.findIndex(day => day.date === tokenTrendDate);
      const latest = days.findLastIndex(day => [day.residualWork, day.attributionRate, day.review, day.ci].some(core.valid));
      select.selectedIndex = saved < 0 ? latest : saved;
      const selectDate = () => {
        tokenTrendDate = select.value;
        updates.forEach(update => update?.(select.selectedIndex));
      };
      select.addEventListener("change", selectDate);
      selectDate();
      control.append(select);
      section.prepend(control);
      section.append(el("small", tr("Gaps indicate missing daily observations.", "グラフの空白は日別データの欠損を示します。")));
    }
    return section;
  }
  function compactMark(symbol, className = "") {
    const mark = el("span", symbol, "flow-compact-mark " + className);
    mark.setAttribute("aria-hidden", "true");
    return mark;
  }
  function providerLabel(key) {
    const label = el("span", undefined, "provider-label usage-key-" + key);
    label.append(compactMark("●", "provider-dot"), el("span", tokenWorkerNames[key] ?? key));
    return label;
  }
  function verdictMark(verdict) {
    const symbol = /改善|improved|better/i.test(verdict) ? "↑" :
      /悪化|worse|worsened/i.test(verdict) ? "↓" : "·";
    const label = el("span", undefined, "flow-verdict-label");
    label.append(compactMark(symbol), el("span", verdict));
    return label;
  }
  const tokenWorkerNames = { codex: "Codex", claude: "Claude", gemini: "Gemini", grok: "Grok", muse: "Muse" };
  const tokenWindowKinds = {
    five_hour: () => tr("5-hour window", "5 時間枠"), daily: () => tr("Daily window", "日次枠"),
    weekly: () => tr("Weekly window", "週次枠"), monthly: () => tr("Monthly window", "月次枠"),
    rolling: () => tr("Rolling window", "移動窓")
  };
  const tokenLimitUnits = {
    tokens: () => tr("tokens", "トークン"), requests: () => tr("requests", "リクエスト"),
    messages: () => tr("messages", "メッセージ"), credits: () => tr("credits", "クレジット"), percent: () => "%"
  };
  const tokenLimitEventKinds = {
    usage_drop: () => tr("Usage dropped", "使用量の低下"), reset_shift: () => tr("Reported reset moved", "リセット予定の移動"),
    window_change: () => tr("Limit window changed", "制限枠の変更")
  };
  const tokenLimitEventCauses = {
    early_reset: () => tr("Early reset", "早期リセット"), extra_grant: () => tr("Additional grant", "追加付与"),
    campaign: () => tr("Provider campaign", "提供元のキャンペーン")
  };
  const tokenTransitionKinds = {
    reassign: () => tr("Reassigned", "振り替え"), handover: () => tr("Handed over", "引継ぎ"),
    reserve: () => tr("Capacity reserved", "利用枠を温存")
  };
  const tokenTime = iso => iso ? iso.slice(0, 16).replace("T", " ") + " UTC" : tokenUnavailable();
  const tokenOutputNumber = value => new Intl.NumberFormat(document.documentElement.lang, { maximumSignificantDigits: 3 }).format(value);
  const tokenOutputUnit = () => tr("per million work tokens", "100 万作業トークン当たり");
  const tokenRecordedChange = change => change.kind === "process" || change.skillsChanged !== 0 || change.skillNames?.length > 0;
  function tokenLimitEventLabel(event) {
    return tokenWorkerNames[event.provider] + " · " + (event.recovered ? tr("Capacity recovery observed", "利用枠の回復を観測") + " · " : "") +
      tokenLimitEventKinds[event.kind]() +
      (event.cause ? " · " + tokenLimitEventCauses[event.cause]() : "");
  }
  function tokenLimitEventItem(event) {
    const item = el("li");
    const parts = [tokenTime(event.at), tokenLimitEventLabel(event)];
    if (event.windowKind) parts.push(tokenWindowKinds[event.windowKind]());
    if (event.shared) parts.push(tr("Shared", "共有枠"));
    item.append(el("strong", parts.join(" · ")));
    const unit = tokenLimitUnits[event.unit]?.() ?? tr("unit unknown", "単位不明");
    const amount = value => value === null ? tokenUnavailable() : tokenAmount(value) + " " + unit;
    const duration = value => value === null ? tokenUnavailable() : tokenAmount(value) + tr(" min", " 分");
    [[tr("Used", "使用量"), "used", amount], [tr("Limit", "上限"), "limit", amount],
      [tr("Reported reset", "リセット予定"), "resetsAt", tokenTime],
      [tr("Window duration", "枠の長さ"), "duration", duration]].forEach(([label, key, format]) => {
      if (event.before[key] !== event.after[key]) item.append(el("small", label + " · " + format(event.before[key]) + " → " + format(event.after[key])));
    });
    return item;
  }
  function tokenLimitEventList(events) {
    const list = el("ul", undefined, "token-limit-events");
    list.append(...events.map(tokenLimitEventItem));
    return list;
  }
  function tokenScopeLimitEvents(data, provider) {
    if (provider) return data?.providers[provider]?.limitEvents ?? null;
    const known = Object.values(data?.providers ?? {}).map(worker => worker.limitEvents).filter(Array.isArray);
    return known.length ? known.flat().sort((a, b) => a.at.localeCompare(b.at)) : null;
  }
  function tokenOutputMarkerLabel(change) {
    const label = change.kind === "process" ? tr("Process improvement", "プロセス改善") :
      tokenRecordedChange(change) ? tr("Skill update", "スキル更新") : tr("Skill repository activity", "スキルリポジトリの活動");
    return label + (change.provider ? " · " + tokenWorkerNames[change.provider] : "") + (change.pr ? " · PR #" + change.pr : "") +
      (change.skillNames?.length ? " · " + change.skillNames.join(", ") : "");
  }
  function tokenOutputMarkers(data) {
    const published = data?.efficiencyEvents ?? [];
    const process = events().filter(change => change.target_basis === "declared" && Number.isFinite(Date.parse(change.merged)) &&
      Number.isSafeInteger(change.number) && change.number > 0).map(change => ({
      kind: "process", pr: change.number, date: new Date(change.merged).toISOString().slice(0, 10),
      expectedEffects: Array.isArray(change.targets) ? change.targets : []
    }));
    const declared = new Map(process.map(change => [change.pr, change]));
    const byDate = new Map();
    for (const change of [...published, ...process]) {
      const group = byDate.get(change.date) ?? [];
      if (!group.some(item => item.kind === change.kind && item.pr === change.pr &&
          (item.provider ?? null) === (change.provider ?? null) && (item.appliedDate ?? null) === (change.appliedDate ?? null) &&
          (item.changedBy ?? null) === (change.changedBy ?? null) && (item.skillNames ?? []).join() === (change.skillNames ?? []).join())) {
        const effects = change.kind === "process" ? declared.get(change.pr)?.expectedEffects ?? [] : [];
        group.push({ ...change, expectedEffects: [...new Set([...(change.expectedEffects ?? []), ...effects])] });
      }
      byDate.set(change.date, group);
    }
    return byDate;
  }
  function tokenInterventionLabel(change) {
    const label = tokenOutputMarkerLabel(change);
    return change.pr ? link("pull/" + change.pr, label) : label;
  }
  function tokenDefaultInterventionDate(data, markers) {
    const days = core.tokenOutputDays(data?.daily, data?.generated_at);
    const dates = [...markers.keys()].sort().reverse();
    const recorded = dates.filter(date => markers.get(date).some(tokenRecordedChange));
    return recorded.find(date => {
      const { issues, commits } = core.tokenInterventionComparison(days, date);
      return issues !== null || commits !== null;
    }) ?? recorded[0] ?? dates[0] ?? null;
  }
  function tokenInterventions(markers, initialDate, onDateChange) {
    const dates = [...markers.keys()].sort().reverse();
    const block = el("div", undefined, "token-interventions");
    if (!dates.length) {
      block.append(el("p", tr("Published intervention dates are unavailable.", "公開施策日のデータは未取得です。"), "token-empty"));
      return block;
    }
    const control = el("label", tr("Intervention date (UTC)", "施策日（UTC）"), "token-trend-date");
    const select = el("select"), list = el("ul", undefined, "token-intervention-list");
    select.dataset.liveFocus = "token-intervention-date";
    list.setAttribute("aria-live", "polite");
    dates.forEach(date => select.append(el("option", date)));
    select.value = initialDate;
    const showDate = () => {
      list.replaceChildren(...markers.get(select.value).map(change => {
        const item = el("li"); item.append(tokenInterventionLabel(change));
        if (change.kind === "skill") {
          const counts = [[tr("Changed skills", "変更スキル数"), change.skillsChanged], [tr("Commits", "コミット"), change.skillCommits]];
          item.append(el("small", counts.map(([label, count]) => label + " · " + tokenObservedAmount(count)).join(" · ")));
          if (change.skillsChanged !== 0 && !change.skillNames?.length) {
            item.append(el("small", tr("Skill names", "スキル名") + " · " + tokenUnavailable()));
          }
        }
        item.append(el("small", tr("Changed by", "変更したエージェント") + " · " + (tokenWorkerNames[change.changedBy] ?? tokenUnavailable())));
        item.append(el("small", tr("Applied to", "適用先") + " · " + (tokenWorkerNames[change.provider] ?? tokenUnavailable()) +
          " · " + tr("Applied date", "適用日") + " · " + (change.appliedDate ?? tokenUnavailable())));
        const effects = [...change.expectedEffects].flatMap(key => {
          if (Object.hasOwn(metrics, key)) return [metrics[key]()];
          if (key === "routing") return [tr("CI routing", "CI 経路")];
          if (key === "work_per_token") return [tr("Work per token", "トークン当たりの仕事量")];
          return [];
        });
        item.append(el("small", tr("Expected effect", "期待効果") + " · " + (effects.join(" / ") || tokenUnavailable())));
        return item;
      }));
    };
    select.addEventListener("change", () => {
      tokenInterventionSelection = select.value;
      showDate();
      onDateChange(select.value);
    });
    control.append(select); showDate(); block.append(control, list);
    return block;
  }
  function tokenLandedItems(observation) {
    const list = el("ul");
    [
      [tr("Issue references", "着地 Issue の参照"), observation.issueRefs, "issues", "number"],
      [tr("Commit references", "着地コミットの参照"), observation.commitRefs, "commit", "sha"]
    ].forEach(([title, refs, kind, field]) => {
      const row = el("li", title + " · ");
      if (!refs?.length) {
        row.append(refs ? tr("No landings", "着地0件") : tr("Landing references for this scope and date are unavailable",
          "この範囲・日付の着地参照は未取得"));
      } else {
        refs.forEach((ref, index) => {
          if (index) row.append(", ");
          const label = field === "number" ? "#" + ref.number : ref.sha.slice(0, 8);
          const anchor = el("a", ref.repo + " " + label);
          anchor.href = "https://github.com/alopex-db/" + ref.repo + "/" + kind + "/" + ref[field];
          row.append(anchor);
        });
      }
      list.append(row);
    });
    return list;
  }
  function tokenOutputTrends(data, interventions, scope, limitEvents) {
    const section = el("div", undefined, "token-output");
    const provider = scope === "organization" ? null : scope;
    const days = core.tokenOutputDays(provider ? data?.providers[provider]?.daily : data?.daily, data?.generated_at);
    const latest = days.findLastIndex(day => day.landedIssues !== null || day.landedCommits !== null);
    if (!days.some(day => day.issuesPerWork !== null || day.commitsPerWork !== null)) {
      section.append(el("p", tr("Daily landed counts and measured work are unavailable for the same scope.",
        "同じ範囲の日別着地件数と計測作業量の組は未取得です。"), "token-empty"));
    }
    if (latest < 0) return section;
    const markers = new Map();
    interventions.forEach((changes, date) => changes.forEach(change => {
      if (!tokenRecordedChange(change)) return;
      if (provider && (change.provider || change.changedBy) && change.provider !== provider && change.changedBy !== provider) return;
      const plottedDate = provider && change.provider === provider ? change.appliedDate ?? date : date;
      const group = markers.get(plottedDate) ?? [];
      group.push(change); markers.set(plottedDate, group);
    }));
    const limitMarkers = new Map();
    limitEvents?.forEach(event => {
      const date = event.at.slice(0, 10), group = limitMarkers.get(date) ?? [];
      group.push(event); limitMarkers.set(date, group);
    });
    const graphs = el("div", undefined, "token-trend-metrics");
    const issues = tr("Landed issues", "着地した Issue"), commits = tr("Landed commits", "着地したコミット");
    const options = { markers, limitMarkers, valueText: tokenOutputNumber };
    const series = [["issuesPerWork", issues], ["commitsPerWork", commits]];
    const updates = series.filter(([key]) => days.some(day => day[key] !== null))
      .map(([key, label]) => tokenTrendFigure(graphs, days, label, [[key, label]], options));
    const select = el("select"), control = el("label", tr("Output observation date", "仕事量の観測日"), "token-trend-date");
    const readout = el("p", undefined, "token-output-day"); readout.setAttribute("aria-live", "polite");
    const landed = el("details", undefined, "token-landed-items"), landedRows = el("div"), dayLimits = el("div");
    landed.dataset.liveKey = "token-landed-items-" + scope;
    landed.append(el("summary", tr("Landed issues and commits on this date", "選択日の着地 Issue・コミット")), landedRows);
    select.dataset.liveFocus = "token-output-date-" + scope;
    days.forEach(day => select.append(el("option", day.date)));
    const saved = days.findIndex(day => day.date === tokenOutputSelection.get(scope));
    select.selectedIndex = saved < 0 ? latest : saved;
    const showDay = () => {
      const observation = days[select.selectedIndex];
      updates.forEach(update => update?.(select.selectedIndex));
      const work = core.valid(observation.work) ? tokenAmount(observation.work) + " " + tokenUnits() : tokenUnavailable();
      readout.replaceChildren(tr("Measured work", "計測作業量") + " · " + work +
        " · " + issues + " " + tokenObservedAmount(observation.landedIssues) + " · " + commits + " " + tokenObservedAmount(observation.landedCommits));
      for (const change of markers.get(observation.date) ?? []) {
        readout.append(" · ", tokenInterventionLabel(change));
      }
      landedRows.replaceChildren(tokenLandedItems(observation));
      const limitChanges = limitMarkers.get(observation.date) ?? [];
      dayLimits.replaceChildren(...(limitChanges.length ? [tokenLimitEventList(limitChanges)] : []));
    };
    select.addEventListener("change", () => { tokenOutputSelection.set(scope, select.value); showDay(); });
    control.append(select); showDay();
    section.append(control);
    if (updates.length) section.append(el("p", tr("Landed counts per million measured work tokens on complete UTC days.",
      "観測が完了した UTC 日の着地件数を、100 万作業トークン当たりで表示します。")), graphs);
    section.append(readout, dayLimits, landed);
    if (updates.length) {
      const plottedChanges = days.flatMap(day => markers.get(day.date) ?? []);
      const legend = el("div", undefined, "token-marker-legend");
      if (plottedChanges.some(change => change.kind === "skill")) {
        legend.append(el("small", tr("◆ Skill update", "◆ スキル更新"), "token-skill-marker"));
      }
      if (plottedChanges.some(change => change.kind === "process")) {
        legend.append(el("small", tr("■ Process improvement", "■ プロセス改善"), "token-process-marker"));
      }
      if (days.some(day => limitMarkers.has(day.date))) {
        legend.append(el("small", tr("▲ Observed limit change", "▲ 制限枠で観測された変化"), "token-limit-marker"));
      }
      if (legend.childElementCount) section.append(legend);
    }
    return section;
  }
  function tokenOutput(data, markers, initialDate) {
    let date = initialDate;
    const control = el("label", tr("Work output scope", "仕事量の集計範囲"), "token-trend-date");
    const select = el("select"), output = el("div"), comparison = el("section", undefined, "token-intervention-comparison");
    select.dataset.liveFocus = "token-output-scope";
    const scopes = { organization: tr("Organization", "組織全体"), ...tokenWorkerNames };
    Object.entries(scopes).forEach(([scope, label]) => {
      const option = el("option", label); option.value = scope; select.append(option);
    });
    select.value = tokenOutputScope;
    const showComparison = (selectedDate = date) => {
      date = selectedDate;
      const changes = (markers.get(date) ?? []).filter(tokenRecordedChange), scope = select.value;
      const heading = el("h3", tr("Before and after the selected change date", "選択した変更日の前後比較"));
      comparison.replaceChildren(heading);
      if (!date) {
        comparison.append(el("p", tr("Published change dates are unavailable.", "公開変更日は未取得です。")));
        return;
      }
      if (!changes.length) {
        comparison.append(el("p", date + " · " + tr("No skill or process change recorded for this date.",
          "この日のスキル・プロセス変更は記録されていません。")));
        return;
      }
      const provider = scope === "organization" ? null : scope;
      const applied = provider ? [...new Set(changes.filter(change => change.provider === provider && change.appliedDate)
        .map(change => change.appliedDate))].sort() : [date];
      if (!applied.length) {
        comparison.append(el("p", date + " · " + tr("An application date for this agent is unavailable from skill deployment or process rollout records.",
          "このエージェントへの適用日は、スキルの導入記録・プロセスの適用記録から未取得です。")));
        return;
      }
      const days = core.tokenOutputDays(provider ? data?.providers[provider]?.daily : data?.daily, data?.generated_at);
      comparison.append(el("small", tr("Up to seven calendar days on each side, excluding the change day.",
        "変更当日を除き、前後各7暦日から比較します。")));
      applied.forEach(day => {
        const result = core.tokenInterventionComparison(days, day), list = el("ul");
        [[tr("Landed issues", "着地した Issue"), result.issues], [tr("Landed commits", "着地したコミット"), result.commits]]
          .forEach(([metric, values]) => list.append(el("li", metric + " · " + (values
            ? tokenOutputNumber(values.before) + " → " + tokenOutputNumber(values.after) +
              tr(" · " + values.count + (values.count === 1 ? " observed day" : " observed days") + " on each side",
                " · 前後各 " + values.count + " 観測日")
            : tr("Paired daily landing counts and work tokens unavailable before or after the change",
              "変更前後のいずれかで、同じ範囲の日別着地件数と作業トークンの組は未取得")))));
        comparison.append(el("p", day + " (UTC) · " + tokenOutputUnit()), list);
        const periods = [result.issues, result.commits].filter(Boolean);
        if (!periods.length) return;
        const from = periods.map(period => period.from).sort()[0], through = periods.map(period => period.through).sort().at(-1);
        const limitEvents = tokenScopeLimitEvents(data, provider);
        const context = limitEvents?.filter(event => event.at.slice(0, 10) >= from && event.at.slice(0, 10) <= through);
        const label = tr("Limit changes in the comparison period", "比較対象期間の制限枠の変化");
        comparison.append(el("h4", label));
        if (context?.length) comparison.append(tokenLimitEventList(context));
        else comparison.append(el("p", context ? tr("No limit changes recorded.", "制限枠の変化の記録はありません。") :
          tr("Limit change observations are unavailable.", "制限枠の変化の観測記録は未取得です。")));
      });
    };
    const render = () => {
      const provider = select.value === "organization" ? null : select.value;
      output.replaceChildren(tokenOutputTrends(data, markers, select.value, tokenScopeLimitEvents(data, provider)));
      showComparison();
    };
    const changeScope = scope => { tokenOutputScope = select.value = scope; render(); };
    select.addEventListener("change", () => changeScope(select.value));
    control.append(select); render();
    return { elements: [control, output, comparison], showComparison, changeScope };
  }
  function tokenWorkerAssignments(worker, issues) {
    const group = el("div", undefined, "token-worker-assignments");
    const assignment = (title, rows, label) => {
      const section = el("section"); section.append(el("h4", title));
      if (!rows?.length) {
        section.append(el("p", rows ? tr("No assignments recorded.", "割り付けの記録はありません。") :
          tr("Assignments unavailable.", "割り付けデータ未取得。")));
        return section;
      }
      const list = el("ul");
      rows.slice().sort((a, b) => b.work - a.work).forEach(row => {
        const item = el("li"); item.append(label(row), " · " + tokenAmount(row.work) + " " + tokenUnits());
        const tiers = row.tiers ? Object.entries(row.tiers).map(([key, value]) =>
          tokenTier(key) + " " + tokenAmount(value)).join(" · ") : tr("Assignment tier unavailable", "割り付けの確度は未取得");
        if (row.tiers) item.append(el("small", tiers, "token-assignment-tier"));
        list.append(item);
      });
      if (rows.length > 8) {
        const disclosure = el("details", undefined, "token-assignment-list");
        disclosure.append(el("summary", tr("Assignments", "割り付け") + " · " + rows.length), list);
        section.append(disclosure);
      } else section.append(list);
      if (rows.some(row => !row.tiers)) section.append(el("small", tr("Assignment tier unavailable for some entries", "確度未取得 · " + rows.filter(row => !row.tiers).length + "件"), "token-assignment-tier"));
      return section;
    };
    group.append(assignment(tr("Issue assignments", "Issue への割り付け"), worker?.issues, row => {
      const label = "#" + row.number;
      return issues.has(row.number) ? detail("tokens", { token_issue: row.number }, label) : label;
    }), assignment(tr("Work category assignments", "作業種別への割り付け"), worker?.categories,
      row => tokenCategoryLabels[row.key]()));
    return group;
  }
  function tokenWorkerInstructions(rows, issues) {
    const section = el("section"); section.append(el("h4", tr("Recorded instructions", "指示の記録")));
    if (!rows?.length) {
      section.append(el("p", rows ? tr("No instructions recorded in this period.", "対象期間の指示記録は0件です。") :
        tr("Task dispatch and handover instruction records are unavailable.", "タスク依頼・引継ぎの指示記録は未取得です。")));
      return section;
    }
    const actions = {
      implement: tr("Implement", "実装"), coordinate: tr("Coordinate", "調整"), advise: tr("Advise", "助言"),
      handover: tr("Hand over", "引継ぎ"), pause: tr("Pause", "中断"), resume: tr("Resume", "再開")
    };
    const list = el("ul");
    rows.slice().sort((a, b) => b.at.localeCompare(a.at)).slice(0, 5).forEach(row => {
      const item = el("li");
      item.append(tokenTime(row.at) + " · " + actions[row.action]);
      if (row.issue) item.append(" · ", issues.has(row.issue)
        ? detail("tokens", { token_issue: row.issue }, "#" + row.issue) : "#" + row.issue);
      if (row.category) item.append(" · " + tokenCategoryLabels[row.category]());
      list.append(item);
    });
    section.append(list);
    if (rows.length > 5) section.append(el("small", tr("Latest 5 instructions", "直近5件の指示")));
    return section;
  }
  function tokenWorkerLimits(windows, limitEvents) {
    const section = el("section"); section.id = "token-worker-limits";
    section.append(el("h4", tr("Last observed limits and pace", "直近に観測した制限枠とペース")));
    if (!windows?.length) {
      section.append(el("p", tr("Limit windows and usage are unavailable.", "上限の計測窓と消費量のデータ未取得。")));
      return section;
    }
    const paceFormat = new Intl.NumberFormat(document.documentElement.lang, { maximumSignificantDigits: 3 });
    const measuredUnit = (value, unit) => value === null ? tokenUnavailable() : paceFormat.format(value) + " " + unit;
    const list = el("ul", undefined, "token-worker-windows"), now = Date.now();
    windows.forEach(window => {
      const item = el("li"), unit = tokenLimitUnits[window.unit]?.() ?? tr("unit unknown", "単位不明");
      const { perHour, reached, expired, needsNewSnapshot, needsNewPace, projectedAtReset, exhaustAt } =
        core.tokenWindowPace(window, now, limitEvents ?? []);
      const projection = needsNewSnapshot ? tr("Awaiting a new limit observation", "変更後の制限枠の観測待ち") :
        expired ? tr("Last reported reset time passed", "前回観測したリセット予定時刻を経過") :
          needsNewPace && perHour === null ? tr("Awaiting pace after the change", "変更後のペースの観測待ち") :
            measuredUnit(projectedAtReset, unit);
      item.append(el("strong", (tokenWindowKinds[window.kind]?.() ?? tr("Window unknown", "計測窓不明")) +
        (window.shared ? tr(" · Shared", " · 共有枠") : "")),
        el("span", tr("Used / limit", "使用量 / 上限") + " · " + tokenObservedAmount(window.used) + " / " + tokenObservedAmount(window.limit) + " " + unit),
        el("span", tr("Recorded at", "観測時刻") + " · " + tokenTime(window.observedAt) + " · " +
          tr("Reported reset", "観測時点のリセット予定") + " · " + tokenTime(window.resetsAt)),
        el("span", tr("Window observations", "同一枠の観測件数") + " · " + tokenObservedAmount(window.observations)),
        el("span", tr("Observed pace", "観測した消費ペース") + " · " +
          measuredUnit(perHour, unit + tr(" / hour", " / 時間"))),
        el("span", tr("Projected demand by reported reset", "リセット予定までの消費見込み") + " · " + projection));
      if (core.valid(window.duration)) item.append(el("span", tr("Reported window duration", "観測された枠の長さ") +
        " · " + tokenAmount(window.duration) + tr(" min", " 分")));
      if (reached) item.append(el("strong", tr("Limit reached at last observation", "前回の観測で上限に到達"), "token-worker-alert"));
      if (exhaustAt !== null) item.append(el("strong", tr("At this pace, limit could be reached by ", "このペースでの上限到達見込み ") +
        tokenTime(new Date(exhaustAt).toISOString()), "token-worker-alert"));
      list.append(item);
    });
    section.append(list);
    return section;
  }
  function tokenWorkTransitionItem(change, limitById) {
    const item = el("li", undefined, "token-work-transition");
    const direction = tokenWorkerNames[change.from] + (change.to ? " → " + tokenWorkerNames[change.to] : "");
    item.append(el("strong", tokenTime(change.at) + " · " + tokenTransitionKinds[change.kind]() + " · " + direction));
    if (change.issue || change.category) {
      const task = el("small", tr("Task", "対象作業") + " · ");
      if (change.issue) {
        const label = (change.repo ? change.repo + " " : "") + "#" + change.issue;
        if (change.repo) {
          const issue = el("a", label);
          issue.href = "https://github.com/alopex-db/" + change.repo + "/issues/" + change.issue;
          task.append(issue);
        } else task.append(label);
      }
      if (change.category) task.append(change.issue ? " · " : "", tokenCategoryLabels[change.category]());
      item.append(task);
    }
    if (change.to) item.append(el("small", tr("Work resumed at", "作業の再開時刻") + " · " + tokenTime(change.resumedAt)));
    const related = limitById.get(change.limitEventId);
    if (related) {
      const label = related.at > change.at ? tr("Limit change observed later", "後から確認した制限枠の変化") :
        tr("Linked limit observation", "対応する制限の観測");
      item.append(el("small", label + " · " + tokenTime(related.at) + " · " + tokenLimitEventLabel(related)));
    }
    return item;
  }
  function tokenWorkerContinuity(data, provider, events) {
    const section = el("section", undefined, "token-continuity"); section.id = "token-work-continuity";
    section.append(el("h4", tr("Observed limit changes and work continuity", "制限枠の変化と作業継続の記録")));
    const transitions = data?.workTransitions?.filter(change => change.from === provider || change.to === provider);
    if (!events?.length) {
      section.append(el("p", events ? tr("No limit changes recorded.", "制限枠の変化の記録はありません。") :
        tr("Limit change observations are unavailable.", "制限枠の変化の観測記録は未取得です。")));
    }
    if (!transitions?.length) {
      section.append(el("p", transitions ? tr("No reassignments, handovers, or reservations recorded.", "振り替え・引継ぎ・利用枠温存の記録はありません。") :
        tr("Reassignment, handover, and capacity reservation records are unavailable.",
          "振り替え・引継ぎ・利用枠温存の実行記録は未取得です。")));
    }
    const allLimits = tokenScopeLimitEvents(data, null) ?? [];
    const limitById = new Map(allLimits.filter(event => event.id).map(event => [event.id, event]));
    const timeline = [...(events ?? []).map(event => ({ at: event.at, item: tokenLimitEventItem(event) })),
      ...(transitions ?? []).map(change => ({ at: change.at, item: tokenWorkTransitionItem(change, limitById) }))]
      .sort((a, b) => b.at.localeCompare(a.at));
    if (timeline.length) {
      const list = el("ul", undefined, "token-limit-events");
      list.append(...timeline.slice(0, 6).map(entry => entry.item)); section.append(list);
    }
    if (timeline.length > 6) {
      const earlier = el("details"), list = el("ul", undefined, "token-limit-events");
      earlier.dataset.liveKey = "token-earlier-continuity-" + provider;
      list.append(...timeline.slice(6).map(entry => entry.item));
      earlier.append(el("summary", tr("Earlier observations and work transitions", "それ以前の観測・作業移管")), list);
      section.append(earlier);
    }
    return section;
  }
  function tokenWorkerSessions(sessions) {
    const section = el("section", undefined, "token-worker-sessions");
    section.append(el("h4", tr("Session lifecycle", "セッションのライフサイクル")));
    const data = sessions ?? {};
    const context = data.contextUsed == null && data.contextCapacity == null ? tokenUnavailable() :
      tokenObservedAmount(data.contextUsed) + " / " + tokenObservedAmount(data.contextCapacity) + " " + tr("tokens", "トークン");
    const counts = rows => {
      const list = el("ul");
      rows.forEach(([label, value]) => list.append(el("li", label + " · " + tokenObservedAmount(value))));
      return list;
    };
    const groups = el("div", undefined, "token-session-populations");
    const threads = el("div"), states = el("div");
    threads.append(el("strong", tr("Work threads", "作業集計スレッド")), counts([
        [tr("Threads", "スレッド"), data.threads], [tr("Active in last 24 hours", "過去24時間の活動"), data.active24h],
        [tr("Active in last 7 days", "過去7日の活動"), data.active7d]
      ]));
    states.append(el("strong", tr("Observed sessions", "状態観測セッション")), counts([
        [tr("Ready", "待機"), data.ready], [tr("Stopped", "停止"), data.stopped], [tr("Archived", "アーカイブ"), data.archived]
      ]), el("p", tr("State observed at", "状態の観測時刻") + " · " + tokenTime(data.observedAt)));
    groups.append(threads, states);
    section.append(el("p", tr("Context occupancy", "文脈占有") + " · " + context),
      counts([[tr("Handovers", "引継ぎ"), data.handovers], [tr("Dead sessions", "継続不能セッション"), data.dead]]), groups);
    return section;
  }
  function tokenWorkers(data, showOutcomes) {
    const section = el("div", undefined, "token-workers");
    const controls = el("div", undefined, "token-worker-controls");
    controls.setAttribute("role", "group");
    controls.setAttribute("aria-label", tr("Choose an agent", "エージェントを選択"));
    const content = el("section", undefined, "token-worker-detail"); content.id = "token-worker-detail";
    const providers = data?.providers ?? {}, issues = new Set((data?.issues ?? []).map(issue => issue.number));
    const renderWorker = key => {
      buttons.forEach((control, provider) => control.setAttribute("aria-pressed", String(provider === key)));
      const worker = providers[key], heading = el("h3", tokenWorkerNames[key]);
      const outcomes = el("a", tr("View " + tokenWorkerNames[key] + " outcomes", tokenWorkerNames[key] + " の成果を見る"));
      outcomes.href = "#token-efficiency";
      outcomes.addEventListener("click", () => showOutcomes(key));
      content.replaceChildren(heading, tokenWorkerLimits(worker?.windows, worker?.limitEvents),
        tokenWorkerContinuity(data, key, worker?.limitEvents), tokenWorkerAssignments(worker, issues),
        tokenWorkerInstructions(worker?.instructions, issues), tokenWorkerSessions(worker?.sessions), outcomes);
    };
    const buttons = new Map(Object.entries(tokenWorkerNames).map(([key, name]) => {
      const control = button(null, () => { selectedTokenProvider = key; renderWorker(key); });
      control.dataset.liveFocus = "token-worker-" + key;
      control.setAttribute("aria-controls", content.id);
      const work = providers[key]?.work;
      control.append(providerLabel(key),
        el("small", core.valid(work) ? tokenAmount(work) + " " + tokenUnits() : tr("Work data unavailable", "作業量未取得")));
      controls.append(control);
      return [key, control];
    }));
    section.append(controls, content);
    renderWorker(selectedTokenProvider ?? Object.keys(providers)[0] ?? "codex");
    return section;
  }
  function tokenMeasurement(data, chart) {
    const content = el("div", undefined, "token-measurement");
    if (!data) {
      content.append(pending.has("tokens")
        ? el("p", tr("Loading token measurements…", "トークン計測の取得中…"), "token-empty")
        : el("p", tr("Token measurements are unavailable.", "トークン計測データは未取得です。"), "token-unavailable"));
      return content;
    }
    const coverage = data.coverage;
    const days = chart?.days ?? [], first = days[0]?.date, last = days.at(-1)?.date;
    content.append(el("p", tr("Snapshot ", "取得時点 ") + data.generated_at + (first && last
        ? " · " + tr("Daily window ", "日別対象期間 ") + first + " – " + last +
          (last === new Date(data.generated_at).toISOString().slice(0, 10) ? tr(" · Today may be partial", " · 当日分は途中経過") : "")
        : ""), "token-freshness"), tokenStats([
      [tr("Measured total", "計測総量"), tokenAmount(coverage.total_work), tokenUnits()],
      [tr("Measurement coverage", "計測カバー率"), tokenRate(coverage.measured_turns, coverage.turns),
        tokenAmount(coverage.measured_turns) + " / " + tokenAmount(coverage.turns) + " " + tr("turns", "ターン")]
    ]));
    content.querySelectorAll(".token-stat").forEach(n => n.append(el("small",
      tr("Comparison unavailable · judgment pending", "比較根拠なし・判定保留"), "flow-comparison-status")));
    if (streams.tokens.status === "partial") content.append(el("p",
      tr("The latest token snapshot is partial.", "最新のトークン計測結果は一部のみです。"), "token-partial"));
    return content;
  }
  function tokenManagementLoop(data, details) {
    const panel = el("div", undefined, "token-overview"); panel.id = "token-work";
    const nav = el("nav", undefined, "token-loop-nav"), links = el("ol");
    nav.setAttribute("aria-label", tr("Token management loop", "トークン管理の流れ"));
    nav.append(links);
    const chart = data && core.tokenChart(data), markers = tokenOutputMarkers(data);
    if (chart) chart.days = chart.days.slice(-tokenDisplayDays);
    const initialDate = markers.has(tokenInterventionSelection) ? tokenInterventionSelection : tokenDefaultInterventionDate(data, markers);
    const output = tokenOutput(data, markers, initialDate);
    const assignment = [];
    if (data) {
      const { attributed_work, unattributed_work, total_work } = data.coverage;
      const assignmentStats = tokenStats([
        [tr("Assigned work", "割り付け済み作業量"), tokenAmount(attributed_work), tokenUnits()],
        [tr("Unattributed residual", "未帰属残差"), tokenAmount(unattributed_work), tokenUnits()],
        [tr("Overall assignment rate", "全体の割り付け率"), tokenRate(attributed_work, total_work)]
      ]);
      assignmentStats.querySelectorAll(".token-stat").forEach(card => card.append(el("small",
        tr("Comparison unavailable · judgment pending", "比較根拠なし・判定保留"), "flow-comparison-status")));
      assignment.push(assignmentStats);
    }
    assignment.push(tokenChart(chart));
    if (data) assignment.push(tokenTrends(chart, data.categories));
    if (details) {
      const jump = el("a", tr("See assignment details", "割り付け詳細を見る"));
      jump.href = "#" + details.id;
      jump.addEventListener("click", () => { details.open = true; });
      assignment.push(jump);
    }
    const steps = [
      ["token-measure", tr("Measure", "計測"), tr("Measured token use", "トークン消費の計測"), tokenMeasurement(data, chart)],
      ["token-assign", tr("Assignments", "割り付け"), tr("Work assigned to issues and categories", "Issue・作業種別への割り付け"), ...assignment],
      ["token-workers", tr("Agents", "エージェント"), tr("Agent work, limits, and sessions", "エージェント別の作業・制限枠・セッション"), tokenWorkers(data, output.changeScope)],
      ["token-intervene", tr("Changes", "変更"), tr("Skill updates and process changes", "スキル更新・プロセス変更"), tokenInterventions(markers, initialDate, output.showComparison)],
      ["token-efficiency", tr("Outcomes", "成果"), tr("Work landed per token", "トークン当たりの仕事量"), ...output.elements]
    ];
    steps.forEach(([id, label, title, ...children]) => {
      const anchor = el("a", label); anchor.href = "#" + id;
      const item = el("li"); item.append(anchor); links.append(item);
      const step = el("section", undefined, "token-panel token-step"); step.id = id;
      step.append(el("h2", title), ...children);
      panel.append(step);
    });
    return [nav, panel];
  }
  let usageTab = "tokens", usageDays = 30;
  function activeT3Usage(data) {
    const candidates = [data?.cost_estimate, streams.local?.data?.cost_estimate].filter(v => v?.schema === "flow-t3-usage-v1");
    const live = candidates.sort((a,b) => (b.source_updated_at || "").localeCompare(a.source_updated_at || ""))[0];
    if (live && (!t3UsageSnapshot || (live.source_updated_at || "") >= (t3UsageSnapshot.source_updated_at || ""))) return live;
    return t3UsageSnapshot;
  }
  function usagePeriodLabel(days) {
    return days === 1 ? tr("Today (UTC)", "本日（UTC）") : tr(days + "d", days + "日");
  }
  function formatUsd(amount) {
    return "$" + new Intl.NumberFormat(document.documentElement.lang || "en", {
      minimumFractionDigits: 2, maximumFractionDigits: 2
    }).format(amount);
  }
  function tokenUsageSummary(data, compact = false, sharedPeriod = false) {
    const box = el("section", undefined, "token-usage-summary" + (compact ? " usage-compact" : ""));
    const t3Source = activeT3Usage(data);
    const t3 = core.t3CostSummary(t3Source, usageDays);
    const headerRow = el("div", undefined, "usage-header-row");
    headerRow.append(el("h2", tr("Usage", "使用量")));
    if (usageTab === "cost" && t3?.sourceUpdatedAt) {
      const group = el("span", undefined, "flow-source-freshness-group");
      group.append(el("small", tr("T3 accumulated ", "t3蓄積 ") + formatUtcMinute(t3.sourceUpdatedAt), "flow-source-freshness"));
      if (t3.pricingUpdatedAt) {
        group.append(el("small", tr("Rate table ", "単価表 ") + t3.pricingUpdatedAt.slice(0, 10) + " UTC", "flow-source-freshness"));
      }
      headerRow.append(group);
    } else {
      headerRow.append(sourceFreshness(["tokens"]));
    }
    box.append(headerRow);
    const controls = el("div", undefined, "usage-controls");
    const tabs = el("div", undefined, "flow-live-period-switch");
    tabs.setAttribute("aria-label", tr("Usage view", "使用量の表示"));
    [["cost", "Cost", "$"], ["tokens", "Tokens", "▥"], ["limits", "Limits", "◷"]].forEach(([key, label, symbol]) => {
      const b = button(null, () => { usageTab = key; queueRender(true); });
      b.append(compactMark(symbol), el("span", label));
      b.setAttribute("aria-pressed", String(usageTab === key)); tabs.append(b);
    });
    const periods = el("div", undefined, "flow-live-period-switch");
    periods.setAttribute("aria-label", tr("Usage period", "使用量の表示期間"));
    periods.setAttribute("title", tr("Usage period", "使用量の表示期間"));
    [1, 7, 30, 90].forEach(days => {
      const b = button(usagePeriodLabel(days), () => { usageDays = days; queueRender(true); });
      b.setAttribute("aria-pressed", String(usageDays === days)); periods.append(b);
    });
    controls.append(tabs);
    if (!sharedPeriod && usageTab !== "limits") controls.append(periods);
    box.append(controls);
    const range = core.usageCalendarRange(usageDays);
    const days = core.usageCalendarDays(data?.daily, usageDays);
    if (usageTab === "cost") {
      if (t3 && (t3.pricedTurns > 0 || t3.unpricedTurns > 0)) {
        const headline = el("div", undefined, "usage-headline-row");
        headline.append(
          el("strong", t3.pricedTurns > 0 ? core.compactNumber(t3.usd, document.documentElement.lang, "USD") : tr("No priced turns", "単価判明分なし"), "flow-overview-value flow-card-number"),
          el("span", tr("API estimate", "API換算推定 · API estimate"), "usage-estimate-badge")
        );
        box.append(headline);
        box.append(el("small", t3.rangeStart + " – " + t3.rangeEnd + " UTC", "usage-period-note"));
        const unpricedPct = (t3.unpricedRatio * 100).toFixed(1) + "%";
        const unpricedNames = Object.keys(t3.unpricedModels || {}).sort();
        const unpricedLine = el("small",
          tr("Unpriced", "単価不明") + " " + unpricedPct + (unpricedNames.length ? " · " + unpricedNames.join(", ") : ""),
          t3.unpricedTokens > 0 ? "usage-unpriced-note" : "usage-period-note");
        box.append(unpricedLine);
        const typeRow = el("div", undefined, "usage-cost-types");
        [
          [tr("Input", "入力"), t3.tokenTypeUsd.input],
          [tr("Output", "出力"), t3.tokenTypeUsd.output],
          [tr("Cache read", "キャッシュ読"), t3.tokenTypeUsd.cacheRead],
          [tr("Cache write", "キャッシュ書"), t3.tokenTypeUsd.cacheWrite]
        ].forEach(([label, val]) => {
          const item = el("span");
          item.append(label + " ", compactValue(val, "USD"));
          typeRow.append(item);
        });
        box.append(typeRow);
        const costBars = el("div", undefined, "token-daily-bars");
        const maxUsd = Math.max(0.01, ...t3.daily.map(d => d.api_estimate_usd || 0));
        const byDate = new Map(t3.daily.map(d => [d.date, d]));
        const firstMs = Date.parse(t3.rangeStart + "T00:00:00Z");
        costBars.style.setProperty("--usage-days", String(usageDays));
        for (let i = 0; i < usageDays; i++) {
          const date = new Date(firstMs + i * 86400000).toISOString().slice(0, 10);
          const d = byDate.get(date);
          const bar = el("span", undefined, d && d.api_estimate_usd > 0 ? "token-daily-bar usage-stacked-day" : "usage-missing-day");
          if (d && d.api_estimate_usd > 0) {
            bar.style.height = (100 * d.api_estimate_usd / maxUsd) + "%";
            for (const [prov, info] of Object.entries(d.providers || {})) {
              if (!info?.api_estimate_usd) continue;
              const seg = el("span", undefined, "usage-segment usage-segment-" + prov);
              seg.style.height = (100 * info.api_estimate_usd / d.api_estimate_usd) + "%";
              bar.append(seg);
            }
          }
          bar.title = date + " · " + (d ? exactNumber(d.api_estimate_usd, "USD") + " (API estimate)" : tr("No observation", "未観測"));
          costBars.append(bar);
        }
        const costDates = el("div", undefined, "usage-date-labels");
        costDates.append(el("span", t3.rangeStart));
        if (usageDays > 2) costDates.append(el("span", new Date(firstMs + Math.floor(usageDays / 2) * 86400000).toISOString().slice(0, 10)));
        costDates.append(el("span", t3.rangeEnd));
        const costPlot = el("div", undefined, "usage-daily-plot");
        const costAxis = el("div", undefined, "usage-daily-axis");
        costAxis.append(el("span", formatUsd(maxUsd)), el("span", "$0"));
        const costChart = el("div", undefined, "usage-daily-chart");
        costChart.append(costBars, costDates);
        costPlot.append(costAxis, costChart);
        box.append(costPlot);
        const provGrid = el("div", undefined, "usage-providers");
        Object.entries(t3.providers)
          .sort(([, a], [, b]) => (b.usd - a.usd) || ((b.pricedTokens + b.unpricedTokens) - (a.pricedTokens + a.unpricedTokens)))
          .forEach(([provider, info]) => {
            const pTotal = info.pricedTokens + info.unpricedTokens;
            const pUnpriced = pTotal > 0 ? 100 * info.unpricedTokens / pTotal : 0;
            const share = t3.usd > 0 ? (100 * info.usd / t3.usd).toFixed(1) + "%" : "—";
            const row = el("div");
            row.append(
              providerLabel(provider),
              el("span", info.pricedTurns > 0 ? core.compactNumber(info.usd, document.documentElement.lang, "USD") : tr("Unpriced", "単価不明")),
              el("span", info.pricedTurns > 0 ? share + (pUnpriced > 0 ? " · Unpriced " + pUnpriced.toFixed(1) + "%" : "") : "Unpriced " + pUnpriced.toFixed(1) + "%")
            );
            provGrid.append(row);
          });
        if (provGrid.children.length) box.append(provGrid);
      } else {
        box.append(el("strong", tr("Cost unavailable", "費用未取得"), "flow-overview-value"),
          el("small", tr("No T3 cost observations in this period. Individually measured work costs remain in the work table.",
            "対象期間のT3費用に観測値がありません。個別に計測した費用は仕事一覧で確認できます。")));
      }
    } else if (usageTab === "limits") {
      const limits = el("div", undefined, "usage-limit-grid");
      Object.entries(data?.providers ?? {}).forEach(([provider, info]) => {
        (info.windows ?? []).forEach(w => {
          if (!core.valid(w.used) || !core.valid(w.limit) || !w.limit) return;
          const card = el("div", undefined, "usage-limit-card");
          const remaining = Math.max(0, 100 * (1 - w.used / w.limit));
          const bar = el("progress"); bar.max = w.limit; bar.value = Math.max(0, w.limit - w.used);
          bar.setAttribute("aria-label", tr("Remaining capacity at observation", "観測時の残り枠"));
          const title = el("span", undefined, "usage-limit-name");
          title.append(providerLabel(provider), " · ", tokenWindowKinds[w.kind]?.() ?? tr("Unknown window", "枠不明"));
          const value = el("strong", undefined, "usage-limit-value");
          value.append(el("span", new Intl.NumberFormat(document.documentElement.lang, { maximumFractionDigits: 1 }).format(remaining) + "%"),
            el("small", tr("remaining", "残り")));
          card.append(title, value, bar);
          const pace = core.tokenWindowPace(w, Date.now(), info.limitEvents ?? []);
          const reset = w.resetsAt ? tokenTime(w.resetsAt) : tr("Reset time unavailable", "リセット時刻不明");
          const until = Date.parse(w.resetsAt) - Date.now();
          const resetIn = Number.isFinite(until) && until > 0 ? " · " + tr("Reset in", "リセットまで") + " " +
            Math.ceil(until / 3600000) + tr(" h", " 時間") : "";
          const status = pace.expired ? ["×", tr("Expired", "期限切れ"), "expired"] :
            pace.projectedAtReset === null ? ["?", tr("Unknown", "判定なし"), "unknown"] :
              pace.projectedAtReset > w.limit ? ["↑", tr("Ahead", "超過"), "ahead"] :
                pace.projectedAtReset < w.limit ? ["✓", tr("On pace", "順調"), "under"] : ["＝", tr("At limit", "上限通り"), "on"];
          const readings = el("div", undefined, "usage-limit-readings");
          const state = el("span", undefined, "usage-limit-state usage-limit-state-" + status[2]);
          state.setAttribute("aria-label", status[1]);
          state.append(el("span", status[0], "usage-limit-state-icon"), el("span", status[1]));
          readings.append(el("small", reset + resetIn), state);
          if (w.observedAt) {
            card.dataset.observedAt = w.observedAt;
            card.setAttribute("aria-label", title.textContent + " · " + status[1] + " · " + tokenTime(w.observedAt));
          }
          card.append(readings);
          limits.append(card);
        });
      });
      box.append(limits);
      if (!limits.children.length) box.append(el("small", tr("No published limit observations.", "制限枠の公開観測なし。")));
    } else if (data) {
      const total = days.reduce((s, d) => s + d.work, 0);
      const headline = el("div", undefined, "usage-current-value");
      headline.setAttribute("aria-label", tr("Work tokens", "作業トークン"));
      headline.append(
        el("strong", days.length ? core.compactNumber(total, document.documentElement.lang) : tokenUnavailable(), "flow-overview-value"),
        el("small", tokenUnits(), "usage-value-unit")
      );
      box.append(headline,
        el("small", range ? range.start + " – " + range.end + " UTC" : tr("No observed days", "観測日なし"), "usage-period-note"));
      const bars = el("div", undefined, "token-daily-bars");
      const max = Math.max(1, ...days.map(d => d.work));
      const composition = core.usageComposition(days, data.providers, usageDays);
      const first = range ? range.firstMs : Date.parse(days[0]?.date);
      const count = range ? usageDays : 0;
      const byDate = new Map(days.map(d => [d.date, d]));
      const partsByDate = new Map(composition.points.map(p => [p.date, p]));
      bars.style.setProperty("--usage-days", String(Math.max(count, 1)));
      for (let i = 0; i < count; i++) {
        const date = new Date(first + i * 86400000).toISOString().slice(0, 10), d = byDate.get(date);
        const bar = el("span", undefined, d ? "token-daily-bar" : "usage-missing-day");
        if (d) bar.style.height = 100 * d.work / max + "%";
        const parts = partsByDate.get(date);
        if (d && parts && d.work > 0) {
          bar.classList.add("usage-stacked-day");
          for (const [key, amount] of [...Object.entries(parts.parts), ["unattributed", parts.remainder]]) {
            if (!amount) continue;
            const segment = el("span", undefined, "usage-segment usage-segment-" + key);
            segment.style.height = 100 * amount / d.work + "%";
            bar.append(segment);
          }
        }
        bar.title = date + " · " + (d ? tokenAmount(d.work) : tr("No observation", "未観測")); bars.append(bar);
      }
      const dates = el("div", undefined, "usage-date-labels");
      dates.append(el("span", range?.start || days[0]?.date || "—"));
      if (count > 2) dates.append(el("span", new Date(first + Math.floor(count / 2) * 86400000).toISOString().slice(0, 10)));
      dates.append(el("span", range?.end || days.at(-1)?.date || "—"));
      const plot = el("div", undefined, "usage-daily-plot");
      const axis = el("div", undefined, "usage-daily-axis");
      const axisNumber = new Intl.NumberFormat("en-US", { notation: "compact", maximumSignificantDigits: 3 });
      axis.append(el("span", axisNumber.format(max)), el("span", "0"));
      const chart = el("div", undefined, "usage-daily-chart");
      chart.append(bars, dates);
      plot.append(axis, chart); box.append(plot);
      const totals = el("div", undefined, "usage-totals");
      [["Turns", "ターン", days.reduce((s, d) => s + d.turns, 0), tr("In selected period", "選択期間")],
       ["Measured turns", "計測ターン", days.reduce((s, d) => s + d.measured_turns, 0), tr("With measured token usage", "使用量を計測")]].forEach(([en, ja, v, note]) => {
        const row = el("div", undefined, "usage-total-card");
        row.append(el("span", tr(en, ja)), compactValue(v), el("small", note));
        totals.append(row);
      });
      const totalsBlock = el("section", undefined, "usage-totals-block");
      totalsBlock.append(el("h3", tr("Totals", "合計")), totals);
      box.append(totalsBlock);
      const providers = el("div", undefined, "usage-providers");
      Object.entries(composition.totals).forEach(([provider, amount]) => {
        const row = el("div");
        row.append(providerLabel(provider), compactValue(amount),
          el("span", total ? (100 * amount / total).toFixed(1) + "%" : "—"));
        providers.append(row);
      });
      const remainder = composition.points.reduce((s, p) => s + p.remainder, 0);
      if (remainder > 0) {
        const row = el("div");
        row.append(el("strong", tr("Source unknown", "提供元不明"), "usage-key usage-key-unattributed"),
          compactValue(remainder), el("span", (100 * remainder / total).toFixed(1) + "%"));
        providers.append(row);
      }
      if (providers.children.length) {
        box.append(providers);
      }
      if (!composition.reconciled) box.append(el("small", tr("Source totals exceed the published daily total; breakdown withheld.",
        "提供元別合計が日次総量を超えるため、内訳は表示しません。")));
    }
    return box;
  }
  let workKind = "all", workDifficulty = "all";
  const workStatus = value => ({ accepted: tr("Accepted", "受入済み"), pending: tr("Pending", "保留"),
    rejected: tr("Not accepted", "受入に至らず") })[value] || tr("Unknown", "不明");
  const workKindName = value => ({ implementation: tr("Implementation", "実装"), fix: tr("Fix", "修正"),
    test: tr("Test", "検証"), research: tr("Research", "調査"), review: tr("Review", "レビュー") })[value] || value;
  const workDifficultyName = value => ({ low: tr("Low", "低"), medium: tr("Medium", "中"), high: tr("High", "高") })[value] || value;
  function exactNumber(value, unit = "") {
    return core.valid(value) ? new Intl.NumberFormat(document.documentElement.lang || "en", {maximumFractionDigits: 12}).format(value) + (unit ? " " + unit : "") : tr("Not measured", "未計測");
  }
  function compactValue(value, unit = "") {
    const span = el("span", core.compactNumber(value, document.documentElement.lang || "en", unit), "work-number");
    span.title = exactNumber(value, unit);
    return span;
  }
  function workDuration(seconds) {
    if (!core.valid(seconds)) return "—";
    if (seconds < 60) return core.compactNumber(seconds, document.documentElement.lang || "en", tr("s", "秒"));
    return core.compactNumber(seconds / (seconds < 3600 ? 60 : 3600), document.documentElement.lang || "en", seconds < 3600 ? tr("min", "分") : tr("h", "時間"));
  }
  function workHref(record) {
    const url = new URL(location.href);
    url.searchParams.set("view", "tokens"); url.searchParams.set("work_id", record.work_id);
    url.searchParams.set("attempt_id", record.attempt_id); url.searchParams.set("days", usageDays);
    url.hash = ""; return url.href;
  }
  function workName(record) {
    return record.title || streams.prs?.data?.prs?.[String(record.pr)]?.title || record.work_id;
  }
  function workDetailPage(record, measured, range) {
    const root = el("section", undefined, "flow-details-view work-outcomes-page work-exact-detail");
    root.append(detail("tokens", {days: usageDays}, tr("← Outcomes and usage", "← 開発成果と使用量")), el("h1", workName(record)));
    root.append(el("p", range.start + " – " + range.end + " UTC", "work-period-label"));
    const definition = el("dl", undefined, "work-exact-values");
    const rows = [
      [tr("Outcome", "成果"), workStatus(record.acceptance_result)],
      [tr("Acceptance basis", "受入根拠"), record.acceptance_basis === "merged_ci" ? tr("Merged + successful head CI; independent approval is separate", "マージと対象SHAのCI成功。独立承認は別に確認") : record.acceptance_basis === "pending_evidence" || !record.acceptance_basis ? tr("Evidence pending", "受入根拠を確認中") : record.acceptance_basis],
      [tr("Agent (explicit)", "担当（明示記録）"), record.agent_id],
      [tr("Work / attempt", "作業 / 試行"), record.work_id + " / " + record.attempt_id],
      [tr("Type / difficulty / risk", "種類 / 難易度 / リスク"), [workKindName(record.kind), workDifficultyName(record.difficulty), workDifficultyName(record.risk)].join(" / ")],
      [tr("Work tokens", "作業トークン"), exactNumber(measured?.tokens)],
      [tr("Token basis", "トークン根拠"), ({ attempt: tr("Explicit attempt measurement", "試行単位の明示計測"), commit: tr("Unique confirmed commits", "一意に結合した確定コミット"), missing: tr("No confirmed link", "確定した結合なし") })[measured?.source || "missing"]],
      [tr("Cost", "費用"), exactNumber(record.cost, record.currency)],
      [tr("Cost basis", "費用根拠"), record.cost_basis === "api_estimate" ? tr("API-equivalent estimate, not an invoice", "API換算推定・請求額ではありません") : core.valid(record.cost) ? tr("Explicit reported cost", "明示された記録値") : tr("Not measured", "未計測")],
      [tr("Unpriced token share", "単価不明トークンの割合"), core.valid(record.unpriced_ratio) ? exactNumber(record.unpriced_ratio * 100, "%") : tr("Not measured", "未計測")],
      [tr("Elapsed work time", "作業の経過時間"), exactNumber(record.elapsed_seconds, tr("seconds", "秒"))],
      [tr("Started / ended", "開始 / 終了"), (record.started_at || "—") + " / " + (record.ended_at || "—")],
      [tr("PR creation to merge", "PR作成からマージまで"), exactNumber(record.pr_cycle_seconds, tr("seconds", "秒"))],
      [tr("Explicit interventions", "明示された介入"), Array.isArray(record.interventions) ? String(record.interventions.length) : tr("Not recorded", "未記録")],
      [tr("Independent human reviews", "独立した人間レビュー"), Number.isInteger(record.human_review_submissions) ? String(record.human_review_submissions) : tr("Not checked", "未確認")],
      [tr("Change requests", "変更要求"), Number.isInteger(record.observed_change_requests) ? String(record.observed_change_requests) : tr("Not checked", "未確認")],
      [tr("First attempt", "初回試行"), record.attempt_index === 1 ? tr("Explicitly recorded", "明示記録あり") : tr("Not established", "未確定")]
    ];
    rows.forEach(([label,value]) => definition.append(el("dt",label),el("dd",value)));
    root.append(definition, el("h2", tr("Acceptance evidence", "受入の証拠")));
    if (Number.isInteger(record.pr)) { const a=el("a", "PR #" + record.pr); a.href="https://github.com/" + (record.repository || "alopex-db/alopex") + "/pull/" + record.pr; root.append(a); }
    const conditions=el("ul"); (record.acceptance_conditions || []).forEach(v=>conditions.append(el("li",v))); root.append(conditions);
    if (Array.isArray(record.interventions) && record.interventions.length) {
      root.append(el("h2",tr("Intervention details", "介入の詳細")));
      const list=el("ul"); record.interventions.forEach(v=>list.append(el("li",[v.kind,v.weight,v.at].filter(Boolean).join(" · ")))); root.append(list);
    }
    return root;
  }
  function tokenManagementPage() {
    const params = new URL(location.href).searchParams;
    const requestedDays=Number(params.get("days"));
    if ([1,7,30,90].includes(requestedDays)) usageDays=requestedDays;
    const data=core.tokenData(streams.tokens), work=streams.local?.data?.work_evidence;
    const scope=core.workPeriod(work,usageDays), range=scope.range;
    const allUsage=core.workAttemptUsage(work?.records || [], data?.commits || []);
    if (params.has("work_id")) {
      const matches=(work?.records || []).filter(r=>r.work_id===params.get("work_id") && r.attempt_id===params.get("attempt_id"));
      if (matches.length===1) return workDetailPage(matches[0],allUsage.find(r=>r.record===matches[0]),range);
    }
    if (params.has("token_issue")) {
      const root=el("section",undefined,"flow-details-view"); root.append(el("h1",tr("Assignment detail", "割り付け詳細")),tokenDetail(data,params.get("token_issue"))); return root;
    }
    const root=el("section",undefined,"flow-details-view work-outcomes-page");
    root.append(detail(null,{},tr("← Dashboard","← ダッシュボード")));
    const header=el("header",undefined,"work-page-header");
    if (document.querySelector('meta[name="flow-preview"]')) header.append(el("small",tr("PR preview","PRプレビュー"),"usage-estimate-badge"));
    header.append(el("div",tr("DEVELOPMENT / WORK & RESOURCES","DEVELOPMENT / 成果と負担"),"work-eyebrow"),el("h1",tr("Development outcomes and usage","開発成果と使用量")));
    const controls=el("div",undefined,"work-global-controls");
    controls.append(el("span", "alopex-db/alopex", "work-scope"));
    const periods=el("div",undefined,"flow-live-period-switch"); periods.setAttribute("aria-label",tr("Page period","ページ全体の期間"));
    [1,7,30,90].forEach(days=>{const b=button(usagePeriodLabel(days),()=>{
      usageDays=days; tokenDisplayDays=days; const url=new URL(location.href); url.searchParams.set("days",days); history.replaceState(null,"",url); queueRender(true);
    }); b.setAttribute("aria-pressed",String(days===usageDays)); periods.append(b);});
    controls.append(periods); header.append(controls,el("p",range.start+" – "+range.end+" UTC", "work-period-label"));
    root.append(header);
    const summary=el("section",undefined,"work-outcome-summary"); summary.append(el("h2",tr("Outcomes in recorded work","記録された仕事の成果")));
    const tiles=el("div",undefined,"work-summary-grid");
    const rejected=scope.rejected;
    const timings=scope.records.filter(r=>core.valid(r.elapsed_seconds));
    [[tr("Accepted","受入済み"),String(scope.accepted),tr("Merge + CI basis is identified per work","受入根拠は仕事ごとに確認")],
     [tr("Pending","保留"),String(scope.pending),rejected ? tr("Not accepted: ","受入に至らず: ")+rejected : tr("Awaiting acceptance evidence","受入の証拠を確認中")],
     [tr("Recorded work time","記録作業の経過時間"),workDuration(timings.length ? timings.reduce((s,r)=>s+r.elapsed_seconds,0) : null),timings.length+"/"+scope.records.length+tr(" attempts with time","試行に時間の記録")]
    ].forEach(([label,value,note])=>{const tile=el("div",undefined,"work-summary-tile"); tile.append(el("span",label),el("strong",value),el("small",note));tiles.append(tile);});
    summary.append(tiles,el("p",tr("Observed PRs with work evidence: ","作業記録のあるPR: ")+scope.recorded+" / "+scope.observed+tr(". Outcomes use each work's latest attempt. Unrecorded work is excluded.","。成果は各仕事の最新試行で集計。記録のない仕事は対象外です。"),"work-scope-note"));
    root.append(summary);
    const tableArea=el("section",undefined,"work-burden-section"); tableArea.append(el("h2",tr("Outcomes and effort by work","仕事ごとの成果と負担")));
    const filters=el("div",undefined,"work-filters");
    const filter=(label,values,current,change)=>{const wrap=el("label",label); const select=el("select"); select.setAttribute("aria-label",label); select.append(new Option(tr("All","すべて"),"all")); values.forEach(([key,text])=>select.append(new Option(text,key))); select.value=current; select.addEventListener("change",()=>{change(select.value);queueRender(true);});wrap.append(select);filters.append(wrap);};
    filter(tr("Work type","種類"),[...new Set(scope.records.map(r=>r.kind))].map(v=>[v,workKindName(v)]),workKind,v=>workKind=v);
    filter(tr("Difficulty","難易度"),[...new Set(scope.records.map(r=>r.difficulty))].map(v=>[v,workDifficultyName(v)]),workDifficulty,v=>workDifficulty=v);
    tableArea.append(filters);
    const rows=scope.records.filter(r=>(workKind==="all"||r.kind===workKind)&&(workDifficulty==="all"||r.difficulty===workDifficulty))
      .sort((a,b)=>Date.parse(b.started_at)-Date.parse(a.started_at));
    const table=el("table",undefined,"work-burden-table"); const head=el("thead"), hr=el("tr");
    const labels=[tr("Work / agent","仕事 / 担当"),tr("Outcome","成果"),tr("Tokens","トークン"),tr("Cost","費用"),tr("Elapsed","経過時間"),tr("Interventions","介入"),tr("Evidence","根拠")];
    labels.forEach(t=>{const h=el("th",t);h.scope="col";hr.append(h);});head.append(hr);table.append(head);const tbody=el("tbody");
    rows.forEach(record=>{
      const row=el("tr"), measured=allUsage.find(m=>m.record===record); const cells=labels.map(label=>{const td=el("td");td.dataset.label=label;row.append(td);return td;});
      cells[0].append(el("strong",workName(record)),el("small",record.agent_id),el("small",[workKindName(record.kind),workDifficultyName(record.difficulty)].join(" · ")));
      cells[1].append(el("span",workStatus(record.acceptance_result),"work-status work-status-"+record.acceptance_result));
      cells[2].append(compactValue(measured?.tokens));
      cells[3].append(compactValue(record.cost,record.currency));
      if (record.cost_basis==="api_estimate") cells[3].append(el("small",tr("API estimate","API換算推定")));
      cells[4].append(el("span",workDuration(record.elapsed_seconds)));
      cells[5].append(el("span",Array.isArray(record.interventions)?String(record.interventions.length):"—"));
      const a=el("a",tr("Details →","詳細 →")); a.href=workHref(record); a.setAttribute("aria-label",tr("Details: ","詳細: ")+workName(record)); cells[6].append(a); tbody.append(row);
    });table.append(tbody); tableArea.append(table);
    if(!rows.length) tableArea.append(el("p",tr("No work evidence in this selection.","選択した範囲に作業記録はありません。"),"work-empty"));
    tableArea.append(el("p",tr("One row per attempt. — = not measured. Details contain exact values, units and evidence. Elapsed time is not active execution time.","1行は1試行。— は未計測。詳細で正確な値・単位・根拠を確認できます。経過時間は実稼働時間とは異なります。"),"work-scope-note"));root.append(tableArea);
    const usageArea=el("section",undefined,"work-resource-section"); usageArea.append(el("h2",tr("Usage","使用量")),el("p",usageTab === "cost"
      ? tr("Local T3 usage across all projects. This scope differs from work-linked costs.","ローカルT3全体のAPI換算推定。仕事別費用とは対象が異なります。")
      : usageTab === "limits" ? tr("Provider capacity at each observation time, not a total over the selected period.","各提供元の観測時点の利用枠です。選択期間の合計ではありません。")
      : tr("Alopex organization usage, including work without outcome records. Providers are measurement sources.","Alopex組織の使用量。作業記録のない仕事も含む、提供元別の内訳です。"),"work-scope-note"));
    usageArea.append(tokenUsageSummary(data,false,true));
    const exactUsage=el("details",undefined,"work-usage-exact"); exactUsage.dataset.liveKey="work-usage-exact";
    exactUsage.append(el("summary",tr("Exact usage and daily values","使用量の正確な値・日別の詳細")));
    const tokenDays=core.usageCalendarDays(data?.daily,usageDays), costs=core.t3CostSummary(activeT3Usage(data),usageDays);
    const usageDefinition=el("dl",undefined,"work-exact-values");
    [[tr("Alopex organization work tokens","Alopex組織・作業トークン"),tokenDays.length?exactNumber(tokenDays.reduce((s,d)=>s+d.work,0)):"—"],
     [tr("Local T3 API cost estimate","ローカルT3・API換算推定"),costs?.pricedTurns?exactNumber(costs.usd,"USD"):"—"],
     [tr("Unpriced share (tokens)","単価不明割合（トークン）"),costs?exactNumber(costs.unpricedRatio*100,"%"):"—"]
    ].forEach(([label,value])=>usageDefinition.append(el("dt",label),el("dd",value)));
    exactUsage.append(usageDefinition);
    const dates=[...new Set([...tokenDays.map(d=>d.date),...(costs?.daily || []).map(d=>d.date)])].sort();
    exactUsage.append(tokenTable([tr("UTC day","UTC日"),tr("Alopex tokens","Alopexトークン"),tr("T3 API estimate (USD)","T3 API換算推定（USD）")],dates.map(date=>[
      date,exactNumber(tokenDays.find(d=>d.date===date)?.work),exactNumber(costs?.daily.find(d=>d.date===date)?.api_estimate_usd)
    ])));
    usageArea.append(exactUsage);root.insertBefore(usageArea,summary);
    const comparison=el("section",undefined,"work-comparison-section"); comparison.append(el("h2",tr("Can outcomes be compared?","改善を比較できるか")));
    comparison.append(el("p",tr("Compare like work by type, difficulty and risk, with measured cost and interventions. Commit counts alone do not establish quality or improvement.","種類・難易度・リスクが同じ仕事で、成果と費用・介入を比較します。コミット数だけでは品質や改善を判定しません。"),"work-scope-note"));
    const groups=new Map(); scope.records.forEach(r=>{const key=[r.agent_id,r.kind,r.difficulty,r.risk].join("|");if(!groups.has(key))groups.set(key,[]);groups.get(key).push(r);});
    const groupList=el("ul",undefined,"work-comparison-list");
    groups.forEach(rs=>{const r=rs[0];const final=rs.filter(x=>["accepted","rejected"].includes(x.acceptance_result));const complete=rs.every(x=>core.valid(x.cost)&&core.valid(x.elapsed_seconds)&&Array.isArray(x.interventions));
      groupList.append(el("li",r.agent_id+" · "+workKindName(r.kind)+" / "+workDifficultyName(r.difficulty)+" · "+final.length+tr(" resolved attempts · ","試行の受入確定 · ")+(final.length>=3&&complete?tr("Descriptive comparison possible; causality unproven","記述的な比較が可能・因果は未確定"):tr("Comparison pending: insufficient comparable evidence","比較保留：同条件の件数・負担記録が不足"))));});
    if(!groups.size)groupList.append(el("li",tr("No comparable work records","比較対象となる作業記録なし")));comparison.append(groupList); root.append(comparison);
    const diagnostics=el("details",undefined,"work-data-details");diagnostics.id="work-data-details";diagnostics.dataset.liveKey="work-data-details";
    diagnostics.append(el("summary",tr("Data scope, exact totals and updates","データの範囲・正確な合計・更新状況")));
    const linked=scope.records.filter(r=>allUsage.some(m=>m.record===r&&m.source!=="missing")).length;
    const table2=el("dl",undefined,"work-exact-values");
    [[tr("Recorded PRs / observed PRs","記録PR / 観測PR"),scope.recorded+" / "+scope.observed],
     [tr("Linked attempts / recorded attempts","結合した試行 / 記録試行"),linked+" / "+scope.records.length],
     [tr("Time records","時間の記録"),timings.length+" / "+scope.records.length],
     [tr("Exact elapsed time total","正確な経過時間の合計"),timings.length?exactNumber(timings.reduce((s,r)=>s+r.elapsed_seconds,0),tr("seconds","秒")):"—"],
     [tr("Cost records","費用の記録"),scope.records.filter(r=>core.valid(r.cost)).length+" / "+scope.records.length],
     [tr("Explicit intervention records","明示介入の記録"),scope.records.filter(r=>Array.isArray(r.interventions)).length+" / "+scope.records.length],
     [tr("Review status checked (including zero reviews)","レビュー状況の確認（0件の確認も含む）"),scope.records.filter(r=>Number.isInteger(r.human_review_submissions)).length+" / "+scope.records.length],
     [tr("Work evidence updated","作業記録の更新"),formatUtcMinute(streams.local?.data?.through)],
     [tr("Token source updated","トークンの更新"),formatUtcMinute(data?.generated_at)],
     [tr("T3 source updated","T3の最終観測"),formatUtcMinute(activeT3Usage(data)?.source_updated_at)],
     [tr("Price table updated","単価表の更新"),formatUtcMinute(activeT3Usage(data)?.pricing_updated_at)]
    ].forEach(([label,value])=>table2.append(el("dt",label),el("dd",value||"—")));diagnostics.append(table2);
    root.append(diagnostics);return root;
  }
  function tokenEvidenceSummary() {
    const section = el("section", undefined, "token-evidence-summary"); section.id = "token-evidence";
    section.append(el("h2", tr("Tracking work through issues", "Issue から作業を追跡")));
    const data = core.tokenData(streams.tokens), evidence = data && core.tokenEvidence(data);
    const comparisonDates = ({ before, after, count }) => {
      const range = period => period.from === period.to ? period.from : period.from + "–" + period.to;
      return tr(`First vs. latest · ${count} observed ${count === 1 ? "day" : "days"} each`, `初期と直近の各 ${count} 観測日`) +
        " (UTC) · " + range(before) + " → " + range(after) +
        (streams.tokens.status === "partial" ? tr(" · Partial snapshot", " · 一部取得") : "");
    };
    if (evidence) {
      const { before, after } = evidence;
      section.append(el("p", tr("Assignment rate", "割り付け率") + " " +
        fmt(before.rate * 100, "%") + " → " + fmt(after.rate * 100, "%") + " · " +
        tr("Average daily unattributed residual", "日平均の未帰属残差") + " " +
        fmt(before.residual) + " → " + fmt(after.residual) + " " + tokenUnits()),
        el("small", comparisonDates(evidence)));
    } else {
      section.append(el("p", tr("Daily assignment observations are unavailable for comparison.", "日別の割り付けを比較できる観測がありません。")));
    }
    const output = core.tokenOutputEvidence(data?.daily, data?.generated_at);
    if (output.issues || output.commits) {
      [[tr("Landed issues", "着地した Issue"), output.issues], [tr("Landed commits", "着地したコミット"), output.commits]]
        .forEach(([label, comparison]) => {
          if (!comparison) {
            section.append(el("p", label + " · " + tr("comparison unavailable", "比較データ未取得")));
            return;
          }
          section.append(el("p", label + " (" + tokenOutputUnit() + ") · " + tokenOutputNumber(comparison.before.rate) +
            " → " + tokenOutputNumber(comparison.after.rate)), el("small", comparisonDates(comparison)));
        });
    } else {
      section.append(el("p", tr("Work per token cannot be compared until daily landed counts are available.",
        "日別の着地件数が未取得のため、トークン当たりの仕事量の比較は保留です。")));
    }
    section.append(detail("tokens", {}, tr("Open token management →", "トークン管理を開く →")));
    return section;
  }

  function effectsPage() {
    const params = new URL(location.href).searchParams;
    const root = el("section", undefined, "flow-details-view effect-page");
    root.append(detail(null, {}, tr("← Dashboard", "← ダッシュボード")),
      el("h1", tr("Development interventions", "開発プロセスの改善")));
    const selected = params.get("issue");
    if (selected) root.append(detail("effects", {}, tr("All issues", "すべての Issue")));
    const groups = new Map();
    (issueHistory?.issues || []).forEach(issue => groups.set(issue.number, { issue, changes: [] }));
    (streams.interventions?.data?.tracked_issues || []).forEach(issue =>
      groups.set(issue.number, { issue, changes: [] }));
    const issueChanges = new Map((issueHistory?.changes || []).map(event => [event.number, event]));
    events().forEach(event => issueChanges.set(event.number, event));
    [...issueChanges.values()].forEach(event => (event.issues || []).forEach(issue => {
      if (Array.isArray(streams.interventions?.data?.tracked_issues) && !groups.has(issue.number)) return;
      if (!groups.has(issue.number)) groups.set(issue.number, { issue, changes: [] });
      groups.get(issue.number).issue = { ...groups.get(issue.number).issue, ...issue };
      groups.get(issue.number).changes.push(event);
    }));
    const entries = [...groups.values()].filter(g => !selected || String(g.issue.number) === selected)
      .sort((a, b) => (b.changes[0]?.merged || "").localeCompare(a.changes[0]?.merged || "") || a.issue.number - b.issue.number);
    if (!entries.length) root.append(el("p", tr("Issue evidence unavailable", "Issue の根拠は取得できません")));
    entries.forEach(({ issue, changes }) => {
      const card = el("article", undefined, "flow-outcome-card effect-card");
      const heading = el("h2");
      heading.append(detail("effects", { issue: issue.number }, "#" + issue.number), " · ", issue.title || "—");
      card.append(heading);
      const measures = el("section", undefined, "effect-panel");
      measures.append(el("h3", tr("Observed outcomes", "観測された変化")));
      const plan = issue.measurement_plan;
      if (plan) {
        const charts = el("div", undefined, "issue-charts");
        const dates = plan.charts.flatMap(spec => core.issueSeries(spec.kind, context, streams, issueHistory)
          .flatMap(s => s.points.map(p => Date.parse(p.date)))).filter(Number.isFinite);
        const times = dates.concat(changes.map(e => Date.parse(e.merged))).filter(Number.isFinite);
        if (!issueViews.has(issue.number)) issueViews.set(issue.number, { preset: "all", mode: "compressed", customOpen: false });
        const view = issueViews.get(issue.number);
        const range = core.issueRange(times, view);
        measures.append(issueViewControls(issue.number, times, view));
        plan.charts.forEach(spec => charts.append(issueChart(spec, changes, dates, range, view.mode === "compressed")));
        measures.append(charts);
        measures.append(el("small", plan.source, "issue-source"));
        if (Number(issue.number) === 76) measures.append(el("small",
          tr("Public records omit environment fingerprints. Cross-environment comparisons remain unverified.",
             "公開記録には環境指紋が含まれません。環境をまたぐ比較は未検証です。"), "issue-source"));
      } else {
        measures.append(el("div", tr("Measurement plan not yet defined", "測定計画が未定義"), "effect-missing"));
      }
      card.append(measures);
      if (selected) {
        const evidence = el("details", undefined, "effect-evidence");
        evidence.append(el("summary", tr("Sources and details", "根拠と詳細")));
        evidence.append(link("issues/" + Number(issue.number), tr("GitHub issue", "GitHub Issue")));
        reportedEvidence(evidence, issue.reported_tables, tr("Measurements reported in issue", "Issue 記載の測定値"));
        changes.forEach(e => {
          const section = el("section");
          section.append(link("pull/" + Number(e.number), "#" + e.number), " · " + e.title);
          reportedEvidence(section, e.reported_tables, tr("Measurements reported in PR", "PR 記載の測定値"));
          evidence.append(section);
        });
        card.append(evidence);
      }
      root.append(card);
    });
    root.append(tokenEvidenceSummary());
    return root;
  }
  function mergeReason(reason) {
    const labels = {
      inventory: tr("PR inventory unavailable", "PR 一覧を確認できません"),
      unfinished: tr("Window not yet complete", "対象期間が未完了"),
      source: tr("PR source unavailable or retained", "PR 取得に失敗し保持データを使用"),
      timestamps: tr("Missing PR timestamps", "PR の作成・マージ時刻が不足"),
      "no-prs": tr("No merged PRs in this window", "対象期間のマージ PR なし")
    };
    return labels[reason] || "";
  }
  function mergeSummary(result, today) {
    const end = core.day(today, -1), start = core.day(end, period === "daily" ? 0 : -6);
    const current = core.mergeObservation(context, start, end);
    const box = el("div", undefined, "flow-merge-summary");
    const value = el("div", undefined, "flow-merge-current");
    value.append(el("small", tr("Current P50", "現在 P50")),
      el("strong", fmt(current.value, "h")), el("span", "P90 " + fmt(current.upper, "h")),
      el("small", start + " – " + end + " UTC · n=" + (current.n ?? "—")));
    if (current.reason) value.append(el("small", (current.value === null ? "— · " : tr("Provisional · ", "暫定 · ")) + mergeReason(current.reason)));
    box.append(value);
    const group = core.interventionGroups(events().filter(e => e.target_basis === "declared" && e.targets?.includes("merge"))).at(-1);
    let before, after, label;
    if (group) {
      const first = dateLabel(group.first), last = dateLabel(group.last);
      before = core.mergeObservation(context, core.day(first, -14), core.day(first, -1));
      after = core.mergeObservation(context, core.day(last, 1), core.day(last, 14));
      label = tr("Before / after change", "施策前後") + " · " + group.events.map(e => "#" + e.number).join(", ");
    } else {
      before = core.mergeObservation(context, core.day(today, period === "daily" ? -2 : -14), core.day(today, period === "daily" ? -2 : -8));
      after = current;
      label = tr("No declared change · adjacent periods", "施策未指定 · 隣接期間の比較");
    }
    const reduction = core.mergeReduction(before, after);
    const rounded = reduction === null ? null : Number(reduction.toFixed(1));
    const direction = rounded === null ? tr("Pending", "判定保留") : rounded > 0 ? tr("↓ Shorter ", "↓ 短縮 ") + fmt(rounded, "%") :
      rounded < 0 ? tr("↑ Longer ", "↑ 悪化 ") + fmt(-rounded, "%") : tr("→ No change", "→ 変化なし");
    const compare = el("div", undefined, "flow-merge-comparison");
    compare.append(el("small", label), el("strong", direction),
      el("span", fmt(before.value, "h") + " (n=" + (before.n ?? "—") + ") → " + fmt(after.value, "h") + " (n=" + (after.n ?? "—") + ")"),
      el("small", before.start + " – " + before.end + " → " + after.start + " – " + after.end + " UTC"));
    if (reduction === null) {
      const reason = mergeReason(before.reason) || mergeReason(after.reason) ||
        (before.value === 0 ? tr("Zero baseline", "比較基準がゼロ") : tr("Comparison unavailable", "比較できません"));
      compare.append(el("small", reason));
    }
    box.append(compare);
    return box;
  }
  function mergeDetails(rows) {
    const details = el("details", undefined, "flow-merge-details");
    details.append(el("summary", tr("Supplementary daily changes · Δ / Δ²", "補助情報 · 日次変化 Δ / Δ²")));
    const table = el("table"), head = el("tr");
    [tr("Date", "日付"), "Δ (h/d)", "Δ² (h/d²)"].forEach(t => head.append(el("th", t)));
    const thead = el("thead"); thead.append(head); table.append(thead);
    const body = el("tbody");
    rows.forEach(r => { const row = el("tr"); [r.date, signed(r.delta, "h/d"), signed(r.accel, "h/d²")]
      .forEach(t => row.append(el("td", t))); body.append(row); });
    table.append(body);
    details.append(table); return details;
  }
  let overviewDays = 30;
  function overviewCard(kind, today) {
    const ctx = kind === "wait" ? { ...context, runner: waitOS } :
      kind === "effort" ? { ...context, effortScope } : context;
    const through = ctx.through?.[kind === "merge" ? "prs" : "runs"]?.slice(0, 10);
    const anchor = through && through < today ? through : today;
    const { rows, last, prior, improvement } = core.series(kind, ctx, anchor, overviewDays, "rolling");
    const card = el("article", undefined, "flow-overview-tile");
    card.append(el("h3", metrics[kind]() + " · " + units[kind] + " · " +
      tr("7-day rolling value", "7日移動集計")));
    card.append(el("strong", fmt(last.value, units[kind]), "flow-overview-value"));
    let state = tr("Pending", "判定保留"), tone = "neutral";
    if (improvement !== null) {
      state = improvement > 0 ? tr("Improved", "改善") : improvement < 0 ? tr("Worse", "悪化") : tr("Unchanged", "変化なし");
      tone = improvement > 0 ? "good" : improvement < 0 ? "bad" : "neutral";
    }
    const changeUnit = kind === "failure" ? "pp" : "%";
    const change = improvement === null ? "—" : (improvement > 0 ? "↓ " : improvement < 0 ? "↑ " : "→ ") + fmt(Math.abs(improvement), changeUnit);
    if (last.value === null) state = tr("No complete observations", "完了観測なし");
    if (improvement === null && last.value !== null) state = tr("Comparison pending", "前比判定保留");
    card.append(el("div", state + " · " + change, "flow-outcome-change flow-outcome-" + tone),
      el("small", tr("Previous", "前期間") + " " + fmt(prior.value, units[kind])));
    if (improvement === null) {
      const reason = !last.complete || !prior.complete ? tr("Incomplete window", "期間未完了・欠測") :
        last.value === null || prior.value === null ? tr("No samples", "標本なし") : tr("Zero baseline", "比較基準ゼロ");
      card.append(el("small", reason));
    }
    const adjusted = core.stratified(kind, ctx, anchor);
    const study = el("details", undefined, "flow-index-study");
    study.append(el("summary", tr("Composition-adjusted comparison", "構成調整済み比較")));
    if (adjusted.reason) {
      study.append(el("small", tr("Comparison pending: missing inventory or common strata",
        "比較保留・収集範囲または共通層の不足")));
    } else {
      const unit = units[kind];
      study.append(el("p", tr("Fixed previous mix", "前期間の構成に固定") + " · " +
        fmt(adjusted.before, unit) + " → " + fmt(adjusted.standardized, unit)),
        el("small", tr("Within / composition", "層内変化 / 構成変化") + " · " +
          signed(adjusted.within, unit) + " / " + signed(adjusted.composition, unit)));
      if (kind === "merge") {
        const layers = el("div", undefined, "flow-index-layers");
        adjusted.layers.forEach(l => {
          const row = el("p");
          row.append(el("strong", l.key + tr(" lines", " 行")),
            el("small", "n " + l.nBefore + " → " + l.nAfter + " · P50 " +
              fmt(l.p50Before,"h") + " → " + fmt(l.p50,"h") + " · P90 " +
              fmt(l.p90Before,"h") + " → " + fmt(l.p90,"h")));
          if (Math.min(l.nBefore, l.nAfter) < 5)
            row.append(el("small", tr("Small sample · uncertain", "少数標本・不確実")));
          layers.append(row);
        });
        study.append(layers);
      }
      study.append(el("small", "n=" + adjusted.n0 + " / " + adjusted.n1 +
        " · " + tr("Excluded", "共通層外") + " " + adjusted.excluded.join("/") +
        " · " + tr("Missing", "欠測") + " " + adjusted.missing));
    }
    if (anchor !== today) card.append(el("small", tr("Latest completed window ending", "直近完了窓の終了日") + " " + core.day(anchor, -1) + " UTC"));
    card.append(study);
    if (kind === "effort") {
      const counts = { product_jobs: 0, process_jobs: 0, unknown: 0 };
      Object.values(ctx.runs).forEach(r => {
        if (!r.created || r.created.slice(0, 10) < core.day(anchor, -7) ||
            r.created.slice(0, 10) >= anchor || r.status !== "completed") return;
        const k = r.facts?.execution_scope?.kind;
        counts[Object.hasOwn(counts, k) ? k : "unknown"]++;
      });
      const evidence = el("details", undefined, "flow-overview-evidence");
      evidence.append(el("summary", tr("Observed job scope", "実行ジョブの範囲")),
        el("p", tr("Previous 7 completed days", "直近完了7日間") + " · " +
          tr("Product jobs", "製品ジョブ") + " " + counts.product_jobs + " / " +
          tr("Process jobs", "工程ジョブ") + " " + counts.process_jobs + " / " +
          tr("Unknown", "不明") + " " + counts.unknown),
        el("small", tr("Based on started jobs; missing inventories remain unknown.",
          "開始したジョブに基づく分類。未収集・識別不能は不明。変更ファイルの範囲とは別の分類です。")));
      card.append(evidence);
    }
    const values = rows.map(r => r.value).filter(v => v !== null);
    if (values.length) {
      const high = Math.max(1, ...values), low = 0;
      const chart = svg("svg", { viewBox: "0 0 320 96", role: "img", "aria-label": tr("7-day rolling trend", "7日移動集計の推移") });
      const label = v => fmt(Number(v.toPrecision(3)), units[kind]);
      const plot = el("div", undefined, "flow-overview-plot");
      const scale = el("div", undefined, "flow-overview-scale");
      scale.append(el("span", label(high)), el("span", label(low)));
      const dates = el("div", undefined, "flow-overview-dates");
      dates.append(el("span", rows[0].date + " UTC"), el("span", rows.at(-1).date + " UTC"));
      chart.setAttribute("viewBox", "70 16 242 50");
      chart.append(svg("path", { d: "M70 16 V66 H312 M70 16 H312", class: "flow-grid-line" }));
      let points = [];
      const flush = () => { if (points.length > 1) chart.append(svg("polyline", { points: points.join(" "), class: "flow-outcome-line" })); points = []; };
      rows.forEach((r, i) => {
        if (r.value === null) { flush(); return; }
        const x = 70 + 242 * i / Math.max(1, rows.length - 1), y = 66 - 50 * r.value / high;
        points.push(x + "," + y);
        chart.append(svg("circle", { cx: x, cy: y, r: 1.8, class: "flow-outcome-point" }));
      }); flush();
      plot.append(scale, chart, dates); card.append(plot);
    }
    const detail = el("details", undefined, "flow-overview-evidence");
    detail.dataset.liveKey = "overview-" + kind;
    detail.append(el("summary", tr("Details", "詳細")), el("p", rows.at(-1).date + " · n=" + (last.n ?? "—") +
      " · " + tr("Previous n=", "前期間 n=") + (prior.n ?? "—")),
      el("p", tr("Rolling 7 days; adjacent completed windows. Missing or incomplete data defer judgment.", "7日移動集計・隣接期間比較。欠測・未完了は判定保留。")));
    if (improvement === null) detail.append(el("p", tr("Comparison unavailable: incomplete data, missing samples or zero baseline.", "比較不可 · 未完了・標本不足・比較基準ゼロを確認してください。")));
    card.append(detail); return card;
  }
  function drawMetric(kind, today) {
    const metricContext = kind === "wait" ? { ...context, runner: waitOS } :
      kind === "effort" ? { ...context, effortScope } : context;
    const result = core.series(kind, metricContext, today, overviewDays, period),
      rows = result.rows, last = result.last;
    const card = el("article", undefined, "flow-outcome-card flow-live-card");
    card.append(el("h3", metrics[kind]() + " · " + units[kind] + " / " +
      (period === "daily" ? tr("day", "日") : tr("7-day window", "7日窓"))));
    if (kind === "effort") {
      const select = el("select");
      select.setAttribute("aria-label", tr("CI execution scope", "CI 実行の対象"));
      select.dataset.liveFocus = "effort-scope";
      [["all", tr("All runs", "全実行")], ["product", tr("Product PR", "製品 PR")],
        ["process", tr("Process PR", "工程 PR")], ["push", "push"]].forEach(([value, label]) => {
        const option = el("option", label); option.value = value; select.append(option);
      });
      select.value = effortScope;
      select.addEventListener("change", () => { effortScope = select.value; queueRender(true); });
      card.append(select);
    }
    if (kind === "wait") {
      const select = el("select"); select.setAttribute("aria-label", tr("Runner OS", "ランナー OS"));
      ["all", "ubuntu", "macos", "windows"].forEach(k => { const o = el("option", k === "all" ? tr("All OS", "全 OS") : k); o.value = k; select.append(o); });
      select.value = waitOS; select.dataset.liveFocus = "runner";
      select.addEventListener("change", () => { waitOS = select.value; queueRender(true); }); card.append(select);
    }
    if (kind === "merge") {
      card.classList.add("flow-merge-card");
      note(card.firstElementChild, [result.prior, last].map(x => fmt(x.value, "h") + " · n=" + (x.n ?? "—")).join(" → "),
        tr("Values and sample sizes", "比較値と標本数"));
      card.append(mergeSummary(result, today));
    } else {
    const head = el("div", undefined, "flow-outcome-head");
    head.append(el("strong", fmt(last.value, units[kind])));
    const change = result.improvement;
    const changeUnit = kind === "failure" ? "pp" : "%";
    const direction = change == null || change === 0 ? "" : change > 0 ? "↓ " : "↑ ";
    const badge = el("span", direction + fmt(Math.abs(change ?? 0), changeUnit), "flow-outcome-change " +
      (kind === "effort" || change == null || change === 0 ? "flow-outcome-neutral" : change > 0 ? "flow-outcome-good" : "flow-outcome-bad"));
    badge.title = period === "daily" ? tr("Change from the previous day", "前日から当日への変化") :
      tr("Change from the previous 7 days", "前の7日間から直近7日間への変化");
    if (change !== null) head.append(badge);
    if (last.upper !== null) head.append(el("span", "P90 " + fmt(last.upper, units[kind]), "flow-outcome-p90"));
    const stats = [result.prior, last].map(x => fmt(x.value, units[kind]) + " · n=" + (x.n ?? "—"));
    note(card.firstElementChild, stats.join(" → "), tr("Values and sample sizes", "比較値と標本数"));
    card.append(head);
    }
    if (!rows.some(r => r.value !== null)) {
      if (kind === "merge" || (kind === "wait" && waitOS !== "all")) return card;
      return null;
    }
    const w = 440, l = 45, r = 397, top = 25, bottom = kind === "merge" ? 170 : 124;
    const hasDelta = kind !== "merge" && rows.some(r => r.delta !== null), hasAccel = kind !== "merge" && rows.some(r => r.accel !== null);
    const plotEnd = hasAccel ? 207 : hasDelta ? 166 : bottom;
    const s = svg("svg", { viewBox: "0 0 440 " + (plotEnd + 30), role: "group", tabindex: "0",
      "data-live-focus": "plot-" + kind,
      "aria-label": metrics[kind]() + " · " + tr("Trend and daily change", "推移と日次変化") });
    const x = i => l + (r - l) * i / (rows.length - 1);
    const vals = rows.flatMap(a => [a.value, a.upper]).filter(v => v !== null);
    const high = Math.max(1, ...vals);
    const log = (kind === "merge" || kind === "wait") && high > 8 * Math.max(1, core.median(vals) || 1);
    const transform = log ? Math.log1p : v => v;
    const y = v => bottom - (bottom - top) * transform(v) / transform(high);
    [0, log ? Math.expm1(transform(high) / 2) : high / 2, high].forEach(v => {
      s.append(svg("path", { d: "M" + l + " " + y(v) + " H" + r, class: "flow-grid-line" }));
      s.append(svg("text", { x: l - 4, y: y(v) + 3, "text-anchor": "end" }, fmt(v)));
    });
    if (log) s.append(svg("text", { x: l, y: 14 }, "log"));
    function segments(field, cls, dots) {
      [true, false].forEach(complete => {
        let part = [];
        const flush = () => {
          if (part.length > 1) s.append(svg("polyline", { points: part.join(" "),
            class: cls + (complete ? "" : " flow-live-partial-line") }));
          part = [];
        };
        rows.forEach((row, i) => {
          if (row[field] === null || row.complete !== complete) { flush(); return; }
          part.push(x(i) + "," + y(row[field]));
          if (dots) {
            const point = svg("circle", { cx: x(i), cy: y(row[field]), r: 2,
              class: complete ? "flow-outcome-point" : "flow-live-partial-point" });
            point.append(svg("title", {}, row.date + " · " + fmt(row[field], units[kind]) + " · n=" + row.n));
            s.append(point);
          }
        }); flush();
      });
    }
    segments("upper", "flow-outcome-upper", false); segments("value", "flow-outcome-line", true);
    if (kind === "merge" || kind === "wait") {
      const i = rows.findLastIndex(row => row.value !== null && row.upper !== null);
      if (i >= 0) {
        const upperY = Math.max(top + 3, Math.min(bottom - 12, y(rows[i].upper)));
        const lowerY = Math.min(bottom + 3, Math.max(upperY + 12, y(rows[i].value) + 3));
        s.append(svg("text", { x: x(i) + 4, y: upperY }, "P90"),
          svg("text", { x: x(i) + 4, y: lowerY }, "P50"));
      }
    }
    const deltaScale = Math.max(0, ...rows.map(r => Math.abs(r.delta || 0)));
    const accelScale = Math.max(0, ...rows.map(r => Math.abs(r.accel || 0)));
    const mid = 151, accelMid = 192;
    const cy = v => mid - 12 * v / (deltaScale || 1);
    const ay = v => accelMid - 12 * v / (accelScale || 1);
    function changeAxis(m, label, scale, suffix) {
      s.append(svg("path", { d: "M" + l + " " + m + " H" + r, class: "flow-grid-line" }),
        svg("text", { x: 2, y: m + 4 }, label),
        svg("text", { x: l - 3, y: m + 3, "text-anchor": "end" }, "0"));
      if (scale) s.append(svg("text", { x: r, y: m - 13, "text-anchor": "end" },
        "±" + (scale < .1 ? Number(scale.toPrecision(2)) + " " + changeUnits[kind] + suffix :
          fmt(scale, changeUnits[kind] + suffix))));
    }
    if (hasDelta) changeAxis(mid, "Δ", deltaScale, "/d");
    if (hasAccel) changeAxis(accelMid, "Δ²", accelScale, "/d²");
    let accel = [];
    function flushAccel() {
      if (accel.length > 1) s.append(svg("polyline", { points: accel.join(" "), class: "flow-live-accel" }));
      if (accel.length === 1) {
        const [cx, cy] = accel[0].split(",");
        s.append(svg("circle", { cx, cy, r: 1.5, class: "flow-live-accel" }));
      }
      accel = [];
    }
    rows.forEach((row, i) => {
      if (hasDelta && row.delta !== null) {
        const yy = cy(row.delta), rect = svg("rect", { x: x(i) - 3, y: Math.min(mid, yy), width: 6,
          height: Math.max(1, Math.abs(yy - mid)), class: row.delta >= 0 ? "flow-live-positive" : "flow-live-negative" });
        rect.append(svg("title", {}, row.date + " · Δ " + signed(row.delta, changeUnits[kind] + "/d"))); s.append(rect);
      }
      if (!hasAccel || row.accel === null) flushAccel(); else accel.push(x(i) + "," + ay(row.accel));
    }); flushAccel();
    [0, Math.floor((rows.length - 1) / 2), rows.length - 1].forEach(i => s.append(svg("text", { x: x(i), y: plotEnd + 25,
      "text-anchor": i === 0 ? "start" : i === rows.length - 1 ? "end" : "middle" }, rows[i].date.slice(5))));
    const markers = new Map();
    markerGroups(kind).forEach(g => {
      const i = rows.findIndex(row => row.date === dateLabel(g.last));
      if (i >= 0) { if (!markers.has(i)) markers.set(i, []); markers.get(i).push(g); }
    });
    markerClusters(markers, x).forEach(({ first: i, indices, groups }) => {
      const items = groups.flatMap(g => g.events);
      const g = svg("g", { role: "button", tabindex: "0", class: "flow-live-marker" +
        (items.every(e => e.target_basis === "candidate") ? " flow-live-candidate" : ""),
        "data-live-focus": "marker-" + kind + "-" + items.map(e => e.number).join("-"),
        "aria-label": items.map(e => "#" + e.number + " " + e.title).join(", ") });
      indices.forEach(j => g.append(svg("path", { d: "M" + x(j) + " 25 V" + bottom, class: "flow-event-line" })));
      g.append(svg("title", {}, tr("Related changes", "関連施策") + " " + items.length),
        svg("circle", { cx: x(i), cy: 15, r: 8 }),
        svg("text", { x: x(i), y: 18, "text-anchor": "middle" }, String(items.length)));
      const open = () => openGroups(groups, kind, rows[i].date +
        (indices.length > 1 ? " – " + rows[indices.at(-1)].date : ""));
      g.addEventListener("click", open);
      g.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
      s.append(g);
    });
    card.append(el("small", period === "daily" ? tr("Daily aggregation", "日次集計") :
      tr("Rolling 7-day aggregation", "7日移動集計")));
    card.append(s);
    if (kind === "merge") card.append(mergeDetails(rows));
    const inspect = el("output", undefined, "flow-live-inspect"); inspect.hidden = true;
    inspect.setAttribute("aria-live", "polite"); card.append(inspect);
    const crosshair = svg("path", { class: "flow-live-crosshair", d: "" }); s.append(crosshair);
    let selected = rows.length - 1;
    function inspectAt(i) {
      selected = Math.max(0, Math.min(rows.length - 1, i));
      const row = rows[selected];
      crosshair.setAttribute("d", "M" + x(selected) + " 25 V" + plotEnd);
      inspect.textContent = row.date + " · " + fmt(row.value, units[kind]) +
        (row.complete ? "" : " · " + tr("Partial", "一部観測")) +
        (row.upper === null ? "" : " · P90 " + fmt(row.upper, units[kind])) +
        " · Δ " + signed(row.delta, changeUnits[kind] + "/d") + " · Δ² " + signed(row.accel, changeUnits[kind] + "/d²") +
        " · n=" + (row.n ?? "—");
      inspect.hidden = false;
    }
    function readPoint(e) {
      if (e.target.closest(".flow-live-marker")) return;
      const bounds = s.getBoundingClientRect();
      inspectAt(Math.round(((e.clientX - bounds.left) * 440 / bounds.width - l) / (r - l) * (rows.length - 1)));
    }
    s.addEventListener("pointermove", e => { if (e.pointerType !== "touch") readPoint(e); });
    s.addEventListener("pointerup", e => { if (e.pointerType === "touch") readPoint(e); });
    s.addEventListener("pointerleave", e => { if (e.pointerType === "touch") return; crosshair.setAttribute("d", ""); inspect.hidden = true; });
    s.addEventListener("keydown", e => {
      if (e.target !== s || !["ArrowLeft", "ArrowRight", "Home", "End", "Escape"].includes(e.key)) return;
      e.preventDefault();
      if (e.key === "Escape") { crosshair.setAttribute("d", ""); inspect.hidden = true; return; }
      inspectAt(e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : selected + (e.key === "ArrowLeft" ? -1 : 1));
    });
    if (kind === "effort" && effortScope === "all") card.append(effortComposition(today));
    if (kind === "failure") {
      const counts = core.outcomeCounts(context.runs, core.day(today, period === "daily" ? -1 : -7), core.day(today, -1));
      const labels = { success: tr("Success", "成功"), failure: tr("Failure", "失敗"), cancelled: tr("Cancelled", "取消"),
        skipped: tr("Skipped", "スキップ"), in_progress: tr("Running", "実行中"), queued: tr("Queued", "待機中"),
        timed_out: tr("Timed out", "時間切れ"), startup_failure: tr("Startup failure", "起動失敗"),
        missingConclusion: tr("Missing result", "終了結果なし"), missingStatus: tr("Missing status", "状態未取得") };
      const colors = { success: "#309878", failure: "#d06b77", cancelled: "#c78135" };
      if (last.eligible) card.append(distribution(Object.entries(counts).map(([key, n], i) =>
        [labels[key] || key, n, colors[key] || "hsl(" + (210 + i * 47) + " 42% 51%)"]), last.eligible));
    }
    return card;
  }
  function effortComposition(today) {
    const defs = [
      ["product", tr("Product PR", "製品 PR"), "#2589bc"],
      ["process", tr("Process PR", "工程 PR"), "#659a75"],
      ["push", "push", "#c78135"],
      ["unknown", tr("PR scope unknown", "PR 範囲不明"), "#78929c"]
    ];
    const box = el("div", undefined, "flow-live-mix");
    const windows = period === "daily" ? [[-2, -2], [-1, -1]] : [[-14, -8], [-7, -1]];
    const mixes = windows.map(([a, b]) => core.effortMix(context.runs, core.day(today, a), core.day(today, b)));
    [...new Set(mixes.flatMap(m => Object.keys(m.events)))].forEach((event, i) => {
      const key = "event:" + event;
      defs.push([key, event === "missingEvent" ? tr("Event missing", "イベント未取得") : event, "hsl(" + (256 + i * 47) + " 45% 53%)"]);
      mixes.forEach(m => { m[key] = m.events[event] || 0; });
    });
    windows.forEach(([a, b], i) => {
      const start = core.day(today, a), end = core.day(today, b), m = mixes[i];
      if (!m.total || !context.complete.runs || !context.through.runs || end >= dateLabel(context.through.runs)) return;
      const row = el("div", undefined, "flow-live-mix-row");
      row.append(el("small", start.slice(5) + "–" + end.slice(5) + " · n=" + m.total));
      const bar = el("div", undefined, "flow-live-distribution");
      bar.setAttribute("role", "img");
      bar.setAttribute("aria-label", defs.map(([k, label]) => label + " " + m[k]).join(", "));
      defs.forEach(([k, label, color]) => {
        if (!m[k]) return;
        const part = el("span"); part.style.flexGrow = m[k]; part.style.background = color;
        part.title = label + " · " + m[k]; bar.append(part);
      });
      row.append(bar); box.append(row);
    });
    const legend = el("div", undefined, "flow-live-legend");
    defs.filter(([k]) => mixes.some(m => m[k] > 0))
      .forEach(([, label, color]) => {
      const item = el("span", label); item.style.setProperty("--mix-color", color); legend.append(item);
    });
    if (box.childElementCount) box.append(legend); return box;
  }
  function distribution(entries, total) {
    const bar = el("div", undefined, "flow-live-distribution");
    entries.forEach(([label, count, color]) => {
      if (!count) return;
      const part = el("span"); part.style.flexGrow = String(count); part.style.background = color;
      part.title = label + " · " + count; bar.append(part);
    });
    const legend = el("div", undefined, "flow-live-legend");
    entries.filter(([, count]) => count > 0).forEach(([label, count, color, href]) => {
      const item = el(href ? "a" : "span", label + " " + count);
      if (href) item.href = href;
      item.style.setProperty("--flow-key-color", color); legend.append(item);
    });
    const wrap = el("div"); if (total) wrap.append(bar); wrap.append(legend); return wrap;
  }
  function spark(history, field, unit, title) {
    const box = el("article", undefined, "flow-live-mini flow-live-spark"); box.append(el("h3", title));
    const timeline = history.filter(r => r.at).sort((a, b) => a.at.localeCompare(b.at)).slice(-90);
    const rows = timeline.filter(r => core.valid(r[field]));
    if (!rows.length) {
      box.append(el("span", "—", "flow-live-inline-stat")); return box;
    }
    box.append(el("strong", fmt(timeline.at(-1)[field], unit)),
      el("small", tr("Comparison unavailable · judgment pending", "比較根拠なし・判定保留")));
    if (timeline.length === 1) { box.append(el("small", " · " + dateLabel(rows[0].at))); return box; }
    const s = svg("svg", { viewBox: "0 0 340 94", role: "img", "aria-label": title });
    const rawMin = Math.min(...rows.map(r => r[field])), rawMax = Math.max(...rows.map(r => r[field]));
    const countUnit = ["件", "PR", "runs", "count"].includes(unit);
    const magnitude = 10 ** Math.floor(Math.log10(Math.max(rawMax, 1) / 4));
    const step = Math.max(countUnit ? 1 : 0.000001, [1, 2, 5, 10].map(n => n * magnitude).find(n => n >= Math.max(rawMax, 1) / 4));
    const min = 0, max = Math.max(step, Math.ceil(rawMax / step) * step);
    const first = Date.parse(timeline[0].at), last = Date.parse(timeline.at(-1).at);
    const y = v => 65 - 55 * (v - min) / Math.max(1e-9, max - min);
    const points = rows.map(r => (69 + 260 * (Date.parse(r.at) - first) / Math.max(1, last - first)) +
      "," + y(r[field]));
    [min, max].forEach(v => s.append(svg("path", { d: "M69 " + y(v) + " H329", class: "flow-grid-line" }),
      svg("text", { x: 65, y: y(v) + 3, "text-anchor": "end" }, fmt(countUnit ? Math.round(v) : Number(v.toPrecision(3)), unit))));
    points.forEach((p, i) => {
      const [x, y] = p.split(","); const dot = svg("circle", { cx: x, cy: y, r: 2, class: "flow-outcome-point" });
      dot.append(svg("title", {}, dateLabel(rows[i].at) + " · " + fmt(rows[i][field], unit))); s.append(dot);
    });
    s.append(svg("text", { x: 69, y: 89 }, dateLabel(timeline[0].at).slice(5)),
      svg("text", { x: 329, y: 89, "text-anchor": "end" }, dateLabel(timeline.at(-1).at).slice(5)));
    // SVG text scales with its viewBox. Keep labels near 11 CSS pixels at any card width.
    const resizeLabels = new ResizeObserver(() => {
      if (!s.isConnected) { resizeLabels.disconnect(); return; }
      const width = s.getBoundingClientRect().width;
      if (width > 0) s.querySelectorAll("text").forEach(text => {
        text.style.fontSize = (11 * 340 / width) + "px";
      });
    });
    resizeLabels.observe(s);
    box.append(s); return box;
  }
  function workQueue() {
    const sec = section("next-release-work", tr("Review queue and release gates", "レビュー待ちと公開条件"));
    sec.append(reviewToolbar(tr("Review queue", "レビュー待ち・操作"), ["prs", "issues"]));
    const prs = Object.values(context.prs).filter(p => p.state === "open");
    sec.append(reviewMetric(tr("Open PRs", "未完了 PR 合計"), prs.length, null, null, tr("PRs", "件")));
    const states = { requested_first: tr("First review", "初回依頼"), requested_again: tr("Re-review", "再依頼"),
      changes_requested: tr("Changes requested", "変更要求"), unrequested: tr("No request", "依頼なし"),
      draft: tr("Draft", "下書き"), unknown: tr("Unknown", "不明") };
    const groups = {};
    prs.forEach(p => {
      const review = p.review;
      const state = p.draft ? "draft" : review && review.updated === p.updated ? review.state : "unknown";
      (groups[state] ||= []).push(p);
    });
    // Active states each have a hue. Draft and unknown keep a colored pattern.
    // A gray stripe beside a gray "no request" segment is still two grays.
    const stripes = "repeating-linear-gradient(135deg, #d06b77 0 2px, transparent 2px 5px) color-mix(in srgb, #d06b77 35%, var(--flow-bg))";
    const dots = "radial-gradient(circle, #4d7c0f 1.6px, transparent 1.9px) 0 0 / 4px 4px color-mix(in srgb, #4d7c0f 38%, var(--flow-bg))";
    const colors = ["#2589bc", "#755fba", "#c78135", "#0f9d58", stripes, dots];
    sec.append(distribution(Object.keys(states).map((k, i) => [states[k], (groups[k] || []).length, colors[i],
      window.FlowDetails.url("reviews", { state: k })]), prs.length));
    const requested = [...(groups.requested_first || []), ...(groups.requested_again || [])];
    if (requested.length) {
      const ages = requested.map(p => ({ pr: p, hours: p.review?.requested_at ?
        (Date.now() - Date.parse(p.review.requested_at)) / 3600000 : null }));
      const box = el("div", undefined, "flow-live-request-ages");
      box.append(el("h3", tr("Active review requests · age", "有効なレビュー依頼 · 経過時間")));
      const bins = [["lt24", "<24 h"], ["d1_3", "1–3 d"], ["d3_7", "3–7 d"], ["ge7", "≥7 d"], ["unknown", tr("Unknown", "不明")]];
      const bucket = h => !core.valid(h) ? "unknown" : h < 24 ? "lt24" : h < 72 ? "d1_3" : h < 168 ? "d3_7" : "ge7";
      box.append(distribution(bins.map(([k, label], i) => [label, ages.filter(r => bucket(r.hours) === k).length,
        ["#2589bc", "#4d9eaa", "#c78135", "#d06b77", "#78929c"][i],
        window.FlowDetails.url("reviews", { age: k })]), ages.length));
      sec.append(box);
    }
    (context.gates || []).forEach(g => {
      const b = el("article", undefined, "flow-live-mini"), h = el("h3", "v" + g.version + " · ");
      h.append(link("issues/" + Number(g.tracker), "#" + g.tracker)); b.append(h);
      if (!g.verified) {
        b.append(el("span", tr("Comparison unavailable · judgment pending", "比較根拠なし・判定保留"), "flow-live-inline-stat"));
      }
      else {
        const groups = { open: [], closed: [], unknown: [] };
        (g.required || []).forEach(n => (groups[context.issues[n]?.state] || groups.unknown).push(n));
        b.append(distribution([[tr("Open", "未完了"), groups.open.length, "#c78135"],
          [tr("Closed", "終了"), groups.closed.length, "#2589bc"], [tr("Unknown", "不明"), groups.unknown.length, "#78929c"]],
          (g.required || []).length));
        b.append(detail("issues", { gate: g.tracker }, tr("Required issues", "必須 Issue")));
      }
      sec.append(b);
    });
    return sec;
  }
  function ciFailures(today) {
    const sec = section("recent-ci-failures", tr("CI failure breakdown", "CI 失敗率の内訳"));
    sec.append(reviewToolbar(tr("CI failures · fixed weekly comparison", "CI 失敗・固定週比較"), ["runs"]));
    const weeks = [-14, -7].map(offset => core.failureBreakdown(context, core.day(today, offset), core.day(today, offset + 6)));
    const [prior, current] = weeks;
    const named = key => !["unidentified", "legacyGroup", "missingName", "unmappedJob", "Other"].includes(key);
    const keys = [...new Set(weeks.flatMap(w => [...w.counts.keys()]))].filter(named);
    const count = (w, key) => key === "total" ? w.failed : w.counts.get(key) || 0;
    const rate = (w, key) => w.n ? 100 * count(w, key) / w.n : null;
    const comparable = weeks.every(w => w.complete && w.n);
    const delta = key => rate(current, key) - rate(prior, key);
    keys.sort((a, b) => (comparable ? delta(b) - delta(a) : 0) ||
      count(current, b) - count(current, a) || count(prior, b) - count(prior, a));
    const spread = Math.max(1, ...["total", ...keys].map(k => Math.abs(delta(k))));
    const grid = el("div", undefined, "flow-failure-grid");
    const dates = w => w.start.slice(5).replace("-", "/") + "–" + w.end.slice(5).replace("-", "/");
    const toggle = button(tr("Counts", "件数"), () => {
      const showing = grid.classList.toggle("show-counts");
      toggle.textContent = showing ? tr("Counts shown", "件数表示中") : tr("Rates shown", "割合表示中");
      toggle.setAttribute("aria-pressed", String(showing));
    });
    toggle.textContent = tr("Rates shown", "割合表示中");
    toggle.dataset.liveFocus = "failure-unit";
    toggle.setAttribute("aria-label", tr("Display unit: counts or rates", "表示単位：件数・割合"));
    toggle.setAttribute("aria-pressed", "false");
    const unitControl = el("label", tr("CI failure table · display unit", "CI 失敗表の表示単位"), "flow-failure-unit");
    unitControl.append(toggle);
    sec.querySelector(".flow-review-toolbar").append(unitControl);
    grid.append(el("span", tr("Failure rate", "失敗率")), ...weeks.map(w => el("span", dates(w))));
    if (comparable) {
      grid.classList.add("with-change"); grid.append(el("span", tr("Δ pp", "差 pt")));
    }
    const jobMax = Math.max(1, ...keys.flatMap(key => weeks.map(w => rate(w, key) || 0)));
    for (const key of ["total", ...keys]) {
      const name = key === "total" ? tr("All failures", "全体") : window.FlowDetails.failureLabel(key);
      grid.append(el("strong", name));
      for (const w of weeks) {
        const n = count(w, key), pct = rate(w, key);
        const label = pct == null ? "—" : fmt(pct, "%");
        const cell = n ? detail("failures", { bucket: key, from: w.start, to: w.end }, label) : el("span", label);
        cell.className = "flow-failure-cell";
        const fraction = w.n == null ? "" : n + "/" + w.n;
        cell.replaceChildren(el("span", label));
        if (fraction) cell.append(el("small", fraction));
        cell.setAttribute("aria-label", [name, dates(w), label, fraction].join(" · "));
        const scale = 100;
        const bar = el("i"); bar.style.width = (pct == null ? 0 : 100 * pct / scale) + "%";
        cell.append(bar); grid.append(cell);
      }
      if (comparable) {
        const change = delta(key);
        const mark = el("span", signed(change, "") + " · " + (change > 0 ? tr("Worse", "悪化") : change < 0 ? tr("Better", "改善") : tr("Unchanged", "変化なし")), "flow-failure-delta");
        mark.classList.add(change > 0 ? "up" : "down");
        mark.style.setProperty("--size", (50 * Math.abs(change) / spread) + "%");
        grid.append(mark);
      }
    }
    const outcomeOrder = ["success", "failure", "timed_out", "startup_failure", "cancelled", "skipped",
      "neutral", "action_required", "stale", "in_progress", "queued", "missingConclusion", "missingStatus"];
    const outcomeNames = { success: tr("Success", "成功"), failure: tr("Failure", "失敗"),
      cancelled: tr("Cancelled", "取消"), skipped: tr("Skipped", "スキップ"),
      timed_out: tr("Timed out", "時間切れ"), startup_failure: tr("Startup failure", "起動失敗"),
      neutral: tr("Neutral", "中立"), action_required: tr("Action required", "対応待ち"),
      stale: tr("Stale", "期限切れ"), in_progress: tr("Running", "実行中"), queued: tr("Queued", "待機中"),
      missingConclusion: tr("Missing result", "終了結果なし"), missingStatus: tr("Missing status", "状態未取得") };
    const outcomeColors = { success: "#309878", failure: "#d06b77", cancelled: "#c78135",
      timed_out: "#398ae2", startup_failure: "#755fba", skipped: "#4d9eaa",
      neutral: "#778899", action_required: "#2589bc", stale: "#a381d8",
      in_progress: "#659a75", queued: "#8a6a3b", missingConclusion: "#778899", missingStatus: "#778899" };
    const outcomeRows = weeks.map(w => ({ w, counts: core.outcomeCounts(context.runs, w.start, w.end) }));
    const outcomeMax = Math.max(1, ...outcomeRows.map(row => Object.values(row.counts).reduce((a, b) => a + b, 0)));
    const mix = el("div", undefined, "flow-failure-mix");
    const sharedKey = el("div", undefined, "flow-failure-mix-key");
    const presentKeys = new Set();
    outcomeRows.forEach(({ w, counts }) => {
      const present = outcomeOrder.filter(key => counts[key]);
      Object.keys(counts).forEach(key => { if (!outcomeOrder.includes(key) && counts[key]) present.push(key); });
      if (!present.length) return;
      const total = present.reduce((sum, key) => sum + counts[key], 0);
      const row = el("div", undefined, "flow-failure-mix-row");
      row.append(el("span", dates(w) + " · " + total + tr(" runs", "件")));
      row.title = tr("Bar length shows run count", "棒の長さは実行件数");
      const scale = el("div", undefined, "flow-failure-mix-scale");
      const bar = el("div", undefined, "flow-failure-mix-bar");
      bar.style.width = (100 * total / outcomeMax) + "%";
      bar.setAttribute("role", "img");
      const keyEl = el("div", undefined, "flow-failure-mix-key");
      const parts = [];
      present.forEach(key => {
        const name = outcomeNames[key] || key;
        const seg = el("span");
        seg.style.flexGrow = String(counts[key]);
        seg.style.background = outcomeColors[key] || "#6b8f71";
        seg.title = name + " · " + counts[key];
        bar.append(seg);
        const item = el("span", name + " " + counts[key]);
        item.style.setProperty("--flow-key-color", outcomeColors[key] || "#6b8f71");
        keyEl.append(item);
        parts.push(name + " " + counts[key]);
        keyEl.append(item);
      });
      bar.setAttribute("aria-label", parts.join(", "));
      scale.append(bar);
      row.append(scale, keyEl);
      present.forEach(key => {
        if (presentKeys.has(key)) return;
        presentKeys.add(key);
        const item = el("span", outcomeNames[key] || key);
        item.style.setProperty("--flow-key-color", outcomeColors[key] || "#6b8f71");
        sharedKey.append(item);
      });
      mix.append(row);
    });
    if (mix.childElementCount) sec.append(mix);
    sec.append(grid);
    drill(sec.firstElementChild, "failures", { from: current.start, to: current.end },
      tr("Job failures including retries", "再試行を含む失敗記録"));
    return sec;
  }
  function quality(today) {
    const sec = section("ci-quality", tr("CI verification and resources", "CI 検証と資源"));
    sec.append(reviewToolbar(tr("CI verification", "CI 検証・操作"), ["runs", "local"]));
    const target = core.ciTarget(context.runs, core.day(today, -1), !context.sourceFailed.runs && context.complete.runs &&
      !!context.through.runs && dateLabel(context.through.runs) >= today);
    const card = el("article", undefined, "flow-live-mini");
    card.append(el("h3", tr("Latest 20 product PR runs · first-attempt success time", "製品 PR 直近20実行・初回成功までの時間")));
    const scale = Math.max(35, target.median || 0, target.p90 || 0) * 1.08;
    function bullet(value, caption, mark) {
      const track = el("div", undefined, "flow-quality-bullet");
      track.setAttribute("role", "img");
      track.setAttribute("aria-label", caption + " " + fmt(value, "min") + " · " + mark + " min");
      if (Number.isFinite(value) && scale > 0) {
        const fill = el("span");
        fill.style.width = Math.min(100, 100 * value / scale) + "%";
        track.append(fill);
      }
      const tick = el("i");
      tick.style.left = (100 * mark / scale) + "%";
      tick.append(el("b", String(mark)));
      track.append(tick);
      const row = el("div", undefined, "flow-quality-bullet-row");
      const label = el("div");
      label.append(el("strong", fmt(value, "min"), "flow-quality-figure"), el("small", caption));
      row.append(label, track);
      return row;
    }
    const shareText = target.n ? target.success + "/" + target.n : "—";
    const shareTrack = el("div", undefined, "flow-quality-share");
    shareTrack.setAttribute("role", "img");
    shareTrack.setAttribute("aria-label", tr("First-attempt successes", "初回成功") + " " + shareText);
    if (target.n) {
      const fill = el("span");
      fill.style.width = (100 * target.success / target.n) + "%";
      shareTrack.append(fill);
    }
    const share = el("div", undefined, "flow-quality-bullet-row");
    const shareLabel = el("div");
    shareLabel.append(el("strong", shareText, "flow-quality-figure"), el("small", tr("First-attempt successes", "初回成功")));
    share.append(shareLabel, shareTrack);
    card.append(el("small", tr("Comparison unavailable · judgment pending", "比較根拠なし・判定保留")));
    card.append(bullet(target.median, tr("Median", "中央値"), 25), bullet(target.p90, "P90", 35), share);
    const days = Array.from({ length: 30 }, (_, i) => core.day(today, i - 30));
    const values = days.map(d => core.ciTarget(context.runs, d, !context.sourceFailed.runs && context.complete.runs &&
      !!context.through.runs && dateLabel(context.through.runs) > d));
    const chart = svg("svg", { viewBox: "0 0 480 150", role: "img",
      "aria-label": tr("Latest 20 product PR CI runs", "製品 PR の直近20 CI 実行") });
    const high = Math.max(35, ...values.flatMap(v => [v.median, v.p90]).filter(Number.isFinite));
    const log = high > 140, transform = log ? Math.log1p : v => v;
    const x = i => 45 + 426 * i / 29, y = v => 120 - 108 * transform(v) / transform(high);
    const ticks = log ? [0, 10, 100, 1000].filter(v => v <= high) : [0, high / 2, high];
    ticks.forEach(v => chart.append(
      svg("path", { d: "M45 " + y(v) + " H471", class: "flow-grid-line" }),
      svg("text", { x: 41, y: y(v) + 3, "text-anchor": "end" }, fmt(v))));
    if (log) chart.append(svg("text", { x: 45, y: 10 }, "log"));
    [25, 35].forEach(v => {
      chart.append(svg("path", { d: "M45 " + y(v) + " H471", class: "flow-live-target" }));
    });
    ["median", "p90"].forEach((key, j) => {
      [true, false].forEach(verified => {
        let points = [];
        const cls = (j ? "flow-outcome-upper" : "flow-outcome-line") + (verified ? "" : " flow-live-partial-line");
        const flush = () => {
          if (points.length > 1) chart.append(svg("polyline", { points: points.join(" "), class: cls }));
          points = [];
        };
        values.forEach((v, i) => {
          if (v[key] === null || v.verified !== verified) { flush(); return; }
          points.push(x(i) + "," + y(v[key]));
          const dot = svg("circle", { cx: x(i), cy: y(v[key]), r: 2,
            class: (verified ? "flow-outcome-point" : "flow-live-partial-point") +
              (j ? " flow-live-upper-point" : "") });
          dot.append(svg("title", {}, days[i] + " · " + key + " " + fmt(v[key], "min") +
            " · " + v.success + "/" + v.n)); chart.append(dot);
        }); flush();
      });
    });
    [0, 14, 29].forEach(i => chart.append(svg("text", { x: x(i), y: 145,
      "text-anchor": i === 29 ? "end" : "start" }, days[i].slice(5))));
    card.append(chart);
    const key = el("div", undefined, "flow-live-legend");
    key.append(el("span", tr("Median · 25 min target", "中央値 · 目標 25 分"), "flow-live-key-main"),
      el("span", tr("P90 · 35 min target", "P90 · 目標 35 分"), "flow-live-key-upper"));
    card.append(key);
    const local = streams.local?.data?.records || [];
    const pairs = local.filter(r => r.kind === "ci-pair").sort((a, b) => b.recorded_at.localeCompare(a.recorded_at));
    const pair = pairs.find(p => {
      const a = p.baseline || {}, b = p.candidate || {}, paths = Object.keys(a);
      return paths.length && paths.length === Object.keys(b).length && paths.every(path =>
        b[path] && a[path].validation_scope && a[path].validation_scope === b[path].validation_scope &&
        core.valid(a[path].job_minutes) && core.valid(b[path].job_minutes));
    });
    if (pair) {
      const sum = side => Object.values(pair[side]).reduce((a, v) => a + v.job_minutes, 0);
      const a = sum("baseline"), b = sum("candidate"), max = Math.max(a, b, 1);
      const plot = svg("svg", { viewBox: "0 0 340 78", role: "img",
        "aria-label": tr("Matched CI job time", "対応する CI ジョブ時間") });
      const x = v => 86 + 243 * v / max;
      [[a, tr("Baseline", "変更前")], [b, tr("Candidate", "変更後")]].forEach(([v, label], i) => {
        const y = 19 + i * 28;
        plot.append(svg("text", { x: 81, y: y + 4, "text-anchor": "end" }, label),
          svg("path", { d: "M86 " + y + " H" + x(v), class: "flow-grid-line" }),
          svg("circle", { cx: x(v), cy: y, r: 4, class: "flow-outcome-point" }),
          svg("text", { x: 329, y: y + 15, "text-anchor": "end" }, fmt(v, "min")));
      });
      if (a > 0) plot.append(svg("path", { d: "M" + x(a * .7) + " 8 V60", class: "flow-live-target" }));
      const pairHeading = el("h3", tr("Matched CI runs", "対応する CI 実行") + " · ");
      pairHeading.append(link("issues/232", "#232"));
      card.append(pairHeading, plot, el("strong", signed(a > 0 ? 100 * (a - b) / a : null, "%")));
      card.append(detail("pair", {}, tr("Run details", "実行の詳細")));
    }
    if (target.median !== null || pair || values.some(v => v.median !== null)) sec.append(card);
    function jobLine() {
      if (values.filter(v => Number.isFinite(v.cost)).length < 2) return null;
      const chart = svg("svg", { viewBox: "0 0 480 120", role: "img",
        "aria-label": tr("Median job time / run", "実行あたりのジョブ時間の中央値") });
      const nums = values.map(v => v.cost).filter(Number.isFinite);
      const high = Math.max(...nums), low = Math.min(...nums);
      const pad = high === low ? Math.max(1, high * .05) : (high - low) * .08;
      const min = 0, max = Math.max(1, high + pad);
      const x = i => 45 + 426 * i / 29;
      const y = v => 96 - 80 * (v - min) / Math.max(1e-9, max - min);
      [min, max].forEach(v => chart.append(
        svg("path", { d: "M45 " + y(v) + " H471", class: "flow-grid-line" }),
        svg("text", { x: 41, y: y(v) + 3, "text-anchor": "end" }, fmt(Number(v.toPrecision(3)), "min"))));
      [true, false].forEach(ready => {
        let points = [];
        const flush = () => {
          if (points.length > 1) chart.append(svg("polyline", { points: points.join(" "), class: "flow-outcome-line" + (ready ? "" : " flow-live-partial-line") }));
          points = [];
        };
        values.forEach((v, i) => {
          const solid = Number.isFinite(v.cost) && !v.unknown && v.cost_n === 20;
          if (!Number.isFinite(v.cost) || solid !== ready) { flush(); return; }
          points.push(x(i) + "," + y(v.cost));
          const dot = svg("circle", { cx: x(i), cy: y(v.cost), r: 2, class: solid ? "flow-outcome-point" : "flow-live-partial-point" });
          dot.append(svg("title", {}, days[i] + " · " + fmt(v.cost, "min") + " · n=" + v.cost_n));
          chart.append(dot);
        });
        flush();
      });
      [0, 14, 29].forEach(i => chart.append(svg("text", { x: x(i), y: 114, "text-anchor": i === 29 ? "end" : "start" }, days[i].slice(5))));
      return chart;
    }
    if (target.cost_n || values.some(v => Number.isFinite(v.cost))) {
      const costCard = el("article", undefined, "flow-live-mini");
      const caption = el("small", "n=" + target.cost_n, "flow-quality-caption");
      costCard.append(el("small", tr("Comparison unavailable · judgment pending", "比較根拠なし・判定保留")));
      costCard.append(el("h3", tr("Median job time / run", "実行あたりのジョブ時間の中央値")),
        el("strong", fmt(target.cost, "min"), "flow-quality-figure"), caption);
      const line = jobLine();
      if (line) costCard.append(line);
      sec.append(costCard);
    }
    const resource = streams.resources?.data || {};
    const artifact = target.chosen.map(r => core.artifactBytes(resource, r));
    const measured = artifact.filter(core.valid);
    const history = resource.history || [];
    const grid = el("div", undefined, "flow-live-mini-grid");
    if (target.n || target.unknown) {
      const perRun = el("article", undefined, "flow-live-mini");
      const sample = "n=" + measured.length + "/" + artifact.length + (target.unknown || !resource.artifact_complete ? tr(" · provisional, classified runs only", " · 暫定・分類確認済みの実行のみ") : "");
      perRun.append(el("h3", tr("Median retained artifacts / product PR run", "製品 PR の CI 実行ごとの保持容量・中央値")),
        el("strong", fmt(core.median(measured), "B"), "flow-quality-figure"),
        el("small", sample, "flow-quality-caption"));
      grid.append(perRun);
    }
    [["cache_bytes", tr("Repository Actions cache", "リポジトリ Actions キャッシュ")],
      ["artifact_bytes", tr("Retained artifacts · latest 20 runs", "保持中の成果物・直近20実行")]]
      .filter(([key]) => history.some(r => core.valid(r[key])))
      .forEach(([key, label]) => grid.append(spark(history, key, "B", label)));
    if (grid.childElementCount) sec.append(grid);
    return sec;
  }
  function routeWindow(start, end) {
    const data = streams.routing?.data;
    if (!data?.complete || !data.through || end >= dateLabel(data.through)) return null;
    const rows = Object.values(data.runs || {}).filter(r => r.created && dateLabel(r.created) >= start &&
      dateLabel(r.created) <= end);
    if (start < core.day(dateLabel(data.through), -40)) return null;
    const process = rows.filter(r => ["process", "heavy"].includes(core.routeCategory(r)));
    return { n: process.length, heavy: process.filter(r => r.heavy_started > 0).length,
      missing: process.filter(r => (r.missing_required || []).length > 0).length,
      unknown: rows.filter(r => core.routeCategory(r) === "unknown").length };
  }
  function routingChart(days, inventoryComplete, range, missingNames = []) {
    const chart = el("div", undefined, "flow-route-days");
    const markers = new Map();
    markerGroups("routing").forEach(group => {
      const date = dateLabel(group.last);
      if (!markers.has(date)) markers.set(date, []);
      markers.get(date).push(group);
    });
    const summary = el("div", undefined, "flow-route-day-summary");
    const markerAction = el("div", undefined, "flow-route-day-action");
    markerAction.hidden = true;
    const readout = el("div");
    readout.id = "flow-route-readout";
    readout.setAttribute("role", "status");
    readout.setAttribute("aria-live", "polite");
    readout.setAttribute("aria-atomic", "true");
    const labels = {
      heavy: tr("Process · product jobs started", "工程・製品向けジョブ起動あり"),
      process: tr("Process · no product jobs started", "工程・製品向けジョブ起動なし"),
      product: tr("Product changes", "製品変更"),
      historical: tr("Legacy production route", "旧版の製品向け検証経路"),
      unknown: tr("Unverified", "未検証")
    };
    const missing = tr("Process · required success unconfirmed", "工程・必須検証の成功未確認");
    const keys = Object.keys(labels);
    const active = keys.filter(key => days.some(d => d[key] > 0));
    const total = d => d.n + d.product + d.historical + d.unknown;
    const count = n => n || (inventoryComplete ? "0" : "—");
    const fraction = (n, d, rate) => n + "/" + d + " (" + fmt(rate * 100, "%") + ")";
    function dayCount(n, compact = false) {
      if (!inventoryComplete) return n ?
        tr(n + (n === 1 ? " run retrieved" : " runs retrieved") + " (total unknown)", "取得済み" + n + "件（全数未確認）") :
        tr("Run count unavailable", "実行数未確認");
      if (compact && !n) return tr("0 runs", "実行0件");
      return tr("Total " + n, compact ? "計" + n + "件" : "合計 " + n);
    }
    function describe(d) {
      const parts = [d.date + " UTC", dayCount(total(d))];
      for (const key of keys) {
        const value = key === "heavy" && d.n ? fraction(d.heavy, d.n, d.startedRate) : count(d[key]);
        parts.push(labels[key] + " " + value);
      }
      parts.push(d.n ? missing + " " + fraction(d.missing, d.n, d.missingRate) :
        tr("No verified process runs", "検証済みの工程実行なし"));
      return parts.join(" · ");
    }
    const controls = el("div", undefined, "flow-route-controls");
    const slider = el("input");
    slider.type = "range";
    slider.setAttribute("aria-describedby", readout.id);
    slider.min = 0;
    slider.max = days.length - 1;
    slider.setAttribute("aria-label", tr("CI date (UTC)", "CI 実行日（UTC）"));
    const prev = button("‹", () => select(slider.valueAsNumber - 1));
    const next = button("›", () => select(slider.valueAsNumber + 1));
    prev.setAttribute("aria-label", tr("Previous day", "前日"));
    next.setAttribute("aria-label", tr("Next day", "翌日"));
    prev.dataset.liveFocus = "route-prev";
    slider.dataset.liveFocus = "route-date";
    next.dataset.liveFocus = "route-next";
    controls.append(prev, slider, next);
    slider.addEventListener("input", () => select(slider.valueAsNumber));
    function select(i) {
      const d = days[i];
      if (!d) return;
      routeSelectedDate = d.date;
      slider.value = i;
      const description = describe(d);
      slider.setAttribute("aria-valuetext", d.date + " UTC");
      prev.disabled = i === 0;
      next.disabled = i === days.length - 1;
      chart.style.setProperty("--selected-day", (100 * (i + .5) / days.length) + "%");
      readout.textContent = description;
      const date = d.date.slice(5).replace("-", "/") + " UTC";
      const label = date + " · " + dayCount(total(d), true);
      markerAction.replaceChildren(); markerAction.hidden = true;
      const addMarker = () => {
        const groups = markers.get(d.date);
        if (!groups) return;
        const n = groups.reduce((sum, group) => sum + group.events.length, 0);
        markerAction.append(button(tr("Changes", "施策") + " " + n, () => openGroups(groups, "routing", d.date)));
        markerAction.hidden = false;
      };
      if (!total(d)) {
        summary.textContent = label;
        addMarker();
        return;
      }
      const link = detail("routing", { from: d.date, to: d.date }, label);
      link.setAttribute("aria-label", label + tr(" · View runs", " · 実行一覧"));
      summary.replaceChildren(link);
      const add = text => {
        const item = el("span", text);
        item.setAttribute("aria-hidden", "true");
        summary.append(item);
      };
      if (d.n) {
        add(tr("Process " + d.n + " (started " + d.heavy + ", unconfirmed " + d.missing + ")",
          "工程" + d.n + "（起動" + d.heavy + "・成功未確認" + d.missing + "）"));
      }
      for (const key of ["product", "historical", "unknown"]) {
        if (d[key]) add(labels[key] + " " + d[key]);
      }
      addMarker();
    }
    function band(series, peak, thin = false) {
      const legend = el("div", undefined, "flow-route-legend");
      const process = days.reduce((sum, d) => sum + d.n, 0);
      for (const key of series) {
        const n = days.reduce((sum, d) => sum + d[key], 0);
        const params = thin ? { group: "missing" } : key === "process" && !active.includes("heavy") ?
          { dimension: "domain", condition: "process" } : { state: key };
        const name = thin ? tr("Required success unconfirmed", "必須成功未確認") :
          key === "process" ? tr("Process · no product checks", "工程・製品検証なし") :
          key === "heavy" ? tr("Process · product checks", "工程・製品検証あり") : labels[key];
        const value = !inventoryComplete ? count(n) : key === "unknown" ? "" : thin ?
          (process ? n + "/" + process : "—") : n;
        const text = value === "" ? name : name + " " + value;
        const item = n ? detail("routing", { ...range, ...params }, text) : el("span", text);
        item.classList.add("flow-route-" + key);
        legend.append(item);
      }
      if (thin && !days.some(d => d.missing)) return;
      legend.append(el("span", "0–" + peak, "flow-route-scale"));
      const strip = el("div", undefined, "flow-route-strip");
      if (thin) strip.classList.add("flow-route-thin");
      strip.setAttribute("aria-hidden", "true");
      for (const d of days) {
        const column = el("span");
        for (const key of series) {
          if (!d[key]) continue;
          const bar = el("span", undefined, "flow-route-" + key);
          bar.style.height = (thin && d.n ? 100 * d[key] / d.n : 100 * d[key] / peak) + "%";
          column.append(bar);
        }
        strip.append(column);
      }
      if (thin) chart.append(legend);
      chart.append(strip);
    }
    const processTotal = days.reduce((sum, d) => sum + d.n, 0);
    const missingTotal = days.reduce((sum, d) => sum + d.missing, 0);
    const ratio = n => inventoryComplete && processTotal ? n + "/" + processTotal : "—";
    function judgment(key, value, label, params, extra) {
      const spoken = [label, value, extra].filter(Boolean).join(" ");
      const node = value !== "—" && params ? detail("routing", { ...range, ...params }, spoken) : el("div");
      node.classList.add("flow-route-judgment", "flow-route-" + key);
      const parts = [el("span", value, "flow-route-judgment-value"), el("span", label, "flow-route-judgment-label")];
      parts.push(el("small", tr("Comparison unavailable · judgment pending", "比較根拠なし・判定保留")));
      if (extra) parts.push(el("span", extra, "flow-route-judgment-jobs"));
      node.replaceChildren(...parts);
      if (node.tagName === "A") node.setAttribute("aria-label", spoken);
      return node;
    }
    const judgments = el("div", undefined, "flow-route-judgments");
    judgments.append(
      judgment("heavy", ratio(days.reduce((sum, d) => sum + d.heavy, 0)),
        tr("Product checks started · 30d", "製品検証を起動 · 30日"),
        days.some(d => d.heavy) ? { state: "heavy" } : null),
      judgment("missing", ratio(missingTotal),
        tr("Required success unconfirmed · 30d", "必須成功未確認 · 30日"),
        missingTotal ? { group: "missing" } : null,
        inventoryComplete && processTotal && missingNames.length ? missingNames.join(", ") : ""));
    if (inventoryComplete && processTotal)
      judgments.append(judgment("process", String(processTotal), tr("Verified process", "検証できた工程"),
        { dimension: "domain", condition: "process" }));
    chart.append(judgments);
    if (inventoryComplete) {
      const mix = el("div", undefined, "flow-route-mix");
      const mixLegend = el("div", undefined, "flow-route-legend");
      const mixName = key => key === "process" ? tr("Process · no product checks", "工程・製品検証なし") :
        key === "heavy" ? tr("Process · product checks", "工程・製品検証あり") : labels[key];
      for (const key of keys) {
        const n = days.reduce((sum, d) => sum + d[key], 0);
        if (!n) continue;
        const seg = el("span", undefined, "flow-route-" + key);
        seg.style.flexGrow = String(n);
        mix.append(seg);
        const params = key === "process" && !active.includes("heavy") ?
          { dimension: "domain", condition: "process" } : { state: key };
        const item = detail("routing", { ...range, ...params }, mixName(key) + " " + n);
        item.classList.add("flow-route-" + key);
        mixLegend.append(item);
      }
      if (mix.childElementCount) {
        mix.setAttribute("role", "img");
        mix.setAttribute("aria-label", [...mixLegend.children].map(n => n.textContent).join(", "));
        chart.append(mix, mixLegend);
      }
    }
    const processPeak = Math.max(1, ...days.map(d => d.n));
    if (processTotal) band(["heavy", "process"], processPeak);
    if (missingTotal) band(["missing"], processPeak, true);
    if (days.some(d => d.unknown)) band(["unknown"], Math.max(1, ...days.map(d => d.unknown)));
    if (days.some(d => markers.has(d.date))) {
      const strip = el("div", undefined, "flow-route-markers");
      days.forEach((d, i) => {
        const cell = el("span");
        if (markers.has(d.date)) {
          const mark = button("•", () => select(i));
          mark.setAttribute("aria-label", d.date + " · " + tr("Changes", "施策"));
          mark.title = d.date; cell.append(mark);
        }
        strip.append(cell);
      });
      chart.append(strip);
    }
    const axis = el("div", undefined, "flow-route-axis");
    for (const i of [0, 7, 14, 21, 29]) {
      const tick = el("span", days[i].date.slice(5));
      tick.style.gridColumn = String(i + 1);
      axis.append(tick);
    }
    chart.append(axis, controls, summary, markerAction, readout);
    const latest = days.findLast(d => d.n) || days.findLast(d => total(d)) || days.at(-1);
    const selected = days.findIndex(d => d.date === routeSelectedDate);
    select(selected >= 0 ? selected : days.indexOf(latest));
    return chart;
  }
  function routingPanel(today) {
    const sec = section("routing-impact", tr("Process-only main pushes", "工程の main 更新"));
    sec.append(reviewToolbar(tr("Main updates", "main 更新・操作"), ["routing"]));
    sec.classList.add("flow-live-routing");
    const data = streams.routing?.data;
    if (!data?.runs || !data.through) return sec;
    const range = { from: core.day(today, -30), to: core.day(today, -1) };
    const runs = Object.values(data.runs).filter(r => r.created && dateLabel(r.created) >= range.from &&
      dateLabel(r.created) <= range.to);
    const days = core.routingDays(runs, range.from, range.to);
    const missingNames = [...new Set(runs.filter(r => ["heavy", "process"].includes(core.routeCategory(r)))
      .flatMap(r => r.missing_required || []))].sort();
    sec.append(routingChart(days, data.complete && dateLabel(data.through) >= today, range, missingNames));
    drill(sec.firstElementChild, "routing", { ...range, to: today }, tr("All runs", "実行一覧"));
    return sec;
  }
  function additional(today) {
    const sec = section("measurement-context", tr("Measurement context", "計測の内訳"));
    sec.append(reviewToolbar(tr("Measurement context", "計測の内訳・操作"), ["lifecycle", "dependencies", "local"]));
    const lifecycle = streams.lifecycle?.data?.prs || {};
    const stageRows = [];
    Object.values(context.prs).filter(p => p.merged && dateLabel(p.merged) < today && dateLabel(p.merged) >= core.day(today, -30)).forEach(p => {
      const entry = lifecycle[p.number];
      if (!entry?.complete || entry.updated !== p.updated) return;
      const events = entry.events || [], merge = Date.parse(p.merged);
      const ready = events.filter(e => e.kind === "ready_for_review" && Date.parse(e.at) <= merge).at(-1);
      if (!ready) return;
      const start = Date.parse(ready.at);
      if (events.some(e => e.kind === "converted_to_draft" && Date.parse(e.at) > start && Date.parse(e.at) <= merge)) return;
      const review = events.find(e => e.kind === "reviewed" && Date.parse(e.at) >= start && Date.parse(e.at) <= merge);
      stageRows.push({ at: dateLabel(p.merged), number: p.number, merge: (merge - start) / 3600000,
        review: review ? (Date.parse(review.at) - start) / 3600000 : null });
    });
    const stage = el("article", undefined, "flow-live-mini");
    stage.append(el("h3", tr("Explicit ready events", "明示された ready 以降")));
    if (stageRows.length) {
      const daily = [...new Set(stageRows.map(r => r.at))].sort().map(at => {
        const rows = stageRows.filter(r => r.at === at);
        return { at, merge: core.median(rows.map(r => r.merge)),
          review: core.median(rows.map(r => r.review).filter(core.valid)) };
      });
      const stages = el("div", undefined, "flow-live-mini-grid");
      stages.append(spark(daily, "merge", "h", tr("Daily median · ready to merge", "ready からマージの日別中央値")));
      if (daily.some(r => core.valid(r.review)))
        stages.append(spark(daily, "review", "h", tr("Daily median · ready to first human review", "ready から初回の人手レビューの日別中央値")));
      stage.append(stages);
      drill(stage.firstElementChild, "prs", { stage: "ready", from: core.day(today, -30), to: core.day(today, -1) }, tr("PR details", "PR の詳細"));
      sec.append(stage);
    }
    const deps = streams.dependencies?.data?.history || [];
    const dep = deps.map(r => ({ ...r, at: r.date }));
    const depBox = el("article", undefined, "flow-live-mini"), dh = el("h3");
    dh.append(link("issues/236", "#236"), " · " + tr("Dependency changes", "依存関係の変化")); depBox.append(dh);
    const grid = el("div", undefined, "flow-live-mini-grid");
    [["packages", tr("Cargo.lock package entries", "Cargo.lock のパッケージ数")], ["exceptions", tr("cargo-deny · bans.skip entries", "cargo-deny の bans.skip 設定数")],
      ["duplicate_families", tr("Names with multiple versions", "複数版が共存するパッケージ名の数")]]
      .filter(([k]) => dep.some(r => core.valid(r[k]))).forEach(([k, title]) => grid.append(spark(dep, k, "", title)));
    if (grid.childElementCount) depBox.append(grid);
    const named = dep.filter(r => Array.isArray(r.duplicate_names)).sort((a, b) => a.at.localeCompare(b.at));
    if (named.length >= 2) {
      const a = new Set(named.at(-2).duplicate_names), b = new Set(named.at(-1).duplicate_names);
      const added = [...b].filter(n => !a.has(n)), removed = [...a].filter(n => !b.has(n));
      const changes = el("p", "+" + added.length + " / −" + removed.length + " · ");
      changes.append(link("commit/" + named.at(-2).sha, dateLabel(named.at(-2).at)), " → ",
        link("commit/" + named.at(-1).sha, dateLabel(named.at(-1).at)));
      if (added.length || removed.length) changes.append(" · ", detail("dependencies", {}, tr("Changed names", "増減したパッケージ名")));
      depBox.append(changes);
    }
    if (dep.length) sec.append(depBox);
    const local = streams.local?.data?.records || [];
    const latest = kind => local.filter(r => r.kind === kind).sort((a, b) => b.recorded_at.localeCompare(a.recorded_at))[0];
    const profile = latest("profile"), signatures = latest("signatures"), inventory = latest("inventory");
    const profileBox = el("article", undefined, "flow-live-mini");
    const ph = el("h3"); ph.append(link("issues/233", "#233"), " · " + tr("Cold / warm profile", "cold / warm プロファイル"));
    profileBox.append(ph);
    if (profile) {
      [["wall_ms", tr("Wall time", "経過時間"), 1000, "s"],
       ["target_bytes", "target", 1073741824, "GiB"],
       ["binary_bytes", tr("Binary", "バイナリ"), 1073741824, "GiB"],
       ["incremental_bytes", tr("Incremental", "増分"), 1073741824, "GiB"]].forEach(([key, title, div, unit]) => {
        const pairs = ["cold", "warm"].map(mode => ["baseline", "candidate"].map(side =>
          core.median(profile.runs.filter(r => r.mode === mode && r.variant === side).map(r => r[key]).filter(core.valid))));
        if (!pairs.flat().every(core.valid)) return;
        pairs.forEach(pair => pair.forEach((v, i) => { pair[i] = v / div; }));
        const max = Math.max(1, ...pairs.flat());
        profileBox.append(el("h4", title));
        const chart = svg("svg", { viewBox: "0 0 300 65", role: "img", "aria-label": title });
        pairs.forEach(([a, b], i) => {
          const y = 16 + i * 30, x = v => 55 + 145 * v / max;
          chart.append(svg("text", { x: 2, y: y + 4 }, i ? "warm" : "cold"),
            svg("path", { d: "M" + x(a) + " " + y + " H" + x(b), class: "flow-live-pair-line" }),
            svg("circle", { cx: x(a), cy: y, r: 4, class: "flow-live-pair-base" }),
            svg("circle", { cx: x(b), cy: y, r: 4, class: "flow-outcome-point" }),
            svg("text", { x: 205, y: y + 4 }, fmt(a) + " → " + fmt(b)));
        });
        profileBox.append(chart, el("small", tr("Baseline → candidate", "変更前 → 変更後") + " · " + unit));
      });
      profileBox.append(link("commit/" + profile.source_sha, dateLabel(profile.recorded_at)));
      if (profile.runs.every(r => r.debug_ok)) profileBox.append(el("small", " · " + tr("Debug passed", "デバッグ成功")));
      sec.append(profileBox);
    }
    const sigBox = el("article", undefined, "flow-live-mini"), sh = el("h3");
    sh.append(link("issues/234", "#234"), " · " + tr("Build signatures", "ビルド署名")); sigBox.append(sh);
    if (signatures) {
      const duplicates = r => r.executions.length - new Set(r.executions.map(x => x.signature)).size;
      sigBox.append(el("strong", duplicates(signatures) + " / " + signatures.executions.length),
        el("small", " · " + tr("duplicate executions / all executions", "重複実行 / 全実行")));
      const history = local.filter(r => r.kind === "signatures").map(r => ({ at: r.recorded_at, duplicates: duplicates(r) }));
      sigBox.append(spark(history, "duplicates", "", tr("Duplicate executions", "重複実行")));
      sigBox.append(link("commit/" + signatures.source_sha, dateLabel(signatures.recorded_at)));
    }
    const owners = Object.values(streams.owners?.data?.runs || {});
    const ownerRows = owners.flatMap(r => (r.owners || []).filter(o => o.success).map(o => ({ ...o, at: r.created, run: r.id })));
    if (ownerRows.length) {
      const names = [...new Set(ownerRows.map(r => r.owner))].sort();
      if (ownerChoice !== "all" && !names.includes(ownerChoice)) ownerChoice = "all";
      const select = el("select"); select.setAttribute("aria-label", tr("Build owner", "ビルド owner"));
      ["all", ...names].forEach(name => { const opt = el("option", name === "all" ? tr("All owners", "全 owner") : name);
        opt.value = name; select.append(opt); }); select.value = ownerChoice;
      select.dataset.liveFocus = "owner";
      select.addEventListener("change", () => { ownerChoice = select.value; queueRender(true); });
      const ownersBox = el("article", undefined, "flow-live-mini");
      ownersBox.append(el("h3", tr("Build owner target size", "ビルド owner の target 容量")), select);
      const days = [...new Set(ownerRows.map(r => r.at.slice(0, 10)))].sort();
      const byDay = days.map(d => ({ at: d, bytes: core.median(ownerRows.filter(r =>
        r.at.slice(0, 10) === d && (ownerChoice === "all" || r.owner === ownerChoice)).map(r => r.target_bytes)) }));
      ownersBox.append(spark(byDay, "bytes", "B", tr("Daily median · successful builds", "成功ビルドの日別中央値")));
      sec.append(ownersBox);
    }
    if (signatures) sec.append(sigBox);
    const invBox = el("article", undefined, "flow-live-mini"), ih = el("h3");
    ih.append(link("issues/235", "#235"), " · " + tr("Managed inventory", "管理対象容量")); invBox.append(ih);
    if (inventory) {
      invBox.append(el("strong", fmt(inventory.managed_bytes, "B")),
        el("small", " · " + tr("Target 50 GiB", "目標 50 GiB")));
      const history = local.filter(r => r.kind === "inventory" && r.scope === inventory.scope).map(r => ({ at: r.recorded_at, bytes: r.managed_bytes }));
      invBox.append(spark(history, "bytes", "B", tr("Managed bytes", "管理対象容量")),
        el("p", tr("Active", "使用中") + " " + fmt(inventory.active_bytes, "B") + " · " +
          tr("Unknown ownership", "所有不明") + " " + fmt(inventory.unknown_bytes, "B")));
      const phases = {};
      local.filter(r => r.kind === "inventory" && r.scope === inventory.scope && r.cycle === inventory.cycle)
        .sort((a, b) => a.recorded_at.localeCompare(b.recorded_at)).forEach(r => { phases[r.phase] = r; });
      if (phases.before && phases.after) invBox.append(el("p", fmt(phases.before.managed_bytes, "B") +
        " → " + fmt(phases.after.managed_bytes, "B")));
      invBox.append(link("commit/" + inventory.source_sha, dateLabel(inventory.recorded_at)));
      sec.append(invBox);
    }
    if (sec.children.length === 1) sec.append(el("span", "—", "flow-live-inline-stat"));
    return sec;
  }
  function frameDashboardAreas(root) {
    const tokenPage = root.querySelector(".token-page");
    if (tokenPage && !tokenPage.dataset.areaPrepared) {
      tokenPage.dataset.areaPrepared = "true";
      const summary = el("section", undefined, "token-area-summary");
      const heading = tokenPage.querySelector(":scope > h1, :scope > h2");
      if (heading) {
        heading.before(summary);
        summary.append(heading);
        while (summary.nextElementSibling && !summary.nextElementSibling.matches("nav, .token-overview, .token-assignment-details")) {
          summary.append(summary.nextElementSibling);
        }
      }
      const bar = summary.querySelector(".flow-review-toolbar");
      const period = bar?.querySelector('select[data-live-focus="token-display-period"]')?.closest("label");
      const target = tokenPage.querySelector("#token-measure");
      if (period && target) {
        period.firstChild.textContent = tr("Daily charts across token areas · display period", "各トークンエリアの日別グラフ・表示期間");
        const shared = el("div", undefined, "token-shared-controls");
        shared.append(period);
        tokenPage.querySelector("nav")?.after(shared);
      }
      const details = tokenPage.querySelector(":scope > .token-assignment-details");
      if (details) {
        const area = el("section", undefined, "token-details-area");
        details.before(area);
        area.append(el("h2", tr("Assignment details", "割り付け詳細")), details);
        const summary = details.querySelector(":scope > summary");
        if (summary) summary.textContent = tr("Expand assignment records", "割り付け記録を展開");
      }
    }
    const selectors = ["#process-outcomes", "#cohort-comparison", "#next-release-work",
      "#recent-ci-failures", "#routing-impact", "#ci-quality", "#measurement-context",
      ".token-area-summary", ".token-page .token-step", ".token-page .token-details-area"];
    const formatStamp = value => {
      const date = new Date(value);
      return value && Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 16).replace("T", " ") + " UTC" : null;
    };
    root.querySelectorAll(selectors.join(",")).forEach(area => {
      if (area.classList.contains("flow-dashboard-area")) return;
      area.classList.add("flow-dashboard-area");
      let heading = area.querySelector(":scope > h1, :scope > h2");
      if (!heading && area.matches("details")) {
        heading = el("h2", tr("Assignment details", "割り付け詳細"));
        area.prepend(heading);
      }
      if (!heading) return;
      const header = el("header", undefined, "flow-area-header");
      heading.before(header);
      header.append(heading);
      const tokenArea = !!area.closest(".token-page");
      if (tokenArea) {
        area.querySelectorAll(".token-freshness").forEach(n => {
          n.textContent = n.textContent.replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g, v => formatStamp(v) || v);
        });
      }
      let stamps = [...area.querySelectorAll(".flow-source-freshness")];
      if (!stamps.length && tokenArea) {
        const stamp = formatStamp(streams.tokens?.last_complete_success_at || streams.tokens?.last_success_at);
        const fallback = el("small", stamp ? streamFreshnessNames.tokens() + " " + stamp :
          tr("No successful token snapshot", "成功したトークン取得なし"), "flow-source-freshness");
        stamps = [fallback];
      }
      stamps.forEach(node => {
        node.textContent = node.textContent.replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g, v => formatStamp(v) || v);
        node.classList.add("flow-area-freshness");
        header.append(node);
      });
      if (stamps.length) area.querySelectorAll(".token-generated").forEach(n => n.remove());
      area.querySelectorAll(".flow-toolbar-title, .flow-review-toolbar > strong").forEach(n => n.remove());
      area.querySelectorAll("article.flow-live-mini").forEach(card => {
        if (card.querySelector("h3") && !/前期間|前比|判定保留|Previous period|judgment pending|Improved|Worsened/i.test(card.innerText)) {
          card.append(el("small", tr("Comparison unavailable · judgment pending", "比較根拠なし・判定保留"), "flow-comparison-status"));
        }
      });
      area.querySelectorAll(".flow-review-toolbar").forEach(bar => {
        if (!bar.querySelector("button, select, input, summary, label")) {
          // Preserve supplemental period text while removing the empty control row.
          bar.replaceWith(...bar.childNodes);
        }
      });
    });
  }
  // Mark primary readings without promoting labels, legends or comparison values.
  function emphasizeCardReadings(root) {
    const readings = root.querySelectorAll(
      ".flow-overview-value, .flow-quality-figure, .flow-outcome-head > strong, " +
      ".flow-merge-current strong, .flow-review-metric > strong, .flow-live-spark > strong, " +
      ".flow-live-mini > strong, .token-stat > strong, .usage-limit-card > strong, .flow-slice-value"
    );
    readings.forEach(node => {
      const text = node.textContent.trim();
      if (/^[\s$¥€+−-]*[0-9０-９]/.test(text)) node.classList.add("flow-card-number");
      else if (/^[—–]$/.test(text)) node.classList.add("flow-card-number-unavailable");
    });
  }
  function render(force = false) {
    const focused = body?.contains(document.activeElement) ? document.activeElement : null;
    const focusTop = focused?.getBoundingClientRect().top;
    const focusKey = focused?.dataset?.liveFocus;
    const sliceFocus = focused && ["data-slice-mode", "data-slice-metric", "data-slice-filter",
      "data-overview-version", "data-overview-label", "data-overview-dimension", "data-overview-value"]
      .find(name => focused.hasAttribute(name));
    const sliceValue = sliceFocus ? focused.getAttribute(sliceFocus) : null;
    const selectedView = window.FlowDetails.selected();
    if ((!Object.keys(streams).length && !["sources", "effects", "tokens"].includes(selectedView))
        || !window.FlowSlices || !templates) return;
    if (dialog?.open) { redrawTimer = setTimeout(render, 1000); return; }
    const oldRoot = body.querySelector(".flow-slices"), state = oldRoot ? window.FlowSlices.state(oldRoot) : null;
    const disclosureState = new Map(Array.from(body.querySelectorAll("details[data-live-key]")).map(d => [d.dataset.liveKey, d.open]));
    if (oldRoot) window.FlowSlices.stop(oldRoot);
    const today = new Date().toISOString().slice(0, 10);
    context = core.join(streams, new Date().toISOString());
    context.period = period;
    body.replaceChildren();
    const restoreDisclosures = () => body.querySelectorAll("details[data-live-key]").forEach(d => {
      if (disclosureState.has(d.dataset.liveKey)) d.open = disclosureState.get(d.dataset.liveKey);
    });
    const view = selectedView;
    if (view) {
      status.hidden = true; host.insertBefore(status, empty);
      body.append(view === "effects" ? effectsPage() : view === "tokens" ? tokenManagementPage() :
        window.FlowDetails.render(view, context, streams, failures, intervals, distribution));
      frameDashboardAreas(body);
      emphasizeCardReadings(body);
      restoreDisclosures();
      active = true; fallback.hidden = true; host.hidden = false;
      if (focusKey) Array.from(body.querySelectorAll("[data-live-focus]"))
        .find(node => node.dataset.liveFocus === focusKey)?.focus({ preventScroll: true });
      if (focusKey && Number.isFinite(focusTop)) {
        const next = Array.from(body.querySelectorAll("[data-live-focus]")).find(node => node.dataset.liveFocus === focusKey);
        if (next) window.scrollBy(0, next.getBoundingClientRect().top - focusTop);
      }
      frameDashboardAreas(body);
      emphasizeCardReadings(body);
      updateStatus(); return;
    }
    status.hidden = false;
    const top = section("process-outcomes", tr("Development process improvement", "開発プロセスの改善度"));
    top.firstElementChild.replaceWith(el("h1", top.firstElementChild.textContent));
    const periodSwitch = el("div", undefined, "flow-live-period-switch");
    periodSwitch.append(el("span", tr("Display period", "表示期間")));
    [[7, usagePeriodLabel(7)], [30, usagePeriodLabel(30)]].forEach(([days, label]) => {
      const b = button(label, () => { overviewDays = days; queueRender(true); });
      b.dataset.liveFocus = "display-" + days;
      b.setAttribute("aria-pressed", String(overviewDays === days)); periodSwitch.append(b);
    });
    periodSwitch.append(el("small", tr(
      "Each point is a 7-day rolling window. Each series axis ends on its latest completed day.",
      "各点は7日移動集計。横軸は系列ごとの直近完了日で終わる。"), "flow-period-range"));
    const toolbar = el("div", undefined, "flow-live-toolbar flow-overview-toolbar");
    toolbar.setAttribute("role", "region"); toolbar.setAttribute("aria-label", tr("Overview controls", "概要の操作"));
    toolbar.append(el("strong", tr("Overview controls", "概要の操作"), "flow-toolbar-title"));
    toolbar.append(sourceFreshness(["prs", "ci"]));
    const filterPanel = el("details", undefined, "flow-live-filters");
    filterPanel.dataset.liveKey = "filters";
    const filterButton = el("summary", tr("Comparison filters", "比較の絞り込み"));
    filterButton.setAttribute("aria-label", tr("Comparison filters", "比較の絞り込み"));

    filterPanel.append(filterButton, templates.filters.cloneNode(true));
    const filtersGroup = el("div", undefined, "flow-toolbar-filters");
    filtersGroup.append(filterPanel);
    toolbar.append(filtersGroup, periodSwitch, status);
    const grid = el("div", undefined, "flow-overview-grid");
    Object.keys(metrics).forEach(kind => grid.append(overviewCard(kind, today)));
    const expanded = el("details", undefined, "flow-overview-expanded");
    expanded.dataset.liveKey = "overview-expanded";
    expanded.append(el("summary", tr("Detailed charts and controls", "詳細グラフ・操作")));
    const full = el("div", undefined, "flow-outcome-grid flow-outcome-overview");
    Object.keys(metrics).forEach(kind => { const card = drawMetric(kind, today); if (card) full.append(card); });
    const candidateToggle = button(tr("Candidate changes", "候補施策"), () => {
      showCandidates = !showCandidates; queueRender(true);
    });
    candidateToggle.dataset.liveFocus = "candidate-changes";
    candidateToggle.setAttribute("aria-pressed", String(showCandidates));
    const key = el("div", undefined, "flow-live-legend flow-shared-key");
    if (full.querySelector(".flow-live-positive, .flow-live-negative"))
      key.append(el("span", tr("Δ daily change", "Δ 日次改善幅"), "flow-live-key-delta"));
    if (full.querySelector(".flow-live-accel"))
      key.append(el("span", tr("Δ² change in Δ", "Δ² 改善幅の変化"), "flow-live-key-accel"));
    if (full.querySelector(".flow-live-marker"))
      key.append(el("span", tr("Change PRs", "施策 PR"), "flow-live-key-marker"));
    expanded.append(candidateToggle, key, full);
    top.append(toolbar, grid, expanded,
      detail("effects", {}, tr("Effects by improvement issue ↗", "改善 Issue ごとの効果 ↗")));
    const overviewUsage = el("section", undefined, "flow-dashboard-area overview-usage-area");
    overviewUsage.id = "overview-usage";
    overviewUsage.append(tokenUsageSummary(core.tokenData(streams.tokens), true));
    body.append(top, overviewUsage);
    const filtered = templates.filtered.cloneNode(true); body.append(filtered);
    const root = templates.slices.cloneNode(true); body.append(root);
    window.FlowSlices.mount(root, context, state);
    body.append(routingPanel(today), workQueue(), ciFailures(today), quality(today), additional(today));
    frameDashboardAreas(body);
    emphasizeCardReadings(body);
    restoreDisclosures();
    if (!active) {
      active = true;
      fallback.hidden = true;
      host.hidden = false;
    }
    if (focusKey) body.querySelector('[data-live-focus="' + CSS.escape(focusKey) + '"]')?.focus({ preventScroll: true });
    else if (sliceFocus) body.querySelector("[" + sliceFocus + (sliceValue ? '="' + CSS.escape(sliceValue) + '"' : "") + "]")
      ?.focus({ preventScroll: true });
    updateStatus();
  }
  function updateStatus() {
    if (!status) return;
    const summary = status.querySelector("summary"), label = active ? tr("Data freshness", "データ更新状況") :
      tr("Data status", "データ取得状況");
    summary.setAttribute("aria-label", label); summary.title = label;
    summary.replaceChildren(window.FlowNotes.icon("info"));
    status.querySelector("button").textContent = tr("Refresh", "再取得");
    if (empty) {
      empty.hidden = active || pending.size > 0 || !Object.keys(intervals).every(name => failures[name] > 0);
      empty.querySelector("span").textContent = tr("Data unavailable", "データ取得失敗");
      empty.querySelector("button").textContent = tr("Retry", "再試行");
    }
    status.querySelector("[data-live-status]")?.replaceChildren(detail("sources", {}, tr("Data sources", "データ取得状況")));
  }
  let forceRender = false;
  function queueRender(force = false) {
    forceRender ||= force;
    clearTimeout(redrawTimer); redrawTimer = setTimeout(() => { const f = forceRender; forceRender = false; render(f); }, 350);
  }
  async function fetchStream(name) {
    if (pending.has(name)) return;
    pending.add(name); clearTimeout(timers[name]);
    const abort = new AbortController(), timeout = setTimeout(() => abort.abort(), 15000);
    try {
      const query = "?t=" + Math.floor(Date.now() / 60000);
      const options = { cache: "no-cache", credentials: "omit", signal: abort.signal };
      let response = await fetch(source + core.filename(name) + query, options);
      let legacy = false;
      if (name !== "tokens" && response.status === 404 && (!streams[name] || streams[name].legacy)) {
        legacy = true;
        response = await fetch(source.replace("/v2/", "/v1/") + name + ".json" + query, options);
      }
      if (!response.ok) throw Error("HTTP " + response.status);
      const raw = await response.json();
      if (legacy && (name === "routing" || name === "ci")) {
        const revision = "84e4e4a9deaa6522c31851abf343043118f77305";
        const path = source.replace("development-flow-data/live/v2/", revision + "/live/v1/");
        try {
          const evidence = await fetch(path + name + ".json", { ...options, cache: "force-cache" });
          if (evidence.ok) core.restoreEvidence(raw, await evidence.json());
        } catch (_) { /* Keep the live inventory when the historical source is offline. */ }
      }
      const data = legacy ? core.legacyEnvelope(raw, name) : raw;
      if (!core.envelope(data, name)) throw Error("Invalid stream");
      const changed = JSON.stringify(streams[name]) !== JSON.stringify(data);
      streams[name] = data; failures[name] = 0;
      if (changed) queueRender();
    } catch (_) {
      failures[name] = Math.min((failures[name] || 0) + 1, 4);
      if (streams[name] && !streams[name].retained) {
        streams[name] = { ...streams[name], retained: true };
        queueRender();
      }
    }
    finally {
      clearTimeout(timeout); pending.delete(name); updateStatus();
      const view = window.FlowDetails.selected();
      if (view === "sources" || (name === "tokens" && view === "tokens")) queueRender();
      const delay = Math.min(intervals[name] * 60000, failures[name] ? 60000 * 2 ** failures[name] : Infinity);
      timers[name] = setTimeout(() => fetchStream(name), delay);
    }
  }
  function refresh() { Object.keys(intervals).forEach(fetchStream); }
  function start() {
    if (!core || !window.FlowSlices || !window.FlowNotes || !window.FlowDetails) return;
    host = document.getElementById("flow-live"); fallback = document.getElementById("flow-static");
    if (!host || !fallback) return;
    const sectionLinks = document.querySelectorAll(".flow-section-links a[href^='#']");
    const viewLinks = document.querySelectorAll(".flow-section-links [data-flow-view]");
    function updateNavigation() {
      const view = window.FlowDetails.selected();
      if (view) sectionLinks.forEach(a => {
        const u = new URL(window.FlowDetails.url(null)); u.hash = a.hash; a.href = u.href;
      });
      viewLinks.forEach(a => {
        a.href = window.FlowDetails.url(a.dataset.flowView);
        if (view === a.dataset.flowView) a.setAttribute("aria-current", "page");
        else a.removeAttribute("aria-current");
      });
    }
    updateNavigation();
    const slicesRoot = fallback.querySelector(".flow-slices");
    const filters = fallback.querySelector(".flow-overview-filters"), filtered = fallback.querySelector(".flow-overview-filtered");
    if (!slicesRoot || !filters || !filtered || !slicesRoot.querySelector(".flow-slice-data")) return;
    templates = { slices: slicesRoot.cloneNode(true), filters: filters.cloneNode(true), filtered: filtered.cloneNode(true) };
    fallback.replaceChildren();
    status = el("details", undefined, "flow-live-status");
    const menu = el("div"), list = el("div");
    list.dataset.liveStatus = "";
    menu.append(button(tr("Refresh", "再取得"), refresh), list);
    status.append(el("summary", tr("Data freshness", "データ更新状況")), menu);
    host.hidden = false;
    empty = el("div", undefined, "flow-live-empty"); empty.hidden = true;
    empty.append(el("span"), button("", refresh));
    body = el("div", undefined, "flow-live-body"); host.append(status, empty, body);
    dialog = el("dialog", undefined, "flow-live-dialog"); host.append(dialog);
    document.addEventListener("flowlanguagechange", () => { updateNavigation(); if (active) queueRender(); updateStatus(); });
    window.addEventListener("resize", () => { if (active) queueRender(true); });
    document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
    if (historyUrl) fetch(historyUrl).then(response => response.ok ? response.json() : null).then(data => {
      if (data?.schema === "flow-issue-history-v1" && Array.isArray(data.records)) {
        issueHistory = data;
        if (window.FlowDetails.selected() === "effects") queueRender(true);
      }
    }).catch(() => {});
    if (t3UsageUrl) fetch(t3UsageUrl).then(response => response.ok ? response.json() : null).then(data => {
      if (data?.schema === "flow-t3-usage-v1" && Array.isArray(data.daily)) {
        t3UsageSnapshot = data;
        queueRender(true);
      }
    }).catch(() => {});
    updateStatus(); refresh();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();

