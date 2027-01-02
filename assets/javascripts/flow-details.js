// Dedicated evidence views. Dashboard panels link here with their current filters.
(function () {
  "use strict";
  const repo = "https://github.com/alopex-db/alopex/";
  const views = ["reviews", "routing", "failures", "prs", "ci", "issues", "pair", "dependencies", "sources", "effects", "tokens"];
  const tr = (en, ja) => document.documentElement.lang === "ja" ? ja : en;
  const day = x => (x || "").slice(0, 10);
  const el = (tag, text, cls) => {
    const n = document.createElement(tag);
    if (text != null) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  };
  function url(view, params = {}) {
    const u = new URL(location.href); u.search = ""; u.hash = "";
    u.searchParams.set("lang", document.documentElement.lang === "ja" ? "ja" : "en");
    if (view) u.searchParams.set("view", view);
    Object.entries(params).forEach(([k, v]) => { if (v != null && v !== "" && v !== "all") u.searchParams.set(k, v); });
    return u.href;
  }
  function action(view, params, label) {
    const a = el("a", label || tr("Details", "詳細"), "flow-detail-link");
    a.href = url(view, params); return a;
  }
  function failureLabel(key) {
    return ({ "v0.8 Implementation Surface Contract": tr("v0.8 Surface Contract", "v0.8 実装範囲"),
      "Change scope": tr("Change scope", "変更範囲"), "Test Suite": tr("Test Suite", "テスト群"),
      Build: tr("Build", "ビルド"), "Code Coverage": tr("Code Coverage", "コード網羅率"),
      gateOnly: tr("Final check only", "最終判定のみ"),
      multipleGroups: tr("Multiple job groups", "複数のジョブ分類"),
      unidentified: tr("No job evidence", "失敗ジョブ不明"),
      legacyGroup: tr("Legacy classification pending", "旧分類・再取得待ち"),
      unmappedJob: tr("Unmapped job name", "分類未登録のジョブ"),
      missingName: tr("Missing job name", "ジョブ名未取得") })[key] || key;
  }
  function selected() {
    const params = new URL(location.href).searchParams, view = params.get("view");
    if (view === "effects" && (params.get("token_detail") === "1" || params.get("token_issue"))) return "tokens";
    return views.includes(view) ? view : null;
  }
  function jobSummary(rows, from, to, distribution) {
    const evidence = new Map();
    for (const r of rows) {
      const { group, jobs: n, outcome: state } = r;
      if (!evidence.has(group)) evidence.set(group, { jobs: 0, outcomes: new Map() });
      const row = evidence.get(group);
      row.jobs += n;
      row.outcomes.set(state, (row.outcomes.get(state) || 0) + 1);
    }
    const extra = el("div", undefined, "flow-failure-evidence");
    const states = { success: [tr("Final success", "最終成功"), "#309878"],
      failure: [tr("Final failure", "最終失敗"), "#d06b77"], cancelled: [tr("Cancelled", "取消"), "#c78135"] };
    for (const [group, row] of [...evidence].sort((a, b) => b[1].jobs - a[1].jobs)) {
      if (["legacyGroup", "missingName", "unmappedJob", "Other"].includes(group)) continue;
      const line = el("div", undefined, "flow-live-failure-row");
      const link = action("failures", { group, from, to }, failureLabel(group));
      const total = [...row.outcomes.values()].reduce((sum, n) => sum + n, 0);
      const order = [...new Set([...Object.keys(states), ...row.outcomes.keys()])];
      line.append(link, el("small", row.jobs + tr(" failed jobs · ", " ジョブ失敗 · ") + total + tr(" runs", " 実行")),
        distribution(order.map(state =>
          [states[state]?.[0] || state, row.outcomes.get(state) || 0, states[state]?.[1] || "#78929c"]), total));
      extra.append(line);
    }
    return extra;
  }
  function render(view, context, streams, failures = {}, intervals = {}, distribution) {
    const params = new URL(location.href).searchParams, get = k => params.get(k) || "";
    const titles = { reviews: tr("PR review states", "PR レビュー状態"), routing: tr("Main CI runs", "main の CI 実行"),
      failures: tr("Failed CI jobs", "CI 失敗ジョブ"), prs: tr("Pull requests", "プルリクエスト"),
      ci: tr("CI runs", "CI 実行"), issues: tr("Issues", "Issue"), pair: tr("Matched CI runs", "対応する CI 実行"),
      dependencies: tr("Changed dependency families", "変化した依存関係の family"), sources: tr("Data sources", "データ取得状況") };
    const states = { gateOnly: tr("Only the final check failed", "最終判定のみ失敗"),
      requested_first: tr("First review", "初回依頼"), requested_again: tr("Re-review", "再依頼"),
      changes_requested: tr("Changes requested", "変更要求"), unrequested: tr("No request", "依頼なし"),
      draft: tr("Draft", "下書き"), unknown: tr("Unknown", "不明") };
    const scopeNames = { product: tr("Product", "製品変更"), process: tr("Process only", "工程のみ"),
      historical: tr("Legacy production route", "旧版の製品向け検証経路"),
      heavy: tr("Process · heavy jobs", "工程のみ・重いジョブあり"), unknown: tr("Unknown", "不明"),
      baseline: tr("Baseline", "変更前"), candidate: tr("Candidate", "変更後"),
      added: tr("Added", "追加"), removed: tr("Removed", "削除") };
    const labelVersion = r => r.version || tr("Unknown", "不明");
    let rows = [];
    const add = (id, date, state, version, title, path, extra = {}) =>
      rows.push({ id: String(id), date: day(date), state, version: version || "", title: title || "", path, ...extra });
    const versionOf = r => r.version || (r.version_status === "conflict" ? "conflict" : "unknown");
    const reviewState = p => p.draft ? "draft" : p.review && p.review.updated === p.updated ? p.review.state : "unknown";
    if (view === "reviews") Object.values(context.prs).filter(p => p.state === "open").forEach(p =>
      add(p.number, p.review?.requested_at || p.updated, reviewState(p), versionOf(p), p.title,
        "pull/" + Number(p.number), { requested: p.review?.requested_at }));
    if (view === "routing") Object.values(streams.routing?.data?.runs || {}).forEach(r => {
      const category = window.FlowLiveCore.routeCategory(r);
      const domain = category === "heavy" ? "process" : category;
      const missing = domain === "process" && r.missing_required.length;
      const reasons = {
        workflow_changed: tr("Workflow differs", "workflow の版が異なる"), selector_changed: tr("Selector differs", "判定スクリプトの版が異なる"),
        declaration_missing: tr("No unique declaration", "変更領域の宣言を特定できず"),
        declaration_invalid: tr("Invalid declaration", "変更領域の宣言が不正"),
        unsupported_domains: tr("Unknown domain", "未対応の変更領域"), scope_failed: tr("Scope check did not pass", "変更範囲の検証未成功"),
        jobs_unavailable: tr("Job data missing", "ジョブ未取得"), pending: tr("Pending", "実行中") };
      Object.assign(reasons, {
        legacy_contract: tr("Legacy routing contract cannot verify this run", "旧形式の分類契約では経路を確認できません"),
        scope_ambiguous: tr("Scope attempts disagree", "変更範囲の実行記録が不一致"),
        scope_log_unverified: tr("No push base in scope log", "変更範囲ログの push 前 SHA 未確認"),
        before_missing: tr("Push base missing", "push 前 SHA なし"),
        after_missing: tr("Push head missing", "push 後 SHA なし"),
        before_conflict: tr("Push bases disagree", "push 前 SHA が不一致"),
        gate_changed: tr("Final gate differs", "最終判定の版が異なる"),
        declaration_unavailable: tr("Declaration unavailable", "宣言を取得できず"),
        selector_execution_unverified: tr("Selector execution unverified", "判定スクリプト実行未確認"),
        range_unavailable: tr("Diff unavailable", "差分未取得"),
        range_unverified: tr("Diff incomplete or unrelated", "差分範囲未確認"),
        range_domains_unverified: tr("Changed paths not verified", "変更パスと宣言の一致未確認"),
        job_mismatch: tr("Unrelated jobs", "ジョブと実行が不一致")
      });
      for (const [key, label] of Object.entries({ workflow: "workflow", selector: "selector", shell: "shell",
          classifier: "classifier", intent: "intent", gate: tr("Gate", "最終判定") })) {
        reasons[key + "_changed"] = label + tr(" differs", " の版が異なる");
        reasons[key + "_missing"] = label + tr(" missing", " なし");
        reasons[key + "_unavailable"] = label + tr(" unavailable", " 未取得");
      }
      const codes = r.scope_reasons || [r.scope_reason];
      const reason = category === "unknown" ? " · " + codes.map(code =>
        reasons[code] || code || tr("Reason not recorded", "理由未記録")).join(" · ") : "";
      const evidence = [];
      if (r.routing_mode) {
        evidence.push(r.routing_mode);
        for (const key of ["workflow", "shell", "classifier", "gate", "intent"]) {
          const blob = r[key + "_blob"];
          if (blob) evidence.push(key + " " + blob.slice(0, 8));
        }
        if (r.before_source === "scope_log" && r.before && r.sha) evidence.push("Change scope · " + r.before.slice(0, 12) + " → " + r.sha.slice(0, 12));
        if (r.changed_files) evidence.push(r.changed_files + tr(" files", " ファイル"));
        if (r.required?.length) evidence.push(tr("Required ", "必須 ") + r.required.join(", "));
      }
      const title = (evidence.length ? evidence.join(" · ") : (r.sha || "").slice(0, 12)) + reason + (missing ?
        tr(" · No success for ", " · 成功未確認 ") + r.missing_required.join(", ") : "");
      add(r.id, r.created, category, "", title, "actions/runs/" + Number(r.id),
        { domain, group: missing ? "missing" : "" });
    });
    if (view === "failures") Object.values(context.runs).forEach(r => {
      const groups = window.FlowLiveCore.failureGroups(r);
      if (get("bucket")) {
        const bucket = window.FlowLiveCore.finalFailureBucket(r);
        if (!bucket || (get("bucket") !== "total" && bucket !== get("bucket"))) return;
        const jobs = Object.entries(groups).map(([g, n]) => failureLabel(g) + " × " + n);
        add(r.id, r.created, bucket, r.version, [r.conclusion, ...jobs].join(" · "), "actions/runs/" + Number(r.id));
        return;
      }
      Object.entries(groups).forEach(([g, n]) => {
        let title = g === "gateOnly" ? "CI Success × " + n : n + " " + tr("failed jobs", "失敗ジョブ");
        if (g === "unmappedJob" || g === "legacyGroup") {
          const names = g === "unmappedJob" ? Object.entries(r.facts.unmapped_failures || {}) : [];
          title += " · " + (names.map(([name, count]) => name + " × " + count).join(", ") ||
            tr("Original names not recorded", "元のジョブ名は未記録"));
        }
        title += " · " + tr("Final result", "最終結果") + " " + (r.conclusion || "—");
        add(r.id, r.created, g, r.version, title, "actions/runs/" + Number(r.id), {
          group: g, jobs: n, outcome: window.FlowLiveCore.finalFailureBucket(r) ? "failure" : r.conclusion || "unknown"
        });
      });
    });
    if (view === "prs") Object.values(context.prs).forEach(p => {
      if (get("merged") && !p.merged) return;
      if (get("stage") === "ready") {
        const entry = streams.lifecycle?.data?.prs?.[p.number], merge = Date.parse(p.merged);
        if (!p.merged || !entry?.complete || entry.updated !== p.updated) return;
        const events = entry.events || [], ready = events.filter(e =>
          e.kind === "ready_for_review" && Date.parse(e.at) <= merge).at(-1);
        if (!ready || events.some(e => e.kind === "converted_to_draft" &&
          Date.parse(e.at) > Date.parse(ready.at) && Date.parse(e.at) <= merge)) return;
      }
      add(p.number, p.merged || p.updated, p.state, versionOf(p), p.title, "pull/" + Number(p.number),
        { labels: p.issue_labels || [], linkStatus: p.link_status, base: p.base });
    });
    if (view === "ci") {
      const reasons = { no_base: tr("No PR base", "PR 比較元なし"), ambiguous_pr: tr("Multiple PRs", "PR 候補複数"),
        head_changed: tr("Head changed", "PR 更新後"), partial_diff: tr("Incomplete diff", "差分取得不足"),
        empty_diff: tr("No diff", "差分なし"), unclassified_diff: tr("Unclassified diff", "分類対象外の差分"),
        lookup_failed: tr("Lookup failed", "取得失敗") };
      Object.values(context.runs).forEach(r => {
        const pr = r.event === "pull_request";
        const reason = pr && r.scope === "unknown" ? reasons[r.scope_reason] ||
          (r.scope_checked_at ? tr("Reason not recorded", "理由未記録") : tr("Not checked", "未調査")) : null;
        add(r.id, r.created, pr ? r.scope || "unknown" : r.event, versionOf(r),
          [r.conclusion || r.status, reason].filter(Boolean).join(" · "), "actions/runs/" + Number(r.id),
          { labels: r.issue_labels || [], linkStatus: r.link_status, event: r.event,
            base: pr ? r.base : "notApplicable", scope: pr ? r.scope : "notApplicable" });
      });
    }
    if (view === "issues") {
      const gate = (context.gates || []).find(g => String(g.tracker) === get("gate"));
      Object.entries(context.issues).forEach(([id, r]) => {
        if (get("gate") && !gate) return;
        if (gate ? !(gate.required || []).includes(Number(id)) : r.state !== "open") return;
        add(id, r.updated, r.state, versionOf(r), r.title, "issues/" + Number(id), { labels: r.labels || [] });
      });
    }
    if (view === "pair") {
      const pair = (streams.local?.data?.records || []).filter(r => {
        if (r.kind !== "ci-pair") return false;
        const a = r.baseline || {}, b = r.candidate || {}, paths = Object.keys(a);
        return paths.length && paths.length === Object.keys(b).length && paths.every(path =>
          b[path] && a[path].validation_scope && a[path].validation_scope === b[path].validation_scope &&
          window.FlowLiveCore.valid(a[path].job_minutes) && window.FlowLiveCore.valid(b[path].job_minutes));
      }).sort((a, b) => b.recorded_at.localeCompare(a.recorded_at))[0];
      if (pair) ["baseline", "candidate"].forEach(side => Object.entries(pair[side] || {}).forEach(([path, r]) =>
        add(r.run_id, pair.recorded_at, side, "", path + " · " + r.job_minutes + " min", "actions/runs/" + Number(r.run_id))));
    }
    if (view === "dependencies") {
      const history = (streams.dependencies?.data?.history || []).filter(r => Array.isArray(r.duplicate_names))
        .sort((a, b) => a.date.localeCompare(b.date));
      if (history.length >= 2) {
        const before = new Set(history.at(-2).duplicate_names), last = history.at(-1), after = new Set(last.duplicate_names);
        [...after].filter(n => !before.has(n)).forEach(n => add(n, last.date, "added", "", "", "commit/" + last.sha));
        [...before].filter(n => !after.has(n)).forEach(n => add(n, last.date, "removed", "", "", "commit/" + last.sha));
      }
    }
    if (view === "sources") {
      ["ci", "prs", "reviews", "routing", "interventions", "dependencies", "resources", "local", "owners", "lifecycle", "tokens"]
        .forEach(name => {
          const entry = streams[name], completeAt = entry?.last_complete_success_at || entry?.last_success_at;
          const attempted = entry?.attempted_at || completeAt;
          const stale = attempted && Date.now() - Date.parse(attempted) > intervals[name] * 180000;
          const result = failures[name] ? tr("Fetch failed", "通信失敗") :
            !entry ? tr("Waiting", "待機中") : ["error", "failed"].includes(entry.status) ? tr("Collector failed", "収集失敗") :
            entry.status === "partial" ? tr("Partial", "一部取得") : tr("Complete", "取得完了");
          const state = (entry?.legacy ? tr("Legacy snapshot", "旧形式の取得結果") : result) +
            (stale ? tr(" · stale", " · 更新遅延") : "");
          const utc = at => at ? at.replace("T", " ").slice(0, 16) + " UTC" : "—";
          add(name, attempted, state, "", "",
            "alopex-db/alopex-db.github.io/blob/development-flow-data/live/" +
            (entry?.legacy ? "v1/" + name + ".json" : "v2/" + window.FlowLiveCore.filename(name)), { attemptTime: utc(attempted), completeTime: utc(completeAt) });
        });
    }
    const from = get("from"), to = get("to"), version = get("version"), label = get("label");
    rows = rows.filter(r => (!from || r.date >= from) && (!to || r.date <= to) &&
      (!version || r.version === version || (version === "unknown" && !r.version)) &&
      (!label || (label === "none" ? !(r.labels || []).length && (view === "issues" || r.linkStatus === "linked") :
        ["unlinked", "partialLink", "missingPR", "ambiguousPR"].includes(label) ? r.linkStatus === (label === "partialLink" ? "partial" : "unlinked") :
          (r.labels || []).includes(label))) &&
      (!get("dimension") || get("condition") === "all" || (r[get("dimension")] || "unknown") === get("condition")) &&
      (!get("age") || (["requested_first", "requested_again"].includes(r.state) && (() => {
        const hours = (Date.now() - Date.parse(r.requested)) / 3600000;
        const bucket = !Number.isFinite(hours) || hours < 0 ? "unknown" :
          hours < 24 ? "lt24" : hours < 72 ? "d1_3" : hours < 168 ? "d3_7" : "ge7";
        return bucket === get("age");
      })())) &&
      (!get("group") || r.group === get("group")));
    rows.sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id, undefined, { numeric: true }));
    const root = el("section", undefined, "flow-details-view");
    const back = el("a", tr("← Dashboard", "← ダッシュボード"), "flow-detail-link"); back.href = url(null); root.append(back);
    root.append(el("h1", titles[view]));
    const controls = el("div", undefined, "flow-details-controls"), search = el("input"), filter = el("select");
    search.type = "search"; search.placeholder = tr("Search", "検索"); search.setAttribute("aria-label", search.placeholder);
    filter.setAttribute("aria-label", tr("State", "状態"));
    const values = [...new Set(rows.map(r => r.state).filter(Boolean))].sort();
    const display = v => states[v] || scopeNames[v] || failureLabel(v);
    ["", ...values].forEach(v => { const o = el("option", v ? display(v) : tr("All", "すべて")); o.value = v; filter.append(o); });
    filter.value = values.includes(get("state")) ? get("state") : "";
    search.value = get("q"); controls.append(search, filter); root.append(controls);
    const summary = view === "failures" && !get("bucket") && !get("group") && distribution ? el("div") : null;
    if (summary) root.append(summary);
    const table = el("table", undefined, "flow-details-table"), head = el("thead"), hr = el("tr");
    const columns = view === "sources" ?
      [tr("Last attempt", "最終試行"), tr("Source", "取得元"), tr("Result", "結果"), tr("Last complete", "最終全件取得")] :
      [tr("Date", "日付"), tr("Item", "対象"), tr("State", "状態"), tr("Version", "対象版")];
    columns.forEach(x => hr.append(el("th", x)));
    head.append(hr); const body = el("tbody"); table.append(head, body); root.append(table);
    const paging = el("div", undefined, "flow-details-paging"), prev = el("button", tr("Previous", "前へ")),
      next = el("button", tr("Next", "次へ")), count = el("span");
    prev.type = next.type = "button"; paging.append(prev, count, next); root.append(paging);
    let page = Math.max(0, Number(get("page") || 1) - 1);
    function save() {
      const u = new URL(location.href);
      [["q", search.value], ["state", filter.value], ["page", page ? String(page + 1) : ""]].forEach(([k, v]) =>
        v ? u.searchParams.set(k, v) : u.searchParams.delete(k));
      history.replaceState(history.state, "", u);
    }
    function draw() {
      const q = search.value.trim().toLowerCase(), matches = rows.filter(r =>
        (!filter.value || r.state === filter.value) && (!q || [r.id, r.date, r.state, r.version, r.title].join(" ").toLowerCase().includes(q)));
      const pages = Math.max(1, Math.ceil(matches.length / 25)); page = Math.min(page, pages - 1);
      if (summary) summary.replaceChildren(jobSummary(matches, from, to, distribution));
      body.replaceChildren();
      matches.slice(page * 25, page * 25 + 25).forEach(r => {
        const row = el("tr"), item = el("td"), a = el("a", (view === "dependencies" || view === "sources" ? "" :
          view === "prs" || view === "reviews" || view === "issues" ? "#" : "run ") + r.id);
        a.href = view === "sources" ? "https://github.com/" + r.path : repo + r.path;
        item.append(a); if (r.title) item.append(" · " + r.title);
        const version = r.version === "unknown" ? "—" : r.version === "conflict" ? tr("Conflicting versions", "版競合") : r.version;
        row.append(el("td", r.attemptTime || r.date || "—"), item, el("td", display(r.state) || "—"), el("td", r.completeTime || version || "—")); body.append(row);
      });
      count.textContent = matches.length ? (page + 1) + " / " + pages + " · " + matches.length : "0";
      prev.disabled = page === 0; next.disabled = page >= pages - 1;
    }
    search.addEventListener("input", () => { page = 0; draw(); save(); });
    filter.addEventListener("change", () => { page = 0; draw(); save(); });
    prev.addEventListener("click", () => { page--; draw(); save(); });
    next.addEventListener("click", () => { page++; draw(); save(); });
    draw(); return root;
  }
  window.FlowDetails = { failureLabel, url, action, selected, render };
}());
