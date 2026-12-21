// Compare source-linked cohorts without conflating version, label and time.
(function () {
  "use strict";
  const ns = "http://www.w3.org/2000/svg";
  const words = {
    merge: ["PR merge time", "PR マージ時間"], effort: ["CI job-hours / run", "CI ジョブ時間 / 実行"],
    wait: ["Build job start delay · estimate", "Build ジョブ開始遅延（推計）"], failure: ["CI failure rate", "CI 失敗率"],
    currentSummary: ["Current values", "現在値の要約"], pending: ["Pending", "判定保留"], better: ["Improved", "改善"], worse: ["Worse", "悪化"],
    unchanged: ["Unchanged", "変化なし"], previous: ["Previous period", "前期間"],
    noComparison: ["No comparison evidence", "比較根拠なし"],
    notApplicable: ["Not applicable", "対象外"], product: ["Product", "製品"], process: ["Process", "工程"],
    all: ["Overall", "全体"], unknown: ["Unknown", "不明"], conflict: ["Conflicting versions", "版競合"],
    none: ["Unlabelled issue", "無ラベル"], unlinked: ["No linked issue", "関連 Issue 未特定"],
    missingPR: ["No matching PR", "PR 未特定"], ambiguousPR: ["Multiple matching PRs", "PR 候補複数"],
    partialLink: ["Incomplete issue link", "Issue 帰属の取得不足"],
    backlog: ["Open issues by target version", "未完了 Issue の対象版別内訳"],
    open: ["Open issues", "未完了 Issue"],
    labels: ["Issue labels", "Issue ラベル"], version: ["Target version", "対象版"],
    event: ["CI event", "CI イベント"], scope: ["Change scope", "変更範囲"], base: ["PR base", "PR の対象ブランチ"],
    conclusion: ["CI conclusion", "CI 終了状態"],
    noneFilter: ["All", "すべて"], measured: ["Measured / eligible", "計測 / 対象"],
    days: ["7-day pooled values · UTC", "7日プール集計 · UTC"], daily: ["Daily · UTC", "日次 · UTC"],
    conditions: ["Condition", "条件"], p90: ["P90", "P90"], median: ["Median", "中央値"],
    pr: ["Merged PRs", "マージ PR"], runs: ["CI runs", "CI 実行"], builds: ["Allocated builds", "割当済み Build"],
    byVersion: ["By version", "対象版別"], byLabel: ["By issue label", "Issue 分類別"],
    byCondition: ["By CI condition", "工程・CI 条件別"], groups: ["groups", "件のグループ"],
    helpAll: ["One series for everything; nothing is split.", "分けずに、全体を1本で見ます"],
    helpVersion: ["Overall plus up to four versions with measurements, side by side.",
      "全体と、実測のある対象版を最大4つ並べます"],
    helpLabel: ["Latest value per issue label; pick a label to see its trend.",
      "Issue 分類ごとの最新値を並べ、選んだ分類の推移を見ます"],
    helpCondition: ["One series per CI condition with measurements.",
      "工程・CI の条件ごとに、実測のある条件を並べます"]
  };
  const modeWord = { all: "all", version: "byVersion", label: "byLabel", condition: "byCondition" };
  const modeHelp = { all: "helpAll", version: "helpVersion", label: "helpLabel", condition: "helpCondition" };
  function t(key) {
    const a = words[key] || [key, key];
    return a[document.documentElement.lang === "ja" ? 1 : 0];
  }
  function el(tag, text, cls) {
    const n = document.createElement(tag);
    if (text !== undefined) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  }
  function svg(tag, attrs, text) {
    const n = document.createElementNS(ns, tag);
    Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, String(v)));
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function median(a) {
    if (!a.length) return null;
    const b = a.slice().sort((x, y) => x - y), i = Math.floor(b.length / 2);
    return b.length % 2 ? b[i] : (b[i - 1] + b[i]) / 2;
  }
  function p90(a) {
    return a.length ? a.slice().sort((x, y) => x - y)[Math.ceil(a.length * .9) - 1] : null;
  }
  function isoDay(d, offset) {
    const n = new Date(d + "T00:00:00Z");
    n.setUTCDate(n.getUTCDate() + offset);
    return n.toISOString().slice(0, 10);
  }
  function fmt(v, unit) {
    if (v === null || !Number.isFinite(v)) return "—";
    return new Intl.NumberFormat(document.documentElement.lang || "en", { maximumFractionDigits: 1 }).format(v) +
      (unit === "%" ? "%" : " " + unit);
  }
  function version(r) { return r.version || (r.version_status === "conflict" ? "conflict" : "unknown"); }
  function tag(r, name) {
    const labels = r.issue_labels || [];
    const status = r.link_status || (r.linked_complete ? "linked" : (r.links || []).length ? "partial" : "unlinked");
    return ["missingPR", "ambiguousPR"].includes(name) ? status === name : name === "unlinked" ? status === "unlinked" : name === "partialLink" ? status === "partial" :
      name === "none" ? status === "linked" && !labels.length :
      labels.includes(name);
  }
  function options(select, values, selected, label) {
    select.replaceChildren();
    values.forEach(v => {
      const o = el("option", label ? label(v) : (words[v] ? t(v) : v));
      o.value = v; select.append(o);
    });
    select.value = values.includes(selected) ? selected : values[0];
  }
  function plot(rows, unit, maximum, label) {
    const w = 420, h = 150, left = 48, right = 408, top = 14, bottom = 120;
    const s = svg("svg", { viewBox: "0 0 " + w + " " + h, role: "img", "aria-label": label });
    const x = i => left + (right - left) * i / Math.max(1, rows.length - 1);
    const y = v => bottom - (bottom - top) * v / Math.max(1, maximum);
    [0, maximum / 2, maximum].forEach(v => {
      s.append(svg("path", { d: "M" + left + " " + y(v) + " H" + right, class: "slice-gridline" }));
      s.append(svg("text", { x: left - 5, y: y(v) + 4, "text-anchor": "end" }, Number(v.toFixed(1))));
    });
    [0, Math.floor(rows.length / 2), rows.length - 1].forEach(i => {
      if (rows[i]) s.append(svg("text", { x: x(i), y: 144, "text-anchor": i === 0 ? "start" : i === rows.length - 1 ? "end" : "middle" }, rows[i].date.slice(5)));
    });
    ["value"].forEach(field => {
      let points = [];
      function flush() {
        if (points.length > 1) s.append(svg("polyline", { points: points.join(" "), class: "slice-" + field }));
        points = [];
      }
      rows.forEach((r, i) => {
        if (r[field] === null) { flush(); return; }
        points.push(x(i) + "," + y(r[field]));
        if (field === "value") {
          const p = svg("circle", { cx: x(i), cy: y(r[field]), r: 2.3, class: "slice-point" });
          p.append(svg("title", {}, r.date + " · " + fmt(r[field], unit) + " · n=" + r.n));
          s.append(p);
        }
      });
      flush();
    });
    return s;
  }
  function init(root, saved) {
    const lifetime = new AbortController();
    root._flowLifetime = lifetime;
    const container = root.closest('.flow-live-body') || document;
    const data = JSON.parse(root.querySelector(".flow-slice-data").textContent);
    const stamp = root.querySelector(".flow-slice-stamp");
    if (stamp) stamp.hidden = true;
    const controls = root.querySelector(".flow-slice-controls"), target = root.querySelector(".flow-slice-result");
    const metric = root.querySelector("[data-slice-metric]"), filter = root.querySelector("[data-slice-filter]");
    const wrap = root.querySelector("[data-slice-filter-wrap]");
    const buttons = Array.from(root.querySelectorAll("[data-slice-mode]"));
    const modeHelpNode = root.querySelector("[data-slice-mode-help]"), summaryNode = root.querySelector("[data-slice-summary]");
    const prs = Object.values(data.prs || {}), issues = Object.values(data.issues || {}), runs = Object.values(data.runs || {});
    const end = data.observed_at.slice(0, 10), dates = Array.from({ length: 30 }, (_, i) => isoDay(end, i - 30));
    const periodLabel = () => t(data.period === "daily" ? "daily" : "days");
    const versions = Array.from(new Set(issues.map(version).concat(prs.map(version)))).sort((a, b) => {
      if (a === "unknown" || a === "conflict") return 1;
      if (b === "unknown" || b === "conflict") return -1;
      return b.localeCompare(a, undefined, { numeric: true });
    });
    const labels = Array.from(new Set(issues.flatMap(r => r.labels || []))).sort().concat(["none", "unlinked", "partialLink",
      ...["missingPR", "ambiguousPR"].filter(key => runs.some(r => r.link_status === key))]);
    let mode = saved?.mode || "version", selected = saved?.selected || "all",
      condition = saved?.condition || "event", focus = saved?.focus || null;
    options(metric, ["merge", "effort", "wait", "failure"], saved?.metric || "merge");
    function dimensionValue(r, key) {
      if (key === "version") return version(r);
      if ((key === "scope" || key === "base") && r.event && r.event !== "pull_request") return "notApplicable";
      if (key === "conclusion" && r.status !== "completed") return r.status || "unknown";
      return r[key] || "unknown";
    }
    function matches(r, group) {
      if (group.version && group.version !== "all" && version(r) !== group.version) return false;
      if (group.label && group.label !== "all" && !tag(r, group.label)) return false;
      if (group.condition && group.condition !== "all" && dimensionValue(r, group.dimension) !== group.condition) return false;
      return true;
    }
    function series(group, kind) {
      return dates.map((date, i) => {
        const start = isoDay(date, data.period === "daily" ? 0 : -6);
        const through = data.through?.[kind === "merge" ? "prs" : "runs"];
        if (!through || date >= through.slice(0, 10))
          return { date, value: null, upper: null, n: 0, reason: "missingThrough" };
        let a = [], total = 0, amount = 0, eligible = 0, incomplete = false;
        if (data.sourceFailed?.[kind === "merge" ? "prs" : "runs"]) incomplete = true;
        if (kind === "merge") {
          prs.filter(r => r.merged && r.merged.slice(0, 10) >= start && r.merged.slice(0, 10) <= date && matches(r, group))
            .forEach(r => {
              eligible++;
              const ms = Date.parse(r.merged) - Date.parse(r.created);
              if (Number.isFinite(ms) && ms >= 0) a.push(ms / 3600000); else incomplete = true;
            });
          if (!data.complete.prs) incomplete = true;
        } else {
          runs.filter(r => r.created && r.created.slice(0, 10) >= start && r.created.slice(0, 10) <= date && matches(r, group))
            .forEach(r => {
              eligible++;
              if (r.status !== "completed") { incomplete = true; return; }
              if (kind === "failure") {
                if (["success", "failure", "timed_out", "startup_failure"].includes(r.conclusion)) {
                  total++; if (r.conclusion !== "success") amount++;
                } else if (!["cancelled", "skipped", "neutral", "action_required", "stale"].includes(r.conclusion)) incomplete = true;
              } else if (!r.facts) incomplete = true;
              else if (kind === "effort") {
                if (typeof r.facts.job_minutes !== "number" || !Number.isFinite(r.facts.job_minutes) || r.facts.job_minutes < 0)
                  incomplete = true;
                else { total++; amount += r.facts.job_minutes / 60; }
              }
              else {
                if (!Array.isArray(r.facts.wait)) { incomplete = true; return; }
                a.push(...r.facts.wait);
                if (r.facts.wait_unknown !== 0 || !r.facts.wait.every(window.FlowLiveCore.valid)) incomplete = true;
              }
            });
          if (!data.complete.runs) incomplete = true;
        }
        if (group.label && group.label !== "all" && !data.complete.issues) incomplete = true;
        if (incomplete) return { date, value: null, upper: null, n: a.length || total, eligible, incomplete: true,
          reason: !(kind === "merge" ? data.complete.prs : data.complete.runs) ? "partial" : "missingFacts" };
        return { date, value: kind === "effort" ? (total ? amount / total : null) :
          kind === "failure" ? (total ? 100 * amount / total : null) : median(a),
          upper: (kind === "merge" || kind === "wait") ? p90(a) : null, n: a.length || total, eligible };
      });
    }
    function facet(name, group, rows, max, unit, kind) {
      const card = el("article", undefined, "flow-slice-facet");
      card.append(el("h3", name + " · " + unit + " / " + periodLabel()));
      const latest = rows[rows.length - 1];
      const windowSize = data.period === "daily" ? 1 : 7;
      const previous = rows.at(-1 - windowSize);
      const value = latest.value, baseline = previous?.value ?? null;
      card.append(el("strong", fmt(value, unit), "flow-slice-value"));
      const comparable = value !== null && baseline !== null && baseline > 0;
      const delta = comparable ? 100 * (baseline - value) / baseline : null;
      const verdict = delta === null ? t("pending") : delta > 0 ? t("better") : delta < 0 ? t("worse") : t("unchanged");
      card.append(el("p", verdict + " · " + (delta === null ? t("noComparison") : Math.abs(delta).toFixed(1) + "%"),
        "flow-slice-verdict"), el("small", t("previous") + " " + fmt(baseline, unit) + " · n=" + (latest.n ?? "—")));
      if (latest.upper !== null) card.append(el("small", " · " + t("p90") + " " + fmt(latest.upper, unit)));
      if (rows.some(r => r.value !== null)) {
        card.append(plot(rows, unit, max, name + " · " + periodLabel()));

      }
      else card.append(el("span", "—"));
      return card;
    }
    const slicePalette = ["#3085bc", "#d08a32", "#659a75", "#aa70b6", "#bd6671", "#778899"];
    function overlayPlot(list, unit, maximum, label) {
      const rows = list[0][2], w = 420, h = 150, left = 48, right = 408, top = 14, bottom = 120;
      const s = svg("svg", { viewBox: "0 0 " + w + " " + h, role: "img", "aria-label": label });
      const x = i => left + (right - left) * i / Math.max(1, rows.length - 1);
      const y = v => bottom - (bottom - top) * v / Math.max(1, maximum);
      [0, maximum / 2, maximum].forEach(v => {
        s.append(svg("path", { d: "M" + left + " " + y(v) + " H" + right, class: "slice-gridline" }));
        s.append(svg("text", { x: left - 5, y: y(v) + 4, "text-anchor": "end" }, Number(v.toFixed(1))));
      });
      [0, Math.floor(rows.length / 2), rows.length - 1].forEach(i => {
        if (rows[i]) s.append(svg("text", { x: x(i), y: 144, "text-anchor": i === 0 ? "start" : i === rows.length - 1 ? "end" : "middle" }, rows[i].date.slice(5)));
      });
      list.forEach(([name, , series], index) => {
        const color = slicePalette[index % slicePalette.length], shown = words[name] ? t(name) : name;
        ["value"].forEach(field => {
          let points = [];
          function flush() {
            if (points.length > 1) s.append(svg("polyline", { points: points.join(" "),
              class: "slice-overlay-line", stroke: color, "stroke-dasharray": field === "upper" ? "4 3" : "none", opacity: field === "upper" ? ".55" : "1" }));
            points = [];
          }
          series.forEach((r, i) => {
            if (r[field] === null) { flush(); return; }
            points.push(x(i) + "," + y(r[field]));
            if (field === "value") {
              const p = svg("circle", { cx: x(i), cy: y(r[field]), r: 2.3, fill: color });
              p.append(svg("title", {}, shown + " · " + r.date + " · " + fmt(r[field], unit) + " · n=" + r.n));
              s.append(p);
            }
          });
          flush();
        });
      });
      return s;
    }
    function overlayCard(list, unit, kind) {
      const card = el("article", undefined, "flow-slice-facet flow-slice-overlay");
      card.append(el("h3", t(kind) + " · " + t(modeWord[mode])));
      const legend = el("aside", undefined, "flow-slice-overlay-legend");
      legend.append(el("strong", t("currentSummary"), "flow-slice-summary-title"));
      list.forEach(([name, , series], index) => {
        const latest = series.slice().reverse().find(r => r.value !== null);
        const item = el("span", undefined, "flow-slice-overlay-item");
        item.style.setProperty("--slice-color", slicePalette[index % slicePalette.length]);
        item.append(el("span", words[name] ? t(name) : name),
          el("strong", latest ? fmt(latest.value, unit) + " · n=" + latest.n : "—"));
        if (latest?.upper != null) item.append(el("small", "· " + t("p90") + " " + fmt(latest.upper, unit)));
        const indexLatest = series.findLastIndex(r => r.value !== null);
        const prior = series[indexLatest - (data.period === "daily" ? 1 : 7)]?.value ?? null;
        const change = latest && prior > 0 ? 100 * (prior - latest.value) / prior : null;
        item.append(el("small", t("previous") + " " + fmt(prior, unit) + " · " +
          (change === null ? t("noComparison") + " · " + t("pending") : change > 0 ? t("better") : change < 0 ? t("worse") : t("unchanged"))));
        legend.append(item);
      });
      card.append(legend);
      const maximum = Math.max(1, ...list.flatMap(([, , r]) => r.flatMap(p => [p.value || 0, 0])));
      card.append(overlayPlot(list, unit, maximum, t(kind) + " · " + t(modeWord[mode])));

      return card;
    }
    function overview() {
      const controls = container.querySelector(".flow-overview-filters");
      const filtered = container.querySelector(".flow-overview-filtered");
      const original = container.querySelector(".flow-outcome-overview");
      if (!controls || !filtered || !original) return;
      const v = controls.querySelector("[data-overview-version]"), l = controls.querySelector("[data-overview-label]");
      const d = controls.querySelector("[data-overview-dimension]"), c = controls.querySelector("[data-overview-value]");
      options(v, ["all", ...versions], saved?.overview?.v || "all"); options(l, ["all", ...labels], saved?.overview?.l || "all");
      options(d, ["all", "event", "scope", "base"], saved?.overview?.d || "all"); c.value = saved?.overview?.c || c.value;
      function redraw() {
        controls.querySelector("[data-overview-value-wrap]").hidden = d.value === "all";
        if (d.value !== "all") {
          const vals = Array.from(new Set(runs.map(r => dimensionValue(r, d.value)))).sort();
          options(c, vals, c.value);
        }
        const active = v.value !== "all" || l.value !== "all" || d.value !== "all";
        original.hidden = active; filtered.hidden = !active;
        filtered.replaceChildren();
        if (!active) return;
        const group = { version: v.value, label: l.value };
        if (d.value !== "all") { group.dimension = d.value; group.condition = c.value; }
        const grid = el("div", undefined, "flow-slice-grid");
        [["merge", "h"], ["effort", "h/run"], ["wait", "min"], ["failure", "%"]].forEach(([kind, unit]) => {
          if (kind === "merge" && (["event", "scope"].includes(group.dimension) || group.condition === "notApplicable")) return;
          const rows = series(group, kind);
          const max = Math.max(1, ...rows.flatMap(r => [r.value || 0, r.upper || 0]));
          grid.append(facet(t(kind), group, rows, max, unit, kind));
        });
        filtered.append(grid);
      }
      [v, l, d, c].forEach(n => n.addEventListener("change", redraw));
      controls.hidden = false; redraw();
      document.addEventListener("flowlanguagechange", () => {
        options(v, ["all", ...versions], v.value); options(l, ["all", ...labels], l.value);
        options(d, ["all", "event", "scope", "base"], d.value); redraw();
      }, { signal: lifetime.signal });
      root._flowOverview = () => ({ v: v.value, l: l.value, d: d.value, c: c.value });
    }
    function labelComparison(items, unit) {
      const section = el("div", undefined, "flow-slice-dots");
      section.append(el("h3", t("labels")));
      const max = Math.max(1, ...items.flatMap(([, rows]) => {
        const r = rows[rows.length - 1]; return [r.value || 0, r.upper || 0];
      }));
      items.forEach(([name, rows]) => {
        const r = rows[rows.length - 1], row = el("button", undefined, "flow-slice-dot-row");
        row.type = "button";
        row.append(el("span", words[name] ? t(name) : name));
        const s = svg("svg", { viewBox: "0 0 220 24", "aria-hidden": "true" });
        s.append(svg("path", { d: "M5 12 H215", class: "slice-gridline" }));
        if (r.value !== null) {
          const x = v => 5 + 210 * v / max;
          if (r.upper !== null) {
            s.append(svg("path", { d: "M" + x(r.value) + " 12 H" + x(r.upper), class: "slice-upper" }));
            s.append(svg("circle", { cx: x(r.upper), cy: 12, r: 3, class: "slice-upper-dot" }));
          }
          s.append(svg("circle", { cx: x(r.value), cy: 12, r: 4, class: "slice-point" }));
        }
        row.append(s, el("span", fmt(r.value, unit) + (r.upper === null ? "" : " · P90 " + fmt(r.upper, unit)) + " · n=" + r.n));
        row.addEventListener("click", () => { focus = name; update(); });
        section.append(row);
      });
      return section;
    }
    function composition(group, dimension, source) {
      const merged = source === prs, key = merged ? "prs" : "runs";
      if (!data.complete[key] || !data.through[key] || dates.at(-1) >= data.through[key].slice(0, 10)) return null;
      const dateOf = r => (merged ? r.merged : r.created)?.slice(0, 10);
      const relevant = source.filter(r => dateOf(r) >= dates[0] && dateOf(r) < end && matches(r, group));
      if (!relevant.length) return null;
      const section = el("div", undefined, "flow-slice-composition");
      section.append(el("h3", t(dimension) + " · " + t(merged ? "pr" : "runs") + " · " + t("daily")));
      const category = r => dimensionValue(r, dimension);
      const values = Array.from(new Set(relevant.map(category))).sort();
      const counts = dates.map(d => values.map(v => relevant.filter(r => dateOf(r) === d && category(r) === v).length));
      const max = Math.max(1, ...counts.map(a => a.reduce((x, y) => x + y, 0)));
      const chart = svg("svg", { viewBox: "0 0 420 150", role: "img", "aria-label": t(dimension) });
      const palette = ["#3085bc", "#d08a32", "#659a75", "#aa70b6", "#bd6671", "#778899"];
      const color = i => palette[i] || "hsl(" + (i * 137.5 % 360) + " 48% 46%)";
      counts.forEach((a, i) => {
        let y = 128;
        a.forEach((n, j) => {
          const h = 108 * n / max; y -= h;
          if (n) { const bar = svg("rect", { x: 32 + i * 12, y, width: 9, height: h, fill: color(j) });
            bar.append(svg("title", {}, dates[i] + " · " + (words[values[j]] ? t(values[j]) : values[j]) + " · " + n)); chart.append(bar); }
        });
      });
      [0, 14, 29].forEach(i => chart.append(svg("text", { x: 32 + i * 12, y: 144, "text-anchor": i === 29 ? "end" : "start" }, dates[i].slice(5))));
      chart.append(svg("text", { x: 27, y: 16, "text-anchor": "end" }, String(max)));
      const summary = el("aside", undefined, "flow-slice-composition-summary");
      const last = counts.at(-1);
      summary.append(el("strong", t("currentSummary") + " · " + dates.at(-1)));
      values.forEach((v, i) => summary.append(el("p", (words[v] ? t(v) : v) + " · " + last[i] +
        " · " + t("previous") + " " + (counts.at(-2)?.[i] ?? "—") + " · " + t("pending"))));
      section.append(summary);
      const legend = el("div", undefined, "flow-slice-composition-legend");
      values.forEach((v, i) => { const item = el("span", t(v)); item.style.setProperty("--slice-color", color(i)); legend.append(item); });
      section.append(chart, legend); return section;
    }
    function sources(group, kind) {
      const end = dates[dates.length - 1], start = isoDay(end, data.period === "daily" ? 0 : -6);
      const records = (kind === "merge" ? prs : runs).filter(r => {
        const d = kind === "merge" ? r.merged : r.created;
        return d && d.slice(0, 10) >= start && d.slice(0, 10) <= end && matches(r, group);
      });
      return window.FlowDetails.action(kind === "merge" ? "prs" : "ci", {
        ...group, from: start, to: end, merged: kind === "merge" ? "1" : ""
      }, t(kind === "merge" ? "pr" : "runs") + " · " + records.length);
    }
    function update() {
      root._flowState = { mode, selected, condition, focus, metric: metric.value };
      buttons.forEach(b => b.setAttribute("aria-checked", String(b.dataset.sliceMode === mode)));
      if (modeHelpNode) modeHelpNode.textContent = t(modeHelp[mode]);
      wrap.hidden = mode === "all";
      const kind = metric.value, unit = ({ merge: "h", effort: "h/run", wait: "min", failure: "%" })[kind];
      if (mode === "version" || mode === "label") {
        const available = versions.filter(v => series({ version: v }, kind).some(row => row.value !== null));
        if (selected !== "all" && !available.includes(selected)) selected = "all";
        options(filter, ["all"].concat(available), selected);
      }
      if (mode === "condition") {
        const dimensions = metric.value === "merge" ? ["base"] : ["event", "scope", "base"];
        if (!dimensions.includes(condition)) condition = dimensions[0];
        options(filter, dimensions, condition);
      }
      let groups;
      if (mode === "version") {
        const ranked = versions.filter(v => v !== "unknown" && v !== "conflict");
        const observed = ranked.filter(v => series({ version: v }, kind).at(-1).value !== null);
        groups = selected === "all" ? [["all", {}]].concat(observed.slice(0, 4).map(v => [v, { version: v }])) :
          [[selected, { version: selected }]];
      } else if (mode === "label") {
        const versionFilter = selected === "all" ? {} : { version: selected };
        const chosen = focus ? [focus] : labels;
        groups = chosen.map(l => [l, Object.assign({ label: l }, versionFilter)]);
      } else if (mode === "condition") {
        const source = kind === "merge" ? prs : runs;
        const vals = Array.from(new Set(source.map(r => dimensionValue(r, condition)))).sort();
        groups = vals.map(v => [v, { dimension: condition, condition: v }])
          .map(([v, group]) => [v, group, series(group, kind)])
          .filter(([, , rows]) => rows.some(row => row.value !== null))
          .sort((a, b) => Math.max(...b[2].map(r => r.n)) - Math.max(...a[2].map(r => r.n)));
        const available = groups.map(([v]) => v);
        if (focus && !available.includes(focus)) focus = null;
        groups = groups.filter(([v], i) => focus ? v === focus : i < 4).map(([v, group]) => [v, group]);
        target.replaceChildren();
        const label = el("label", t(condition) + " "), select = el("select");
        options(select, ["all", ...available], focus || "all");
        select.addEventListener("change", () => { focus = select.value === "all" ? null : select.value; update(); });
        label.append(select); target.append(label);
      } else groups = [["all", {}]];
      const seriesList = groups.map(([name, group]) => [name, group, series(group, kind)]);
      if (summaryNode) {
        const names = seriesList.map(([name]) => words[name] ? t(name) : name);
        summaryNode.textContent = t(modeWord[mode]) + " · " + t(kind) + " · " +
          (names.length <= 5 ? names.join(", ") : names.length + " " + t("groups"));
      }
      const max = Math.max(1, ...seriesList.flatMap(([, , r]) => r.flatMap(p => [p.value || 0, 0])));
      if (mode !== "condition") target.replaceChildren();
      if (mode === "label") {
        const label = el("label", t("labels") + " "), select = el("select");
        options(select, ["all", ...labels], focus || "all");
        select.addEventListener("change", () => { focus = select.value === "all" ? null : select.value; update(); });
        label.append(select); target.append(label);
        if (!focus) {
          const measured = seriesList.map(([n, , r]) => [n, r])
            .filter(([, r]) => r.at(-1).value !== null)
            .sort((a, b) => b[1].at(-1).n - a[1].at(-1).n);
          if (measured.length) target.append(labelComparison(measured.slice(0, 8), unit));
        }
      }
      const grid = el("div", undefined, "flow-slice-grid");
      const drawn = seriesList.filter(([, , r]) => r.some(p => p.value !== null));
      const overlay = (mode === "version" && selected === "all" || mode === "condition" && !focus) && drawn.length > 1;
      if (overlay) grid.append(overlayCard(drawn, unit, kind));
      (overlay || mode === "label" && !focus ? [] : seriesList).forEach(([name, group, rows]) => {
        const card = facet(words[name] ? t(name) : name, group, rows, max, unit, kind);
        if (mode === "label" && !focus) {
          const b = el("button", t("labels") + " · " + (words[name] ? t(name) : name)); b.type = "button";
          b.addEventListener("click", () => { focus = name; update(); }); card.append(b);
        }
        grid.append(card);
      });
      if (mode === "version" && selected === "all") {
        const mix = composition({}, "version", kind === "merge" ? prs : runs);
        if (mix) grid.append(mix);
      }
      target.append(grid);
      if (mode === "condition" && condition !== "base") {
        const chart = composition({}, condition, kind === "merge" ? prs : runs);
        if (chart) target.append(chart);
      }
      if (kind === "failure") {
        const chart = composition(mode === "version" && selected !== "all" ? { version: selected } :
          mode === "label" ? { label: focus, version: selected } :
          mode === "condition" && focus ? { dimension: condition, condition: focus } : {}, "conclusion", runs);
        if (chart) target.append(chart);
      }
      if (mode === "version" && selected !== "all") target.append(sources({ version: selected }, kind));
      if (mode === "label" && focus) target.append(sources({ version: selected, label: focus }, kind));
      if (mode === "version" || (mode === "label" && !["unlinked", "partialLink", "missingPR", "ambiguousPR"].includes(focus))) target.append(window.FlowDetails.action("issues", {
        version: selected, label: mode === "label" ? focus : null
      }, t("open")));
    }
    buttons.forEach(b => b.addEventListener("click", () => {
      mode = b.dataset.sliceMode; selected = "all"; focus = null; update();
    }));
    metric.addEventListener("change", () => { focus = null; update(); });
    filter.addEventListener("change", () => {
      if (mode === "condition") condition = filter.value; else selected = filter.value;
      focus = null; update();
    });
    document.addEventListener("flowlanguagechange", update, { signal: lifetime.signal });
    controls.classList.add("flow-review-toolbar");
    controls.setAttribute("aria-label", t("conditions"));
    const freshness = el("small", (document.documentElement.lang === "ja" ? "取得更新 " : "Source updated ") +
      (Object.values(data.through || {}).filter(Boolean).sort()[0] || "—"));
    controls.append(freshness, el("small", (document.documentElement.lang === "ja" ? "適用期間 " : "Period ") + periodLabel()));
    controls.hidden = false; update(); overview();
  }
  window.FlowSlices = {
    mount(root, data, state) {
      root.querySelector(".flow-slice-data").textContent = JSON.stringify(data);
      init(root, state);
    },
    state(root) { return { ...root._flowState, overview: root._flowOverview?.() }; },
    stop(root) { root?._flowLifetime?.abort(); }
  };
  function start() { document.querySelectorAll(".flow-slices").forEach(r => {
    if (!r.closest("#flow-static") && r.querySelector(".flow-slice-data")) init(r);
  }); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
}());
