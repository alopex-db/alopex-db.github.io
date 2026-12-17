// Compare source-linked cohorts without conflating version, label and time.
(function () {
  "use strict";
  const ns = "http://www.w3.org/2000/svg";
  const words = {
    merge: ["PR merge time", "PR マージ時間"], effort: ["CI job-hours / run", "CI ジョブ時間 / 実行"],
    wait: ["Build wait estimate", "Build 待機の推計"], failure: ["CI failure rate", "CI 失敗率"],
    all: ["Overall", "全体"], unknown: ["Unknown", "不明"], conflict: ["Conflicting versions", "版競合"],
    none: ["Unlabelled issue", "無ラベル"], unlinked: ["No linked issue", "関連 Issue 未特定"],
    partialLink: ["Incomplete issue link", "Issue 帰属の取得不足"],
    noData: ["No comparable observations", "比較できる観測なし"],
    partial: ["Incomplete inventory", "取得不足"], open: ["Open issues", "未完了 Issue"],
    labels: ["Issue labels", "Issue ラベル"], version: ["Target version", "対象版"],
    event: ["CI event", "CI イベント"], scope: ["Change scope", "変更範囲"], base: ["PR base", "PR の対象ブランチ"],
    conclusion: ["CI conclusion", "CI 終了状態"],
    noneFilter: ["All", "すべて"], measured: ["Measured / eligible", "計測 / 対象"],
    currentLabels: ["Labels and versions are the current snapshot, including for historical observations.", "過去の観測も現在の版・ラベルで分類しています。"],
    overlap: ["Issue labels overlap. Cells cannot be summed.", "ラベルは重複します。セルは合算できません。"],
    incomplete: ["Windows with incomplete observations are withheld.", "取得不足の期間は比較を保留します。"],
    days: ["7-day pooled values · UTC", "7日プール集計 · UTC"],
    conditions: ["Condition", "条件"], p90: ["P90", "P90"], median: ["Median", "中央値"],
    allVersions: ["Show all versions", "全対象版を表示"], compactVersions: ["Show active versions", "未完了のある版を表示"],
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
    return name === "unlinked" ? status === "unlinked" : name === "partialLink" ? status === "partial" :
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
    const w = 420, h = 150, left = 48, right = 365, top = 14, bottom = 120;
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
      const last = rows.findLastIndex(r => r[field] !== null);
      if (last >= 0 && rows[last].upper !== null) {
        const close = Math.abs(y(rows[last].upper) - y(rows[last].value)) < 15;
        if (!close || field === "value") s.append(svg("text", {
          x: Math.min(close ? 367 : 383, x(last) + 5),
          y: Math.max(11, Math.min(117, y(rows[last][field]) + (field === "upper" ? -3 : 10)))
        }, close ? "P50/P90" : field === "upper" ? "P90" : t("median")));
      }
    });
    return s;
  }
  function init(root) {
    const data = JSON.parse(root.querySelector(".flow-slice-data").textContent);
    const controls = root.querySelector(".flow-slice-controls"), target = root.querySelector(".flow-slice-result");
    const metric = root.querySelector("[data-slice-metric]"), filter = root.querySelector("[data-slice-filter]");
    const wrap = root.querySelector("[data-slice-filter-wrap]");
    const buttons = Array.from(root.querySelectorAll("[data-slice-mode]"));
    const prs = Object.values(data.prs || {}), issues = Object.values(data.issues || {}), runs = Object.values(data.runs || {});
    const end = data.observed_at.slice(0, 10), dates = Array.from({ length: 30 }, (_, i) => isoDay(end, i - 30));
    const versions = Array.from(new Set(issues.map(version).concat(prs.map(version)))).sort((a, b) => {
      if (a === "unknown" || a === "conflict") return 1;
      if (b === "unknown" || b === "conflict") return -1;
      return b.localeCompare(a, undefined, { numeric: true });
    });
    const labels = Array.from(new Set(issues.flatMap(r => r.labels || []))).sort().concat(["none", "unlinked", "partialLink"]);
    let mode = "version", selected = "all", condition = "event", focus = null, allVersions = false;
    options(metric, ["merge", "effort", "wait", "failure"], "merge");
    function matches(r, group) {
      if (group.version && group.version !== "all" && version(r) !== group.version) return false;
      if (group.label && group.label !== "all" && !tag(r, group.label)) return false;
      if (group.condition && group.condition !== "all" && (r[group.dimension] || "unknown") !== group.condition) return false;
      return true;
    }
    function series(group, kind) {
      return dates.map((date, i) => {
        const start = isoDay(date, -6);
        if (i < 6) return { date, value: null, upper: null, n: 0 };
        let a = [], total = 0, amount = 0, incomplete = false;
        if (kind === "merge") {
          prs.filter(r => r.merged && r.merged.slice(0, 10) >= start && r.merged.slice(0, 10) <= date && matches(r, group))
            .forEach(r => {
              const ms = Date.parse(r.merged) - Date.parse(r.created);
              if (Number.isFinite(ms) && ms >= 0) a.push(ms / 3600000); else incomplete = true;
            });
          if (!data.complete.prs) incomplete = true;
        } else {
          runs.filter(r => r.created && r.created.slice(0, 10) >= start && r.created.slice(0, 10) <= date && matches(r, group))
            .forEach(r => {
              if (r.status !== "completed") { incomplete = true; return; }
              if (kind === "failure") {
                if (["success", "failure", "timed_out", "startup_failure"].includes(r.conclusion)) {
                  total++; if (r.conclusion !== "success") amount++;
                } else if (!["cancelled", "skipped", "neutral", "action_required", "stale"].includes(r.conclusion)) incomplete = true;
              } else if (!r.facts) incomplete = true;
              else if (kind === "effort") { total++; amount += r.facts.minutes / 60; }
              else {
                a.push(...r.facts.wait);
                if (r.facts.wait_unknown) incomplete = true;
              }
            });
          if (!data.complete.runs) incomplete = true;
        }
        if (incomplete) return { date, value: null, upper: null, n: a.length || total, incomplete: true };
        return { date, value: kind === "effort" ? (total ? amount / total : null) :
          kind === "failure" ? (total ? 100 * amount / total : null) : median(a),
          upper: (kind === "merge" || kind === "wait") ? p90(a) : null, n: a.length || total };
      });
    }
    function facet(name, group, rows, max, unit) {
      const card = el("article", undefined, "flow-slice-facet");
      card.append(el("h3", name));
      const latest = rows[rows.length - 1];
      card.append(el("p", fmt(latest.value, unit) + " · n=" + latest.n +
        (latest.upper !== null ? " · " + t("p90") + " " + fmt(latest.upper, unit) : ""), "flow-slice-value"));
      if (rows.some(r => r.value !== null)) card.append(plot(rows, unit, max, name + " · " + t("days")));
      else card.append(el("p", t("noData"), "flow-slice-note"));
      if (rows.some(r => r.incomplete)) card.append(el("small", t("partial"), "flow-slice-note"));
      return card;
    }
    function overview() {
      const controls = document.querySelector(".flow-overview-filters");
      const filtered = document.querySelector(".flow-overview-filtered");
      const original = document.querySelector(".flow-outcome-overview");
      if (!controls || !filtered || !original) return;
      const v = controls.querySelector("[data-overview-version]"), l = controls.querySelector("[data-overview-label]");
      const d = controls.querySelector("[data-overview-dimension]"), c = controls.querySelector("[data-overview-value]");
      options(v, ["all", ...versions], "all"); options(l, ["all", ...labels], "all");
      options(d, ["all", "event", "scope", "base"], "all");
      function redraw() {
        controls.querySelector("[data-overview-value-wrap]").hidden = d.value === "all";
        if (d.value !== "all") {
          const vals = Array.from(new Set(runs.map(r => r[d.value] || "unknown"))).sort();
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
          const rows = series(group, kind);
          const max = Math.max(1, ...rows.flatMap(r => [r.value || 0, r.upper || 0]));
          grid.append(facet(t(kind), group, rows, max, unit));
        });
        filtered.append(el("p", t("days") + " · " + t("incomplete"), "flow-slice-note"), grid);
      }
      [v, l, d, c].forEach(n => n.addEventListener("change", redraw));
      controls.hidden = false; redraw();
      document.addEventListener("flowlanguagechange", () => {
        options(v, ["all", ...versions], v.value); options(l, ["all", ...labels], l.value);
        options(d, ["all", "event", "scope", "base"], d.value); redraw();
      });
    }
    function heatmap() {
      const section = el("div", undefined, "flow-slice-matrix");
      section.append(el("h3", t("open") + " · " + t("version") + " × " + t("labels")));
      const table = el("table"), head = el("tr");
      head.append(el("th", t("labels")));
      const opened = issues.filter(r => r.state === "open");
      const active = versions.filter(v => v !== "unknown" && v !== "conflict")
        .map(v => [v, opened.filter(r => version(r) === v).length]).filter(([, n]) => n > 0)
        .sort((a, b) => b[1] - a[1]).map(([v]) => v);
      const visible = allVersions ? versions : Array.from(new Set(active.slice(0, 4).concat(
        selected !== "all" ? [selected] : [], versions.filter(v => ["unknown", "conflict"].includes(v) &&
          opened.some(r => version(r) === v)))));
      visible.forEach(v => head.append(el("th", words[v] ? t(v) : v)));
      const thead = el("thead"); thead.append(head); table.append(thead);
      const tbody = el("tbody");
      const shownLabels = labels.filter(l => l !== "unlinked" && l !== "partialLink" && opened.some(r =>
        visible.includes(version(r)) && (l === "none" ? !r.labels.length : r.labels.includes(l))));
      const max = Math.max(1, ...visible.flatMap(v => shownLabels.map(l =>
        opened.filter(r => version(r) === v && (l === "none" ? !r.labels.length : r.labels.includes(l))).length)));
      shownLabels.forEach(l => {
        const row = el("tr"); row.append(el("th", words[l] ? t(l) : l));
        visible.forEach(v => {
          const n = opened.filter(r => version(r) === v && (l === "none" ? !r.labels.length : r.labels.includes(l))).length;
          const cell = el("td"), button = el("button", String(n));
          button.type = "button"; button.style.setProperty("--slice-intensity", String(n / max));
          button.setAttribute("aria-label", (words[v] ? t(v) : v) + " · " + (words[l] ? t(l) : l) + " · " + n);
          button.addEventListener("click", () => { mode = "label"; selected = v; focus = l; update(); });
          cell.append(button); row.append(cell);
        });
        tbody.append(row);
      });
      table.append(tbody); const scroll = el("div", undefined, "flow-slice-scroll");
      scroll.append(table); section.append(scroll, el("small", t("overlap")));
      if (visible.length < versions.length || allVersions) {
        const toggle = el("button", t(allVersions ? "compactVersions" : "allVersions"));
        toggle.type = "button"; toggle.setAttribute("aria-expanded", String(allVersions));
        toggle.addEventListener("click", () => { allVersions = !allVersions; update(); }); section.append(toggle);
      }
      return section;
    }
    function labelComparison(items, unit) {
      const section = el("div", undefined, "flow-slice-dots");
      section.append(el("h3", t("labels") + " · " + t("days")));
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
        row.append(s, el("span", fmt(r.value, unit) + " · n=" + r.n));
        row.addEventListener("click", () => { focus = name; update(); });
        section.append(row);
      });
      return section;
    }
    function composition(group, dimension, source) {
      const section = el("div", undefined, "flow-slice-composition");
      section.append(el("h3", t(dimension) + " · " + t("days")));
      const relevant = source.filter(r => r.created && matches(r, group));
      const category = r => dimension === "conclusion" ? (r.conclusion || "unknown") : (r[dimension] || "unknown");
      const values = Array.from(new Set(relevant.map(category))).sort();
      const counts = dates.map(d => values.map(v => relevant.filter(r => r.created.slice(0, 10) === d && category(r) === v).length));
      const max = Math.max(1, ...counts.map(a => a.reduce((x, y) => x + y, 0)));
      const chart = svg("svg", { viewBox: "0 0 420 100", role: "img", "aria-label": t(dimension) });
      const palette = ["#3085bc", "#d08a32", "#659a75", "#aa70b6", "#bd6671", "#778899"];
      counts.forEach((a, i) => {
        let y = 82;
        a.forEach((n, j) => {
          const h = 72 * n / max; y -= h;
          if (n) { const bar = svg("rect", { x: 32 + i * 12, y, width: 9, height: h, fill: palette[j % palette.length] });
            bar.append(svg("title", {}, dates[i] + " · " + values[j] + " · " + n)); chart.append(bar); }
        });
      });
      [0, 14, 29].forEach(i => chart.append(svg("text", { x: 32 + i * 12, y: 97, "text-anchor": i === 29 ? "end" : "start" }, dates[i].slice(5))));
      chart.append(svg("text", { x: 27, y: 15, "text-anchor": "end" }, String(max)));
      const legend = el("div", undefined, "flow-slice-composition-legend");
      values.forEach((v, i) => { const item = el("span", v); item.style.setProperty("--slice-color", palette[i % palette.length]); legend.append(item); });
      section.append(chart, legend); return section;
    }
    function sources(group, kind) {
      const end = dates[dates.length - 1], start = isoDay(end, -6);
      const records = (kind === "merge" ? prs : runs).filter(r => {
        const d = kind === "merge" ? r.merged : r.created;
        return d && d.slice(0, 10) >= start && d.slice(0, 10) <= end && matches(r, group);
      });
      const box = el("details", undefined, "flow-slice-sources");
      box.append(el("summary", t("measured") + " · " + records.length + " · " + t("days")));
      const list = el("p");
      records.slice(0, 30).forEach(r => {
        const a = el("a", kind === "merge" ? "#" + r.number : "run " + r.id);
        a.href = "https://github.com/alopex-db/alopex/" + (kind === "merge" ? "pull/" + r.number : "actions/runs/" + r.id);
        list.append(a, document.createTextNode(" · "));
        if (kind === "merge") (r.links || []).filter(x => ["tracker", "closes"].includes(x.kind)).forEach(x => {
          const link = el("a", "#" + x.number); link.href = "https://github.com/alopex-db/alopex/issues/" + x.number;
          list.append(link, document.createTextNode(" · "));
        });
      });
      if (records.length > 30) list.append(document.createTextNode("+" + (records.length - 30)));
      box.append(list); return box;
    }
    function update() {
      buttons.forEach(b => b.setAttribute("aria-pressed", String(b.dataset.sliceMode === mode)));
      wrap.hidden = mode === "all";
      if (mode === "version") options(filter, ["all"].concat(versions), selected);
      if (mode === "label") options(filter, ["all"].concat(versions), selected);
      if (mode === "condition") {
        const dimensions = metric.value === "merge" ? ["base"] : ["event", "scope", "base"];
        if (!dimensions.includes(condition)) condition = dimensions[0];
        options(filter, dimensions, condition);
      }
      const kind = metric.value, unit = ({ merge: "h", effort: "h/run", wait: "min", failure: "%" })[kind];
      let groups;
      if (mode === "version") {
        const source = kind === "merge" ? prs : runs, cutoff = dates[0];
        const recent = source.filter(r => (kind === "merge" ? r.merged : r.created)?.slice(0, 10) >= cutoff);
        const ranked = versions.filter(v => v !== "unknown" && v !== "conflict")
          .map(v => [v, recent.filter(r => version(r) === v).length])
          .filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).map(([v]) => v)
          .filter(v => series({ version: v }, kind).some(r => r.value !== null));
        groups = selected === "all" ? [["all", {}]].concat(ranked.slice(0, 3).map(v => [v, { version: v }])) :
          [[selected, { version: selected }]];
        if (selected === "all") versions.filter(v => (v === "unknown" || v === "conflict") &&
          series({ version: v }, kind).some(r => r.value !== null))
          .forEach(v => groups.push([v, { version: v }]));
      } else if (mode === "label") {
        const versionFilter = selected === "all" ? {} : { version: selected };
        const chosen = focus ? [focus] : labels;
        groups = chosen.map(l => [l, Object.assign({ label: l }, versionFilter)]);
      } else if (mode === "condition") {
        const source = kind === "merge" ? prs : runs;
        const vals = Array.from(new Set(source.map(r => r[condition] || "unknown"))).sort();
        groups = vals.map(v => [v, { dimension: condition, condition: v }]);
      } else groups = [["all", {}]];
      const seriesList = groups.map(([name, group]) => [name, group, series(group, kind)]);
      const max = Math.max(1, ...seriesList.flatMap(([, , r]) => r.flatMap(p => [p.value || 0, p.upper || 0])));
      target.replaceChildren();
      target.append(el("p", t("days") + " · " + t("currentLabels") + " " + t("incomplete"), "flow-slice-note"));
      if (mode === "label") {
        const reset = el("button", focus ? t("noneFilter") : t("labels")); reset.type = "button";
        reset.addEventListener("click", () => { focus = null; update(); }); target.append(reset);
        if (!focus) target.append(labelComparison(seriesList.map(([n, , r]) => [n, r]), unit));
      }
      const grid = el("div", undefined, "flow-slice-grid");
      (mode === "label" && !focus ? [] : seriesList).forEach(([name, group, rows]) => {
        const card = facet(words[name] ? t(name) : name, group, rows, max, unit);
        if (mode === "label" && !focus) {
          const b = el("button", t("labels") + " · " + (words[name] ? t(name) : name)); b.type = "button";
          b.addEventListener("click", () => { focus = name; update(); }); card.append(b);
        }
        grid.append(card);
      });
      target.append(grid);
      if (mode === "condition") target.append(composition({}, condition, kind === "merge" ? prs : runs));
      if (kind === "failure") target.append(composition(mode === "version" && selected !== "all" ? { version: selected } :
        mode === "label" && focus ? { label: focus, version: selected } : {}, "conclusion", runs));
      if (mode === "version" && selected !== "all") target.append(sources({ version: selected }, kind));
      if (mode === "label" && focus) target.append(sources({ version: selected, label: focus }, kind));
      if (mode === "version" || mode === "label") target.append(heatmap());
    }
    buttons.forEach(b => b.addEventListener("click", () => {
      mode = b.dataset.sliceMode; selected = "all"; focus = null; update();
    }));
    metric.addEventListener("change", () => { focus = null; update(); });
    filter.addEventListener("change", () => {
      if (mode === "condition") condition = filter.value; else selected = filter.value;
      focus = null; update();
    });
    document.addEventListener("flowlanguagechange", update);
    controls.hidden = false; update(); overview();
  }
  function start() { document.querySelectorAll(".flow-slices").forEach(r => {
    if (r.querySelector(".flow-slice-data")) init(r);
  });
    const picker = document.querySelector("[data-flow-change-select]");
    if (picker) {
      const panels = Array.from(document.querySelectorAll("[data-flow-change]"));
      function show() {
        panels.forEach(p => { p.hidden = p.dataset.flowChange !== picker.value; p.open = !p.hidden; });
      }
      picker.hidden = false;
      picker.addEventListener("change", show);
      show();
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
}());
