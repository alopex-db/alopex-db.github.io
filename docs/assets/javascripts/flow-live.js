// Independent public snapshots are fetched without rebuilding the documentation.
(function () {
  "use strict";
  const core = window.FlowLiveCore;
  const ns = "http://www.w3.org/2000/svg";
  const repo = "https://github.com/alopex-db/alopex";
  const source = "https://raw.githubusercontent.com/alopex-db/alopex-db.github.io/development-flow-data/live/v1/";
  const intervals = { ci: 15, prs: 30, reviews: 30, routing: 60, interventions: 60,
    dependencies: 180, resources: 360, local: 360, owners: 120, lifecycle: 180 };
  const streams = {}, pending = new Set(), timers = {}, failures = {};
  let host, fallback, body, status, dialog, templates, context, redrawTimer, active = false, ownerChoice = "all", waitOS = "all", period = "rolling";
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
    return new Intl.NumberFormat(document.documentElement.lang || "en", { maximumFractionDigits: 1 }).format(n) +
      (unit === "%" ? "%" : unit ? " " + unit : "");
  }
  function signed(n, unit) { return n == null ? "—" : (n > 0 ? "+" : "") + fmt(n, unit); }
  function dateLabel(d) { return d ? d.slice(0, 10) : "—"; }
  function section(id, title) {
    const s = el("section", undefined, "flow-live-section"); s.id = id; s.append(el("h2", title)); return s;
  }
  function events() { return streams.interventions?.data?.events || []; }
  const metrics = {
    merge: () => tr("PR merge time", "PR マージ時間"),
    effort: () => tr("All CI · job time / run", "全 CI · 実行あたりのジョブ時間"),
    wait: () => tr("Build job start delay · estimate", "Build ジョブ開始遅延（推計）"),
    failure: () => tr("CI run failure rate", "CI 実行失敗率")
  };
  const units = { merge: "h", effort: "h/run", wait: "min", failure: "%" };
  const changeUnits = { merge: "h", effort: "h/run", wait: "min", failure: "pp" };
  function markerGroups(kind) {
    return core.interventionGroups(events()).map(g => ({ ...g,
      events: g.events.filter(e => (e.targets || []).includes(kind)) })).filter(g => g.events.length);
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
    if (event.target_basis === "candidate") {
      dialog.append(el("p", tr("Candidate metric association · confirm the intended scope before comparing.",
        "対象指標の候補 · 施策の対象範囲を確認後に比較します。"), "flow-live-pending"));
    } else if (kind === "routing") {
      const first = dateLabel(relatedEvents[0].merged), last = dateLabel(relatedEvents.at(-1).merged);
      const before = routeWindow(core.day(first, -14), core.day(first, -1));
      const after = routeWindow(core.day(last, 1), core.day(last, 14));
      const block = el("div", undefined, "flow-live-comparison");
      block.append(el("h3", tr("Process-only main pushes", "工程のみの main 更新")));
      if (before && after && !before.unknown && !after.unknown && before.n && after.n) {
        block.append(el("p", tr("Pushes with heavy jobs started", "重いジョブが起動した更新") +
          " · " + before.heavy + "/" + before.n + " → " + after.heavy + "/" + after.n),
          el("p", tr("Missing required verification", "必須検証の欠落") + " · " +
            before.missing + "/" + before.n + " → " + after.missing + "/" + after.n));
      } else block.append(el("p", tr("Validated observations insufficient for comparison",
        "検証済みの観測が不足しているため比較保留") + " · " + tr("Unknown", "不明") + " " +
        (before?.unknown ?? "—") + " → " + (after?.unknown ?? "—")));
      block.append(el("small", tr("Validated workflow and domain declarations",
        "検証済み workflow と変更領域の宣言")));
      dialog.append(block);
    } else if (kind && metrics[kind]) {
      const first = dateLabel(relatedEvents[0].merged), last = dateLabel(relatedEvents.at(-1).merged);
      const start = core.day(first, -14), finish = core.day(last, 14);
      const groups = (event.target_issues || []).includes(965) && kind === "effort" ? [
        [tr("PR", "PR"), r => r.event === "pull_request" && r.scope === "product"],
        [tr("Candidate integration", "候補統合"), r => r.event === "push" && /^integration\/.*candidate/.test(r.branch || "")]
      ] : [[metrics[kind](), () => true]];
      let compared = false;
      groups.forEach(([title, test]) => {
        const subset = { ...context, runner: kind === "wait" ? waitOS : "all",
          runs: Object.fromEntries(Object.entries(context.runs).filter(([, r]) => test(r))) };
        const before = core.windowValue(kind, subset, start, core.day(first, -1));
        const after = core.windowValue(kind, subset, core.day(last, 1), finish);
        if (!before.complete || !after.complete || before.value === null || after.value === null) {
          const through = kind === "merge" ? context.through?.prs : context.through?.runs;
          const observedEnd = through ? [core.day(dateLabel(through), -1), finish].sort()[0] : null;
          const observed = observedEnd && observedEnd > last ?
            core.windowValue(kind, subset, core.day(last, 1), observedEnd) : null;
          dialog.append(el("p", title + " · " + tr("Comparison pending", "比較保留") +
            " · " + tr("After", "変更後") + " n=" + (observed?.n ?? "—") +
            " · " + (start + " – " + core.day(first, -1)) + " → " + core.day(last, 1) + " – " + finish, "flow-live-pending"));
          return;
        }
        compared = true;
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
      if (compared) dialog.append(el("small", tr("Other changes and workload can affect this comparison.",
        "他の変更や作業量が比較に影響する場合があります。")));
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
        if (issue.summary) {
          const full = issue.summary, brief = full.length > 120 ? full.slice(0, 120).replace(/\s+\S*$/, "") + "…" : full;
          if (full.length > 120) {
            const details = el("details", undefined, "flow-live-issue-summary");
            details.append(el("summary", brief), el("p", full)); item.append(details);
          } else item.append(el("p", brief, "flow-live-issue-summary"));
        }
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
  function drawMetric(kind, today) {
    const result = core.series(kind, kind === "wait" ? { ...context, runner: waitOS } : context, today, 30, period),
      rows = result.rows, last = result.last;
    const card = el("article", undefined, "flow-outcome-card flow-live-card");
    card.append(el("h3", metrics[kind]()));
    if (kind === "wait") {
      const select = el("select"); select.setAttribute("aria-label", tr("Runner OS", "ランナー OS"));
      ["all", "ubuntu", "macos", "windows"].forEach(k => { const o = el("option", k === "all" ? tr("All OS", "全 OS") : k); o.value = k; select.append(o); });
      select.value = waitOS; select.dataset.liveFocus = "runner";
      select.addEventListener("change", () => { waitOS = select.value; queueRender(true); }); card.append(select);
    }
    const head = el("div", undefined, "flow-outcome-head");
    head.append(el("strong", fmt(last.value, units[kind])));
    const change = result.improvement;
    const changeUnit = kind === "failure" ? "pp" : "%";
    const badge = el("span", signed(change, changeUnit), "flow-outcome-change " +
      (kind === "effort" || change == null || change === 0 ? "flow-outcome-neutral" : change > 0 ? "flow-outcome-good" : "flow-outcome-bad"));
    badge.title = period === "daily" ? tr("Previous day to latest day, positive means improvement", "前日から当日への改善幅。正は改善") :
      tr("Previous 7 days to latest 7 days, positive means improvement", "前の7日間から直近7日間への改善幅。正は改善");
    if (change !== null) head.append(badge);
    if (!last.complete && last.value !== null) head.append(el("small", tr("Partial", "一部観測"), "flow-live-partial-label"));
    if (last.upper !== null) head.append(el("span", "P90 " + fmt(last.upper, units[kind]), "flow-outcome-p90"));
    if (last.n) head.append(el("small", "n=" + last.n));
    if (!last.complete && last.eligible !== null) head.append(el("small", (last.covered ?? "—") + "/" + last.eligible +
      " " + tr("runs", kind === "merge" ? "PR" : "実行")));
    if (change !== null && result.prior.value !== null) {
      head.append(el("small", fmt(result.prior.value, units[kind]) + " → " + fmt(last.value, units[kind]), "flow-live-baseline"));
    }
    card.append(head);
    if (!rows.some(r => r.value !== null)) {
      if (kind === "wait" && waitOS !== "all") {
        card.append(el("p", tr("No observations", "観測なし"))); return card;
      }
      return null;
    }
    const w = 440, l = 45, r = 397, top = 25, bottom = 124;
    const s = svg("svg", { viewBox: "0 0 440 237", role: "group", tabindex: "0",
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
    const deltaScale = Math.max(.01, ...rows.map(r => Math.abs(r.delta || 0)));
    const accelScale = Math.max(.01, ...rows.map(r => Math.abs(r.accel || 0)));
    const mid = 151, accelMid = 192;
    const cy = v => mid - 12 * v / deltaScale;
    const ay = v => accelMid - 12 * v / accelScale;
    [mid, accelMid].forEach(m => s.append(svg("path", { d: "M" + l + " " + m + " H" + r, class: "flow-grid-line" })));
    s.append(svg("text", { x: l - 3, y: mid + 3, "text-anchor": "end" }, "0"),
      svg("text", { x: l - 3, y: accelMid + 3, "text-anchor": "end" }, "0"),
      svg("text", { x: r, y: mid - 13, "text-anchor": "end" }, "±" + fmt(deltaScale, changeUnits[kind] + "/d")),
      svg("text", { x: r, y: accelMid - 13, "text-anchor": "end" }, "±" + fmt(accelScale, changeUnits[kind] + "/d²")));
    let accel = [];
    function flushAccel() {
      if (accel.length > 1) s.append(svg("polyline", { points: accel.join(" "), class: "flow-live-accel" }));
      accel = [];
    }
    rows.forEach((row, i) => {
      if (row.delta !== null) {
        const yy = cy(row.delta), rect = svg("rect", { x: x(i) - 3, y: Math.min(mid, yy), width: 6,
          height: Math.max(1, Math.abs(yy - mid)), class: row.delta >= 0 ? "flow-live-positive" : "flow-live-negative" });
        rect.append(svg("title", {}, row.date + " · Δ " + signed(row.delta, changeUnits[kind] + "/d"))); s.append(rect);
      }
      if (row.accel === null) flushAccel(); else accel.push(x(i) + "," + ay(row.accel));
    }); flushAccel();
    s.append(svg("text", { x: 2, y: 154 }, "Δ"), svg("text", { x: 2, y: 196 }, "Δ²"));
    [0, 14, 29].forEach(i => s.append(svg("text", { x: x(i), y: 232,
      "text-anchor": i === 0 ? "start" : i === 29 ? "end" : "middle" }, rows[i].date.slice(5))));
    const markers = new Map();
    markerGroups(kind).forEach(g => {
      const i = rows.findIndex(row => row.date === dateLabel(g.last));
      if (i >= 0) { if (!markers.has(i)) markers.set(i, []); markers.get(i).push(g); }
    });
    markers.forEach((groups, i) => {
      const items = groups.flatMap(g => g.events);
      const g = svg("g", { role: "button", tabindex: "0", class: "flow-live-marker" +
        (items.every(e => e.target_basis === "candidate") ? " flow-live-candidate" : ""),
        "data-live-focus": "marker-" + kind + "-" + items.map(e => e.number).join("-"),
        "aria-label": items.map(e => "#" + e.number + " " + e.title).join(", ") });
      g.append(svg("path", { d: "M" + x(i) + " 25 V124", class: "flow-event-line" }),
        svg("circle", { cx: x(i), cy: 15, r: 8 }),
        svg("text", { x: x(i), y: 18, "text-anchor": "middle" }, String(items.length)));
      const open = () => openGroups(groups, kind, rows[i].date);
      g.addEventListener("click", open);
      g.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
      s.append(g);
    });
    card.append(s);
    const inspect = el("output", undefined, "flow-live-inspect"); inspect.hidden = true;
    inspect.setAttribute("aria-live", "polite"); card.append(inspect);
    const crosshair = svg("path", { class: "flow-live-crosshair", d: "" }); s.append(crosshair);
    let selected = rows.length - 1;
    function inspectAt(i) {
      selected = Math.max(0, Math.min(rows.length - 1, i));
      const row = rows[selected];
      crosshair.setAttribute("d", "M" + x(selected) + " 25 V207");
      inspect.textContent = row.date + " · " + fmt(row.value, units[kind]) +
        (row.complete ? "" : " · " + tr("Partial", "一部観測")) +
        (row.upper === null ? "" : " · P90 " + fmt(row.upper, units[kind])) +
        " · Δ " + signed(row.delta, changeUnits[kind] + "/d") + " · Δ² " + signed(row.accel, changeUnits[kind] + "/d²") +
        " · n=" + (row.n ?? "—");
      inspect.hidden = false;
    }
    s.addEventListener("pointermove", e => {
      if (e.pointerType === "touch" || e.target.closest(".flow-live-marker")) return;
      const bounds = s.getBoundingClientRect();
      inspectAt(Math.round(((e.clientX - bounds.left) * 440 / bounds.width - l) / (r - l) * (rows.length - 1)));
    });
    s.addEventListener("pointerleave", () => { crosshair.setAttribute("d", ""); inspect.hidden = true; });
    s.addEventListener("keydown", e => {
      if (e.target !== s || !["ArrowLeft", "ArrowRight", "Home", "End", "Escape"].includes(e.key)) return;
      e.preventDefault();
      if (e.key === "Escape") { crosshair.setAttribute("d", ""); inspect.hidden = true; return; }
      inspectAt(e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : selected + (e.key === "ArrowLeft" ? -1 : 1));
    });
    const legend = el("div", undefined, "flow-live-legend");
    legend.append(el("span", kind === "merge" || kind === "wait" ?
      (period === "daily" ? tr("Daily median / P90", "日次中央値 / P90") : tr("7-day median / P90", "7日中央値 / P90")) :
      (period === "daily" ? tr("Daily value", "日次値") : tr("7-day value", "7日集計")), "flow-live-key-main"),
      el("span", period === "daily" ? tr("Daily change", "日次改善幅") :
        tr("Daily change of 7-day value", "7日値の日次改善幅"), "flow-live-key-delta"),
      el("span", tr("Acceleration", "加速度"), "flow-live-key-accel"));
    if (rows.some(r => !r.complete && r.value !== null)) legend.append(el("span", tr("Partial", "一部観測"), "flow-live-key-partial"));
    card.append(legend);
    if (kind === "effort") card.append(effortComposition(today));
    if (kind === "failure") {
      const counts = { success: 0, failure: 0, cancelled: 0, other: 0 };
      Object.values(context.runs).filter(r => r.created && r.created.slice(0, 10) >= core.day(today, -7) && r.created.slice(0, 10) < today)
        .forEach(r => { const k = r.status !== "completed" ? "other" : r.conclusion === "success" ? "success" :
          ["failure", "timed_out", "startup_failure"].includes(r.conclusion) ? "failure" : r.conclusion === "cancelled" ? "cancelled" : "other"; counts[k]++; });
      card.append(distribution([[tr("Success", "成功"), counts.success, "#309878"],
        [tr("Failure", "失敗"), counts.failure, "#d06b77"], [tr("Cancelled", "取消"), counts.cancelled, "#c78135"],
        [tr("Other", "その他"), counts.other, "#78929c"]], Object.values(counts).reduce((a, b) => a + b, 0)));
    }
    return card;
  }
  function effortComposition(today) {
    const defs = [
      ["product", tr("Product PR", "製品 PR"), "#2589bc"],
      ["process", tr("Process PR", "工程 PR"), "#659a75"],
      ["push", "push", "#c78135"], ["other", tr("Other", "その他"), "#755fba"],
      ["unknown", tr("Unknown scope", "範囲不明"), "#78929c"]
    ];
    const box = el("div", undefined, "flow-live-mix");
    const windows = period === "daily" ? [[-2, -2], [-1, -1]] : [[-14, -8], [-7, -1]];
    windows.forEach(([a, b]) => {
      const start = core.day(today, a), end = core.day(today, b), m = core.effortMix(context.runs, start, end);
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
      row.append(bar, el("small", tr("Cancelled", "取消") + " " + m.cancelled + "/" + m.total)); box.append(row);
    });
    const legend = el("div", undefined, "flow-live-legend");
    defs.forEach(([, label, color]) => {
      const item = el("span", label); item.style.setProperty("--mix-color", color); legend.append(item);
    });
    box.append(legend); return box;
  }
  function distribution(entries, total) {
    const bar = el("div", undefined, "flow-live-distribution");
    entries.forEach(([label, count, color]) => {
      if (!count) return;
      const part = el("span"); part.style.flexGrow = String(count); part.style.background = color;
      part.title = label + " · " + count; bar.append(part);
    });
    const legend = el("div", undefined, "flow-live-legend");
    entries.forEach(([label, count, color]) => {
      const item = el("span", label + " " + count);
      item.style.setProperty("--flow-key-color", color); legend.append(item);
    });
    const wrap = el("div"); if (total) wrap.append(bar); wrap.append(legend); return wrap;
  }
  function spark(history, field, unit, title) {
    const box = el("article", undefined, "flow-live-mini flow-live-spark"); box.append(el("h3", title));
    const rows = history.filter(r => r.at && core.valid(r[field])).sort((a, b) => a.at.localeCompare(b.at)).slice(-90);
    if (!rows.length) { box.append(el("p", tr("No observations", "観測なし"))); return box; }
    box.append(el("strong", fmt(rows[rows.length - 1][field], unit)));
    if (rows.length === 1) { box.append(el("small", " · " + dateLabel(rows[0].at))); return box; }
    const s = svg("svg", { viewBox: "0 0 340 94", role: "img", "aria-label": title });
    const rawMin = Math.min(...rows.map(r => r[field])), rawMax = Math.max(...rows.map(r => r[field]));
    const padding = rawMin === rawMax ? Math.max(1, rawMax * .05) : (rawMax - rawMin) * .06;
    const min = Math.max(0, rawMin - padding), max = rawMax + padding;
    const first = Date.parse(rows[0].at), last = Date.parse(rows[rows.length - 1].at);
    const y = v => 65 - 55 * (v - min) / Math.max(1e-9, max - min);
    const points = rows.map(r => (69 + 260 * (Date.parse(r.at) - first) / Math.max(1, last - first)) +
      "," + y(r[field]));
    [min, max].forEach(v => s.append(svg("path", { d: "M69 " + y(v) + " H329", class: "flow-grid-line" }),
      svg("text", { x: 65, y: y(v) + 3, "text-anchor": "end" }, fmt(v, unit))));
    if (points.length > 1) s.append(svg("polyline", { points: points.join(" "), class: "flow-outcome-line" }));
    points.forEach((p, i) => {
      const [x, y] = p.split(","); const dot = svg("circle", { cx: x, cy: y, r: 2, class: "flow-outcome-point" });
      dot.append(svg("title", {}, dateLabel(rows[i].at) + " · " + fmt(rows[i][field], unit))); s.append(dot);
    });
    s.append(svg("text", { x: 69, y: 89 }, dateLabel(rows[0].at).slice(5)),
      svg("text", { x: 329, y: 89, "text-anchor": "end" }, dateLabel(rows[rows.length - 1].at).slice(5)));
    box.append(s); return box;
  }
  function workQueue() {
    const sec = section("next-release-work", tr("Review queue and release gates", "レビュー待ちと公開条件"));
    const prs = Object.values(context.prs).filter(p => p.state === "open");
    const states = { requested_first: tr("First review", "初回依頼"), requested_again: tr("Re-review", "再依頼"),
      changes_requested: tr("Changes requested", "変更要求"), unrequested: tr("No request", "依頼なし"),
      draft: tr("Draft", "下書き"), unknown: tr("Unknown", "不明") };
    const groups = {};
    prs.forEach(p => {
      const review = p.review;
      const state = p.draft ? "draft" : review && review.updated === p.updated ? review.state : "unknown";
      (groups[state] ||= []).push(p);
    });
    const colors = ["#2589bc", "#755fba", "#c78135", "#78929c", "#9aa5ae", "#596672"];
    sec.append(distribution(Object.keys(states).map((k, i) => [states[k], (groups[k] || []).length, colors[i]]), prs.length));
    const requested = [...(groups.requested_first || []), ...(groups.requested_again || [])];
    if (requested.length) {
      const ages = requested.map(p => ({ pr: p, hours: p.review?.requested_at ?
        (Date.now() - Date.parse(p.review.requested_at)) / 3600000 : null }));
      const known = ages.filter(r => core.valid(r.hours)).sort((a, b) => b.hours - a.hours);
      const box = el("div", undefined, "flow-live-request-ages");
      box.append(el("h3", tr("Active review requests · age", "有効なレビュー依頼 · 経過時間")));
      const max = Math.max(1, ...known.map(r => r.hours));
      known.forEach(({ pr, hours }) => {
        const row = el("div", undefined, "flow-live-age-row");
        row.append(link("pull/" + Number(pr.number), "#" + pr.number));
        const bar = el("span", undefined, "flow-live-age-track"), fill = el("span");
        fill.style.width = (100 * hours / max) + "%"; bar.append(fill); row.append(bar,
          el("small", fmt(hours, "h") + " · " + (pr.version ? "v" + pr.version : tr("Unknown version", "対象版不明"))));
        box.append(row);
      });
      if (known.length < ages.length) box.append(el("small", tr("Request time unknown", "依頼時刻不明") +
        " · " + (ages.length - known.length)));
      sec.append(box);
    }
    Object.entries(groups).forEach(([state, rows]) => {
      const d = el("details"); d.dataset.liveKey = "queue-" + state;
      d.append(el("summary", (states[state] || states.unknown) + " · " + rows.length));
      const list = el("p");
      rows.forEach(p => { list.append(link("pull/" + Number(p.number), "#" + p.number),
        " · " + (p.version ? "v" + p.version : tr("Unknown version", "対象版不明")) + "  "); });
      d.append(list); sec.append(d);
    });
    (context.gates || []).forEach(g => {
      const b = el("article", undefined, "flow-live-mini"), h = el("h3", "v" + g.version + " · ");
      h.append(link("issues/" + Number(g.tracker), "#" + g.tracker)); b.append(h);
      if (!g.verified) b.append(el("p", tr("Gate evidence requires review", "公開条件の根拠を再確認")));
      else {
        const groups = { open: [], closed: [], unknown: [] };
        (g.required || []).forEach(n => (groups[context.issues[n]?.state] || groups.unknown).push(n));
        b.append(distribution([[tr("Open", "未完了"), groups.open.length, "#c78135"],
          [tr("Closed", "終了"), groups.closed.length, "#2589bc"], [tr("Unknown", "不明"), groups.unknown.length, "#78929c"]],
          (g.required || []).length));
        const d = el("details"); d.dataset.liveKey = "gate-" + g.tracker;
        d.append(el("summary", tr("Required issues", "必須 Issue")));
        (g.required || []).forEach(n => d.append(link("issues/" + Number(n), "#" + n), " "));
        b.append(d, el("small", tr("Closed status alone does not verify acceptance.", "終了状態と受入証跡は別に確認します。")));
      }
      sec.append(b);
    });
    return sec;
  }
  function ciFailures(today) {
    const sec = section("recent-ci-failures", tr("Recent CI failures", "最近の CI 失敗"));
    const start = core.day(today, -7), counts = {}, failures = [];
    const runs = Object.values(context.runs).filter(r => r.created && dateLabel(r.created) >= start &&
      dateLabel(r.created) < today && r.status === "completed");
    const covered = runs.filter(r => r.facts && r.facts.failed_groups).length;
    sec.append(el("small", start + " – " + core.day(today, -1) + " UTC · " +
      tr("Runs with job data", "ジョブ取得済み実行") + " " + covered + "/" + runs.length));
    runs.forEach(r => {
      Object.entries(r.facts?.failed_groups || {}).forEach(([name, n]) => {
        counts[name] = (counts[name] || 0) + n;
        failures.push([r, name]);
      });
    });
    const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    const max = Math.max(1, ...entries.map(([, n]) => n));
    entries.forEach(([name, n]) => {
      const row = el("div", undefined, "flow-live-failure-row"), track = el("span", undefined, "flow-live-age-track");
      const bar = el("span"); bar.style.width = (100 * n / max) + "%"; track.append(bar);
      row.append(el("span", name), track, el("strong", String(n))); sec.append(row);
    });
    if (entries.length) sec.append(el("small", tr("Failed jobs; CI Success can reflect upstream failures.",
      "失敗ジョブ数。CI Success は上流の失敗を含む場合があります。")));
    if (failures.length) {
      const d = el("details"); d.dataset.liveKey = "failures";
      d.append(el("summary", tr("Affected runs", "該当実行")));
      [...new Set(failures.map(([r]) => r.id))].forEach(id => d.append(link("actions/runs/" + Number(id), "run " + id), " "));
      sec.append(d);
    } else sec.append(el("p", covered ? tr("No recorded failures in observed jobs", "取得済みジョブに失敗なし") :
      tr("Job data unavailable", "ジョブの観測なし")));
    return sec;
  }
  function quality(today) {
    const sec = section("ci-quality", tr("CI verification and resources", "CI 検証と資源"));
    const target = core.ciTarget(context.runs, core.day(today, -1), context.complete.runs &&
      !!context.through.runs && dateLabel(context.through.runs) >= today);
    const card = el("article", undefined, "flow-live-mini");
    card.append(el("h3", tr("Product PR · latest 20 runs", "製品 PR · 直近20実行")),
      el("strong", fmt(target.median, "min") + " · P90 " + fmt(target.p90, "min")),
      el("small", " / 25, 35 min · " + (target.verified ?
        (target.median <= 25 && target.p90 <= 35 ? tr("Within target", "目標内") : tr("Above target", "目標超過")) :
        tr("Unverified", "判定保留")) + " · " + target.success + "/" + target.n));
    const days = Array.from({ length: 30 }, (_, i) => core.day(today, i - 30));
    const values = days.map(d => core.ciTarget(context.runs, d, context.complete.runs &&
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
      el("span", tr("P90 · 35 min target", "P90 · 目標 35 分"), "flow-live-key-upper"),
      el("span", tr("Partial", "一部観測"), "flow-live-key-partial"));
    card.append(key);
    card.append(el("p", tr("Job time / run", "実行あたりのジョブ時間") + " · " + fmt(target.cost, "min") +
      " · n=" + target.cost_n), link("issues/232", "#232"));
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
      card.append(plot, el("strong", signed(a > 0 ? 100 * (a - b) / a : null, "%")),
        el("small", tr(" reduction · target ≥30%", " 削減 · 目標 30% 以上")));
      ["baseline", "candidate"].forEach(side => Object.values(pair[side]).forEach(v =>
        card.append(" ", link("actions/runs/" + Number(v.run_id), "run " + v.run_id))));
    } else card.append(el("small", tr("Matched configuration runs pending · target ≥30% reduction",
      "構成を対応させた実行は未計測 · 削減目標 30% 以上")));
    sec.append(card);
    const resource = streams.resources?.data || {};
    const productRuns = Object.values(context.runs).filter(r => r.event === "pull_request" && r.scope === "product")
      .sort((a, b) => b.created.localeCompare(a.created)).slice(0, 20);
    const artifact = resource.artifact_complete && productRuns.length === 20 && !target.unknown ? productRuns.map(r => {
      const item = resource.by_run?.[r.id];
      return item && item.sha !== r.sha ? null : (item?.bytes || 0);
    }) : [];
    const perRun = el("article", undefined, "flow-live-mini");
    perRun.append(el("h3", tr("Retained artifacts / product PR", "製品 PR あたりの保持中成果物")),
      el("strong", fmt(artifact.length === 20 && artifact.every(core.valid) ? core.median(artifact) : null, "B")),
      el("small", " · n=" + artifact.filter(core.valid).length + "/20"));
    sec.append(perRun);
    const history = resource.history || [];
    const grid = el("div", undefined, "flow-live-mini-grid");
    grid.append(spark(history, "cache_bytes", "B", tr("Repository Actions cache", "リポジトリ Actions キャッシュ")),
      spark(history, "artifact_bytes", "B", tr("Retained artifacts", "保持中の成果物")));
    sec.append(grid);
    return sec;
  }
  function heavyStarted(run) { return run.heavy_started || 0; }
  function routeScope(r) {
    return r.complete && r.scope_basis === "validated-workflow-domains" &&
      ["product", "process"].includes(r.scope) ? r.scope : "unknown";
  }
  function routeWindow(start, end) {
    const data = streams.routing?.data;
    if (!data?.complete || !data.through || end >= dateLabel(data.through)) return null;
    const rows = Object.values(data.runs || {}).filter(r => r.created && dateLabel(r.created) >= start &&
      dateLabel(r.created) <= end);
    const process = rows.filter(r => routeScope(r) === "process");
    return { n: process.length, heavy: process.filter(r => heavyStarted(r) > 0).length,
      missing: process.filter(r => (r.missing_required || []).length > 0).length,
      unknown: rows.filter(r => routeScope(r) === "unknown").length };
  }
  function routingPanel(today) {
    const sec = section("routing-impact", tr("CI scope for main updates", "main 更新時の CI 実行範囲"));
    sec.classList.add("flow-live-routing");
    const data = streams.routing?.data;
    if (!data?.runs || !data.through) {
      sec.append(el("p", tr("Route observations pending", "経路の計測待ち"))); return sec;
    }
    sec.append(el("small", tr("Did process-only changes start heavy product checks?",
      "工程だけの変更で、製品向けの重い検証が起動したか")));
    const days = Array.from({ length: 30 }, (_, i) => core.day(today, i - 30));
    const runs = Object.values(data.runs).filter(r => r.created && dateLabel(r.created) >= days[0] &&
      dateLabel(r.created) < today);
    const category = r => {
      const scope = routeScope(r);
      if (scope !== "process") return scope;
      if (!core.valid(r.heavy_started)) return "unknown";
      return r.heavy_started > 0 ? "heavy" : "process";
    };
    const categories = [
      ["product", tr("Product changes", "製品変更"), "#2589bc"],
      ["process", tr("Process only · no heavy jobs", "工程のみ・製品向け重いジョブなし"), "#659a75"],
      ["heavy", tr("Process only · heavy jobs", "工程のみ・製品向け重いジョブあり"), "#d06b77"],
      ["unknown", tr("Unverified scope", "範囲未検証"), "#78929c"]
    ];
    const daily = days.map(d => {
      const rows = runs.filter(r => dateLabel(r.created) === d);
      return { d, rows };
    });
    const max = Math.max(1, ...daily.map(r => r.rows.length));
    const chart = svg("svg", { viewBox: "0 0 460 136", role: "group",
      "aria-label": tr("Main updates by change and CI scope", "main 更新の変更範囲と CI 実行") });
    [0, max].forEach(n => {
      const y = 103 - 75 * n / max;
      chart.append(svg("path", { d: "M32 " + y + " H452", class: "flow-grid-line" }),
        svg("text", { x: 28, y: y + 3, "text-anchor": "end" }, String(n)));
    });
    daily.forEach((d, i) => {
      let y = 103;
      categories.forEach(([k, label, color]) => {
        const n = d.rows.filter(r => category(r) === k).length, h = 75 * n / max; y -= h;
        if (h) { const bar = svg("rect", { x: 35 + i * 14, y, width: 9, height: h, fill: color });
          bar.append(svg("title", {}, d.d + " · " + label + " " + n)); chart.append(bar); }
      });
    });
    [0, 14, 29].forEach(i => chart.append(svg("text", { x: 35 + i * 14, y: 131,
      "text-anchor": i === 29 ? "end" : "start" }, days[i].slice(5))));
    const markers = new Map();
    markerGroups("routing").forEach(g => {
      const i = days.indexOf(dateLabel(g.last));
      if (i >= 0) { if (!markers.has(i)) markers.set(i, []); markers.get(i).push(g); }
    });
    markers.forEach((groups, i) => {
      const items = groups.flatMap(g => g.events);
      const g = svg("g", { class: "flow-live-marker" +
        (items.every(e => e.target_basis === "candidate") ? " flow-live-candidate" : ""), role: "button", tabindex: "0",
        "data-live-focus": "marker-routing-" + items.map(e => e.number).join("-"),
        "aria-label": items.map(e => "#" + e.number + " " + e.title).join(", ") });
      g.append(svg("circle", { cx: 39 + i * 14, cy: 10, r: 7 }),
        svg("text", { x: 39 + i * 14, y: 13, "text-anchor": "middle" }, String(items.length)));
      const open = () => openGroups(groups, "routing", days[i]);
      g.addEventListener("click", open);
      g.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
      chart.append(g);
    });
    const counts = categories.map(([k, label, color]) => [label, runs.filter(r => category(r) === k).length, color]);
    const verified = runs.filter(r => category(r) !== "unknown").length;
    sec.append(el("small", tr("Last 30 complete UTC days", "完了済み UTC 30日間")));
    if (verified) {
      sec.append(chart, distribution(counts.filter(([, n]) => n > 0), runs.length));
    } else if (runs.length) {
      sec.append(el("p", tr("Verified scope", "変更範囲の検証済み") + " · 0/" + runs.length),
        el("small", tr("CI scope comparison pending", "CI 実行範囲の比較は保留")));
    } else {
      sec.append(el("small", tr("No main updates observed", "main 更新の観測なし")));
    }
    const current = Object.values(data.runs).filter(r => r.created && dateLabel(r.created) === today);
    if (current.length) {
      const parts = categories.map(([k, label]) => [label, current.filter(r => category(r) === k).length])
        .filter(([, n]) => n > 0).map(([label, n]) => label + " " + n);
      sec.append(el("p", tr("Today · provisional", "本日速報") + " · " + parts.join(" / ")));
    }
    if (!data.complete) sec.append(el("small", tr("Push inventory incomplete", "main 更新の取得不足")));
    const process = runs.filter(r => ["process", "heavy"].includes(category(r)));
    const missing = process.filter(r => (r.missing_required || []).length).length;
    if (process.length) sec.append(el("small", tr("Process updates missing required CI", "必須 CI の欠落がある工程更新") +
      " · " + missing + "/" + process.length));
    const sources = el("details"); sources.dataset.liveKey = "routing-sources";
    sources.append(el("summary", tr("Source runs", "実行元を確認")));
    [...current, ...runs].sort((a, b) => b.created.localeCompare(a.created)).slice(0, 30).forEach(r =>
      sources.append(link("actions/runs/" + Number(r.id), dateLabel(r.created) + " · " +
        (categories.find(([k]) => k === category(r))?.[1] || category(r))), " "));
    sec.append(sources);
    return sec;
  }
  function additional(today) {
    const sec = section("measurement-context", tr("Measurement context", "計測の内訳"));
    const lifecycle = streams.lifecycle?.data?.prs || {};
    const stageRows = [];
    Object.values(context.prs).filter(p => p.merged && dateLabel(p.merged) >= core.day(today, -30)).forEach(p => {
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
      stages.append(spark(daily, "merge", "h", tr("Ready to merge", "ready からマージ")),
        spark(daily, "review", "h", tr("Ready to first human review", "ready から初回の人手レビュー")));
      stage.append(stages);
      const d = el("details"); d.dataset.liveKey = "stage-source"; d.append(el("summary", "n=" + stageRows.length));
      stageRows.forEach(r => d.append(link("pull/" + r.number, "#" + r.number), " ")); stage.append(d);
    } else stage.append(el("small", tr("Explicit event evidence pending", "明示イベントの計測待ち")));
    sec.append(stage);
    const deps = streams.dependencies?.data?.history || [];
    const dep = deps.map(r => ({ ...r, at: r.date }));
    const depBox = el("article", undefined, "flow-live-mini"), dh = el("h3");
    dh.append(link("issues/236", "#236"), " · " + tr("Dependency changes", "依存関係の変化")); depBox.append(dh);
    const grid = el("div", undefined, "flow-live-mini-grid");
    [["packages", tr("Packages", "パッケージ")], ["exceptions", tr("Policy exceptions", "ポリシー例外")],
      ["duplicate_families", tr("Multiple-version families", "複数バージョンの family")]]
      .filter(([k]) => dep.some(r => core.valid(r[k]))).forEach(([k, title]) => grid.append(spark(dep, k, "", title)));
    if (grid.childElementCount) depBox.append(grid);
    const named = dep.filter(r => Array.isArray(r.duplicate_names)).sort((a, b) => a.at.localeCompare(b.at));
    if (named.length >= 2) {
      const a = new Set(named.at(-2).duplicate_names), b = new Set(named.at(-1).duplicate_names);
      const added = [...b].filter(n => !a.has(n)), removed = [...a].filter(n => !b.has(n));
      depBox.append(el("p", "+" + added.length + " / −" + removed.length + " · "),
        link("commit/" + named.at(-2).sha, dateLabel(named.at(-2).at)), " → ",
        link("commit/" + named.at(-1).sha, dateLabel(named.at(-1).at)));
      const d = el("details"); d.dataset.liveKey = "dependency-families";
      d.append(el("summary", tr("Changed families", "変化した family")),
        el("p", "+ " + (added.join(", ") || "—")), el("p", "− " + (removed.join(", ") || "—"))); depBox.append(d);
    } else depBox.append(el("small", tr("Family-level history pending", "family 単位の履歴を取得待ち")));
    sec.append(depBox);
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
          core.median(profile.runs.filter(r => r.mode === mode && r.variant === side).map(r => r[key])) / div));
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
        profileBox.append(chart, el("small", unit));
      });
      profileBox.append(link("commit/" + profile.source_sha, dateLabel(profile.recorded_at)),
        el("small", profile.runs.every(r => r.debug_ok) ? " · " + tr("Debug passed", "デバッグ成功") :
          " · " + tr("Debug unverified", "デバッグ未確認")));
    } else profileBox.append(el("p", tr("Paired trials pending", "対比較の計測待ち")));
    sec.append(profileBox);
    const sigBox = el("article", undefined, "flow-live-mini"), sh = el("h3");
    sh.append(link("issues/234", "#234"), " · " + tr("Build signatures", "ビルド署名")); sigBox.append(sh);
    if (signatures) {
      const duplicates = r => r.executions.length - new Set(r.executions.map(x => x.signature)).size;
      sigBox.append(el("strong", duplicates(signatures) + " / " + signatures.executions.length),
        el("small", " · " + tr("duplicate executions / all executions", "重複実行 / 全実行")));
      const history = local.filter(r => r.kind === "signatures").map(r => ({ at: r.recorded_at, duplicates: duplicates(r) }));
      sigBox.append(spark(history, "duplicates", "", tr("Duplicate executions", "重複実行")));
      sigBox.append(link("commit/" + signatures.source_sha, dateLabel(signatures.recorded_at)));
    } else sigBox.append(el("p", tr("Signature inventory pending", "署名台帳の計測待ち")));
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
      ownersBox.append(spark(byDay, "bytes", "B", tr("Observed target size", "計測済み target 容量")),
        el("small", tr("Target size does not measure duplicate executions.", "target 容量は重複実行の件数を示しません。")));
      sec.append(ownersBox);
    }
    sec.append(sigBox);
    const invBox = el("article", undefined, "flow-live-mini"), ih = el("h3");
    ih.append(link("issues/235", "#235"), " · " + tr("Managed inventory", "管理対象容量")); invBox.append(ih);
    if (inventory) {
      invBox.append(el("strong", fmt(inventory.managed_bytes, "B")),
        el("small", " · " + tr("Target 50 GiB", "目標 50 GiB")));
      const history = local.filter(r => r.kind === "inventory").map(r => ({ at: r.recorded_at, bytes: r.managed_bytes }));
      invBox.append(spark(history, "bytes", "B", tr("Managed bytes", "管理対象容量")),
        el("p", tr("Active", "使用中") + " " + fmt(inventory.active_bytes, "B") + " · " +
          tr("Unknown ownership", "所有不明") + " " + fmt(inventory.unknown_bytes, "B")));
      const phases = {};
      local.filter(r => r.kind === "inventory" && r.scope === inventory.scope && r.cycle === inventory.cycle)
        .sort((a, b) => a.recorded_at.localeCompare(b.recorded_at)).forEach(r => { phases[r.phase] = r; });
      if (phases.before && phases.after) invBox.append(el("p", fmt(phases.before.managed_bytes, "B") +
        " → " + fmt(phases.after.managed_bytes, "B")));
      invBox.append(link("commit/" + inventory.source_sha, dateLabel(inventory.recorded_at)));
    } else invBox.append(el("p", tr("Inventory measurement pending", "容量計測待ち")));
    sec.append(invBox);
    return sec;
  }
  function render(force = false) {
    const focused = body?.contains(document.activeElement) ? document.activeElement : null;
    const focusKey = focused?.dataset?.liveFocus;
    const sliceFocus = focused && ["data-slice-mode", "data-slice-metric", "data-slice-filter",
      "data-overview-version", "data-overview-label", "data-overview-dimension", "data-overview-value"]
      .find(name => focused.hasAttribute(name));
    const sliceValue = sliceFocus ? focused.getAttribute(sliceFocus) : null;
    if (!Object.keys(streams).length || !window.FlowSlices || !templates) return;
    if (dialog?.open) { redrawTimer = setTimeout(render, 1000); return; }
    const oldRoot = body.querySelector(".flow-slices"), state = oldRoot ? window.FlowSlices.state(oldRoot) : null;
    const open = new Set(Array.from(body.querySelectorAll("details[open][data-live-key]")).map(d => d.dataset.liveKey));
    if (oldRoot) window.FlowSlices.stop(oldRoot);
    const today = new Date().toISOString().slice(0, 10);
    context = core.join(streams, new Date().toISOString());
    context.period = period;
    body.replaceChildren();
    const top = section("process-outcomes", tr("Development process improvement", "開発プロセスの改善度"));
    top.firstElementChild.replaceWith(el("h1", top.firstElementChild.textContent));
    top.append(el("p", period === "daily" ? tr("Complete UTC days · previous day", "完了済み UTC 日 · 前日との比較") :
      tr("7 complete UTC days · change against previous 7 days", "完了済み UTC 7日間 · 前の7日間との比較"),
      "flow-outcome-period"));
    const periodSwitch = el("div", undefined, "flow-live-period-switch");
    [["rolling", tr("7 days", "7日")], ["daily", tr("Daily", "日次")]].forEach(([key, label]) => {
      const b = button(label, () => { period = key; queueRender(true); }); b.dataset.liveFocus = "period-" + key;
      b.setAttribute("aria-pressed", String(period === key)); periodSwitch.append(b);
    });
    top.append(periodSwitch);
    const filterPanel = el("details", undefined, "flow-live-filters");
    filterPanel.dataset.liveKey = "filters"; filterPanel.append(el("summary", tr("Filter", "対象を絞る")));
    filterPanel.append(templates.filters.cloneNode(true)); top.append(filterPanel);
    const grid = el("div", undefined, "flow-outcome-grid flow-outcome-overview");
    const missing = [];
    Object.keys(metrics).forEach(kind => {
      const card = drawMetric(kind, today);
      if (card) grid.append(card); else missing.push(metrics[kind]());
    });
    top.append(grid);
    if (missing.length) top.append(el("small", tr("No observations", "未計測") + " · " + missing.join(" / ")));
    body.append(top);
    const filtered = templates.filtered.cloneNode(true); body.append(filtered);
    const root = templates.slices.cloneNode(true); body.append(root);
    window.FlowSlices.mount(root, context, state);
    body.append(routingPanel(today), workQueue(), ciFailures(today), quality(today), additional(today));
    const history = section("history-and-comparisons", tr("History and sources", "履歴と元データ"));
    history.append(el("p", tr("Published historical charts remain available below.", "公開時点の履歴グラフは下に残しています。")));
    body.append(history);
    body.querySelectorAll("details[data-live-key]").forEach(d => { d.open = open.has(d.dataset.liveKey); });
    if (!active) {
      active = true;
      fallback.querySelectorAll("[id]").forEach(n => { if (document.getElementById(n.id) !== n) n.removeAttribute("id"); });
      const archive = el("details", undefined, "flow-live-archive");
      archive.append(el("summary", tr("Site publication snapshot", "サイト公開時点の詳細グラフ")));
      fallback.before(archive); archive.append(fallback); fallback.hidden = false;
      host.hidden = false;
    }
    if (focusKey) body.querySelector('[data-live-focus="' + CSS.escape(focusKey) + '"]')?.focus({ preventScroll: true });
    else if (sliceFocus) body.querySelector("[" + sliceFocus + (sliceValue ? '="' + CSS.escape(sliceValue) + '"' : "") + "]")
      ?.focus({ preventScroll: true });
    updateStatus();
  }
  function updateStatus() {
    if (!status) return;
    status.querySelector("summary").textContent = active ? tr("Data freshness", "データ更新状況") :
      tr("Published snapshot · live data pending", "公開時点の表示 · 最新データ取得待ち");
    status.querySelector("button").textContent = tr("Refresh", "再取得");
    const lines = status.querySelector("[data-live-status]"); lines.replaceChildren();
    Object.keys(intervals).forEach(name => {
      const e = streams[name], age = e?.last_success_at ? Date.now() - Date.parse(e.last_success_at) : Infinity;
      const state = failures[name] || e?.status === "error" ? tr("Fetch failed", "取得失敗") :
        e?.status === "partial" ? tr("Partial", "一部取得") :
        age > intervals[name] * 3 * 60000 ? tr("Stale", "更新待ち") :
        e ? tr("Current", "更新済み") : tr("Waiting", "待機中");
      const item = el("span", name + " · " + state + " · " + ((e?.last_success_at || e?.attempted_at)?.replace("T", " ").slice(0, 16) || "—") + " UTC");
      lines.append(item);
    });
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
      const response = await fetch(source + name + ".json?t=" + Math.floor(Date.now() / 60000),
        { cache: "no-cache", credentials: "omit", signal: abort.signal });
      if (!response.ok) throw Error("HTTP " + response.status);
      const data = await response.json();
      if (!core.envelope(data, name)) throw Error("Invalid stream");
      const changed = JSON.stringify(streams[name]) !== JSON.stringify(data);
      streams[name] = data; failures[name] = 0;
      if (changed) queueRender();
    } catch (_) { failures[name] = Math.min((failures[name] || 0) + 1, 4); }
    finally {
      clearTimeout(timeout); pending.delete(name); updateStatus();
      const delay = Math.min(intervals[name] * 60000, failures[name] ? 60000 * 2 ** failures[name] : Infinity);
      timers[name] = setTimeout(() => fetchStream(name), delay);
    }
  }
  function refresh() { Object.keys(intervals).forEach(fetchStream); }
  function start() {
    if (!core || !window.FlowSlices) return;
    host = document.getElementById("flow-live"); fallback = document.getElementById("flow-static");
    if (!host || !fallback) return;
    const slicesRoot = fallback.querySelector(".flow-slices");
    const filters = fallback.querySelector(".flow-overview-filters"), filtered = fallback.querySelector(".flow-overview-filtered");
    if (!slicesRoot || !filters || !filtered || !slicesRoot.querySelector(".flow-slice-data")) return;
    templates = { slices: slicesRoot.cloneNode(true), filters: filters.cloneNode(true), filtered: filtered.cloneNode(true) };
    status = el("details", undefined, "flow-live-status");
    status.append(el("summary", tr("Data freshness", "データ更新状況")), button(tr("Refresh", "再取得"), refresh));
    host.hidden = false;
    const list = el("div"); list.dataset.liveStatus = ""; status.append(list);
    body = el("div", undefined, "flow-live-body"); host.append(status, body);
    dialog = el("dialog", undefined, "flow-live-dialog"); host.append(dialog);
    document.addEventListener("flowlanguagechange", () => { if (active) queueRender(); updateStatus(); });
    document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
    updateStatus(); refresh();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
