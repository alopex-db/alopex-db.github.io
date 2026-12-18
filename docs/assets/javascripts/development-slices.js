// Compare source-linked cohorts without conflating version, label and time.
(function () {
  "use strict";
  const ns = "http://www.w3.org/2000/svg";
  const words = {
    merge: ["PR merge time", "PR マージ時間"], effort: ["CI job-hours / run", "CI ジョブ時間 / 実行"],
    wait: ["Build job start delay · estimate", "Build ジョブ開始遅延（推計）"], failure: ["CI failure rate", "CI 失敗率"],
    notApplicable: ["Not applicable", "対象外"], product: ["Product", "製品"], process: ["Process", "工程"],
    all: ["Overall", "全体"], unknown: ["Unknown", "不明"], conflict: ["Conflicting versions", "版競合"],
    none: ["Unlabelled issue", "無ラベル"], unlinked: ["No linked issue", "関連 Issue 未特定"],
    missingPR: ["No matching PR", "PR 未特定"], ambiguousPR: ["Multiple matching PRs", "PR 候補複数"],
    noMilestone: ["No version or linked issue", "版・関連 Issue なし"], noIssueVersion: ["Linked issue without a version", "関連 Issue に版なし"],
    partialLink: ["Incomplete issue link", "Issue 帰属の取得不足"],
    noData: ["No eligible observations in this period", "この期間に対象の観測なし"],
    legacy: ["Comparison on hold for legacy data", "旧形式のため比較保留"],
    missingFacts: ["Measurements missing", "計測値が不足"],
    missingThrough: ["Source not updated through this period", "この期間の取得が未完了"],
    noMerge: ["No merged PRs in the selected cohort", "選択範囲にマージ済み PR なし"],
    noRuns: ["No CI runs in the selected cohort", "選択範囲に CI 実行なし"],
    noBuild: ["No observed Build start delays", "Build 開始遅延の観測なし"],
    noConclusions: ["No completed outcomes eligible for the rate", "失敗率の対象となる終了結果なし"],
    backlog: ["Open issues by target version", "未完了 Issue の対象版別内訳"],
    partial: ["Incomplete inventory", "取得不足"], open: ["Open issues", "未完了 Issue"],
    labels: ["Issue labels", "Issue ラベル"], version: ["Target version", "対象版"],
    event: ["CI event", "CI イベント"], scope: ["Change scope", "変更範囲"], base: ["PR base", "PR の対象ブランチ"],
    conclusion: ["CI conclusion", "CI 終了状態"],
    noneFilter: ["All", "すべて"], measured: ["Measured / eligible", "計測 / 対象"],
    currentLabels: ["Labels and versions are the current snapshot, including for historical observations.", "過去の観測も現在の版・ラベルで分類しています。"],
    overlap: ["Issue labels overlap. Cells cannot be summed.", "ラベルは重複します。セルは合算できません。"],
    incomplete: ["Windows with incomplete observations are withheld.", "取得不足の期間は比較を保留します。"],
    days: ["7-day pooled values · UTC", "7日プール集計 · UTC"], daily: ["Daily · UTC", "日次 · UTC"],
    conditions: ["Condition", "条件"], p90: ["P90", "P90"], median: ["Median", "中央値"],
    pr: ["Merged PRs", "マージ PR"], runs: ["CI runs", "CI 実行"], builds: ["Allocated builds", "割当済み Build"]
  };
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
    let band = [];
    function flushBand() {
      if (band.length > 1) {
        const upper = band.map(i => x(i) + "," + y(rows[i].upper));
        const lower = band.slice().reverse().map(i => x(i) + "," + y(rows[i].value));
        s.append(svg("polygon", { points: upper.concat(lower).join(" "), class: "slice-band" }));
      }
      band = [];
    }
    rows.forEach((r, i) => { if (r.value === null || r.upper === null) flushBand(); else band.push(i); });
    flushBand();
    ["upper", "value"].forEach(field => {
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
    const prs = Object.values(data.prs || {}), issues = Object.values(data.issues || {}), runs = Object.values(data.runs || {});
    const end = data.observed_at.slice(0, 10), dates = Array.from({ length: 30 }, (_, i) => isoDay(end, i - 30));
    const periodLabel = () => t(data.period === "daily" ? "daily" : "days");
    const heading = root.querySelector("h2");
    if (heading && window.FlowNotes) {
      const times = Object.entries(data.source_times || {}).map(([name, value]) =>
        (name === "prs" ? t("pr") : "CI") + " · " +
        (value.through ? value.through.replace("T", " ").slice(0, 16) + " UTC" : "—") +
        (value.status === "ok" ? "" : " · " + t("partial"))).join(" / ");
      window.FlowNotes.add(heading, [periodLabel(), t("currentLabels"), t("incomplete"), times].filter(Boolean).join(" "),
        document.documentElement.lang === "ja" ? "集計の補足" : "Aggregation details");
    }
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
      card.append(el("h3", name));
      const latest = rows[rows.length - 1];
      if (data.legacy?.[kind === "merge" ? "prs" : "runs"] && latest.incomplete) {
        card.append(el("p", t("legacy") + " · n=" + latest.n, "flow-slice-value"));
        return card;
      }
      card.append(el("p", (latest.value === null ? t(latest.reason || (latest.eligible ? kind === "wait" ? "noBuild" : "noConclusions" : "noData")) :
        fmt(latest.value, unit) + " · n=" + latest.n) +
        (latest.upper !== null ? " · " + t("p90") + " " + fmt(latest.upper, unit) : ""), "flow-slice-value"));
      if (rows.some(r => r.value !== null)) {
        card.append(plot(rows, unit, max, name + " · " + periodLabel()));
        if (rows.some(r => r.upper !== null)) {
          const key = el("div", undefined, "flow-slice-plot-key");
          key.append(el("span", t("median")), el("span", t("p90"))); card.append(key);
        }
      }
      else {
        const reason = ["partial", "missingFacts", "missingThrough"].find(k => rows.some(r => r.reason === k));
        const empty = kind === "merge" ? "noMerge" : !rows.some(r => r.eligible) ? "noRuns" :
          kind === "wait" ? "noBuild" : kind === "failure" ? "noConclusions" : "missingFacts";
        if (window.FlowNotes) window.FlowNotes.add(card.querySelector("h3"), t(reason || empty),
          document.documentElement.lang === "ja" ? "観測の補足" : "Observation details");
        card.append(el("span", "—", "flow-slice-note"));
      }
      if (rows.some(r => r.incomplete)) card.append(el("small", t("partial"), "flow-slice-note"));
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
      if (window.FlowNotes) window.FlowNotes.add(section.firstElementChild, t("overlap"), t("labels"));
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
      const section = el("div", undefined, "flow-slice-composition");
      const merged = source === prs, key = merged ? "prs" : "runs";
      section.append(el("h3", t(dimension) + " · " + t(merged ? "pr" : "runs") + " · " + t("daily")));
      if (!data.complete[key] || !data.through[key] || dates.at(-1) >= data.through[key].slice(0, 10)) {
        section.append(el("small", t("partial"))); return section;
      }
      const dateOf = r => (merged ? r.merged : r.created)?.slice(0, 10);
      const relevant = source.filter(r => dateOf(r) >= dates[0] && dateOf(r) < end && matches(r, group));
      if (!relevant.length) { section.append(el("small", t(merged ? "noMerge" : "noRuns"))); return section; }
      const category = r => dimensionValue(r, dimension);
      const values = Array.from(new Set(relevant.map(category))).sort();
      const counts = dates.map(d => values.map(v => relevant.filter(r => dateOf(r) === d && category(r) === v).length));
      const max = Math.max(1, ...counts.map(a => a.reduce((x, y) => x + y, 0)));
      const chart = svg("svg", { viewBox: "0 0 420 100", role: "img", "aria-label": t(dimension) });
      const palette = ["#3085bc", "#d08a32", "#659a75", "#aa70b6", "#bd6671", "#778899"];
      const color = i => palette[i] || "hsl(" + (i * 137.5 % 360) + " 48% 46%)";
      counts.forEach((a, i) => {
        let y = 82;
        a.forEach((n, j) => {
          const h = 72 * n / max; y -= h;
          if (n) { const bar = svg("rect", { x: 32 + i * 12, y, width: 9, height: h, fill: color(j) });
            bar.append(svg("title", {}, dates[i] + " · " + values[j] + " · " + n)); chart.append(bar); }
        });
      });
      [0, 14, 29].forEach(i => chart.append(svg("text", { x: 32 + i * 12, y: 97, "text-anchor": i === 29 ? "end" : "start" }, dates[i].slice(5))));
      chart.append(svg("text", { x: 27, y: 15, "text-anchor": "end" }, String(max)));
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
      buttons.forEach(b => b.setAttribute("aria-pressed", String(b.dataset.sliceMode === mode)));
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
      const held = data.legacy?.[kind === "merge" ? "prs" : "runs"];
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
        if (!available.length) target.append(el("p", t(held ? "legacy" : "noData"), "flow-slice-note"));
      } else groups = [["all", {}]];
      const seriesList = groups.map(([name, group]) => [name, group, series(group, kind)]);
      const max = Math.max(1, ...seriesList.flatMap(([, , r]) => r.flatMap(p => [p.value || 0, p.upper || 0])));
      if (mode !== "condition") target.replaceChildren();
      if (mode === "version" && selected === "all") {
        const records = (kind === "merge" ? prs : runs).filter(r => {
          const date = (kind === "merge" ? r.merged : r.created)?.slice(0, 10);
          return date >= dates[0] && date < end;
        });
        const reasons = records.map(window.FlowLiveCore.versionReason).filter(k => k !== "known");
        const missing = [...new Set(reasons)].map(k => t(k) + " " + reasons.filter(v => v === k).length);
        if (missing.length) target.append(el("small", dates[0].slice(5) + "–" + dates.at(-1).slice(5) +
          " · " + missing.join(" · ") + " / " + records.length, "flow-slice-note"));
      }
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
          else target.append(el("p", t(held ? "legacy" : seriesList.some(([, , r]) => r.some(p => p.incomplete)) ?
            "missingFacts" : "noData"), "flow-slice-note"));
        }
      }
      const grid = el("div", undefined, "flow-slice-grid");
      (mode === "label" && !focus ? [] : seriesList).forEach(([name, group, rows]) => {
        const card = facet(words[name] ? t(name) : name, group, rows, max, unit, kind);
        if (mode === "label" && !focus) {
          const b = el("button", t("labels") + " · " + (words[name] ? t(name) : name)); b.type = "button";
          b.addEventListener("click", () => { focus = name; update(); }); card.append(b);
        }
        grid.append(card);
      });
      target.append(grid);
      if (mode === "condition" && condition !== "base")
        target.append(composition({}, condition, kind === "merge" ? prs : runs));
      if (kind === "failure") target.append(composition(mode === "version" && selected !== "all" ? { version: selected } :
        mode === "label" ? { label: focus, version: selected } :
        mode === "condition" && focus ? { dimension: condition, condition: focus } : {}, "conclusion", runs));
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
