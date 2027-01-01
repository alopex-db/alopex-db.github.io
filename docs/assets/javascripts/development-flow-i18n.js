// Localize dashboard UI text while preserving repository titles and identifiers.
(function () {
  "use strict";
  const labels = {
    "Outcomes and usage": "成果と使用量",
    "Development flow": "開発フロー",
    "Documentation home": "ドキュメントホーム",
    "Development flow navigation": "開発フローのナビゲーション",
    "Dashboard language": "表示言語",
    "Impact trends": "改善成果",
    "Comparisons": "施策比較",
    "Review queue": "レビュー待ち",
    "CI failures": "CI 失敗",
    "History": "履歴",
    "Improvement impact": "改善効果",
    "Daily improvement": "日次の改善度",
    "Previous UTC day − current UTC day · positive means lower": "前日 UTC − 当日 UTC · 正の値は減少",
    "Open-to-merge median": "マージまでの時間（中央値）",
    "CI effort per run": "CI 実行当たりの作業量",
    "CI failure rate": "CI 失敗率",
    "Daily change": "日次差",
    "Acceleration": "加速度",
    "Runner wait": "ランナー待機時間",
    "Runner wait median": "ランナー待機時間（中央値）",
    "Runner wait (h)": "ランナー待機時間 (h)",
    "Improvement": "改善",
    "Daily metric definitions": "日次指標の定義",
    "DORA delivery metrics": "DORA のデリバリー指標",
    "NIST process variation": "NIST の工程変動",
    "Chart period": "表示期間",
    "Last 90 days": "過去 90 日",
    "All history": "全履歴",
    "Clear date selection": "日付選択を解除",
    "Changes by intervention": "施策別の変化",
    "Current review queue": "現在のレビュー待ち",
    "Recent CI failures": "最近の CI 失敗",
    "History and comparisons": "履歴と比較",
    "Historical charts and source tables": "過去のグラフと元データ表",
    "Pull request details": "プルリクエストの詳細",
    "Pull requests opened and merged per day": "PR の作成数とマージ数（日次）",
    "Open pull requests at end of UTC day": "UTC 日末の未マージ PR 数",
    "Open-to-merge latency": "マージまでの時間",
    "Open-to-merge latency (hours)": "マージまでの時間（時間）",
    "Core CI job-hours per run": "CI 実行当たりのジョブ時間",
    "Core CI job-hours per day": "CI ジョブ時間（日次）",
    "Core CI runs, failures, and retries per day": "CI 実行・失敗・再試行数（日次）",
    "Cancelled unallocated core jobs per day": "未割当で中止された CI ジョブ数（日次）",
    "GitHub Actions usage": "GitHub Actions 使用状況",
    "CI measurement definitions": "CI の計測定義",
    "Native build runner wait": "ネイティブビルドの待機時間",
    "Runner wait definition": "待機時間の定義",
    "Allocated build wait median by runner": "ランナー別のビルド待機時間（中央値）",
    "Allocated build wait median by runner (hours)": "ランナー別のビルド待機時間（時間）",
    "Allocated build wait median": "ビルド待機時間（中央値）",
    "Allocated build wait median (hours)": "ビルド待機時間（時間）",
    "Finished native build wait job-hours per day": "終了したビルドの待機ジョブ時間（日次）",
    "Improvement comparison data": "改善比較データ",
    "Event definitions": "施策の定義",
    "How the review queue is measured": "レビュー待ちの計測方法",
    "First-review time for merged PRs": "マージ済み PR の初回レビュー時間",
    "Open PR age at observation": "観測時の未マージ PR 経過時間",
    "Awaiting first review": "初回レビュー待ち",
    "No first review submitted": "初回レビュー未実施",
    "Reviewed at least once": "レビュー済み",
    "Draft": "下書き",
    "Unknown": "不明",
    "Oldest known PRs awaiting first review": "初回レビュー待ちの古い PR",
    "Age since creation · relative to oldest shown": "作成からの経過 · 最長の PR を基準",
    "No known PRs are awaiting a first review.": "確認できた範囲で初回レビュー待ちの PR はありません。",
    "Some PRs could not be classified. The waiting count may be incomplete.": "分類できない PR があり、待機数が不完全な可能性があります。",
    "First-review queue has not been collected yet. The next successful collection will populate this view.": "初回レビュー待ちは未収集です。次回の収集成功後に表示します。",
    "Failure rates have not been collected yet. Older counts without a matching completed-job denominator are excluded.": "失敗率は未収集です。完了ジョブ数が不明な過去の件数は除外します。",
    "No failed jobs in the covered days.": "計測対象日に失敗したジョブはありません。",
    "Open core CI runs": "CI 実行を開く",
    "Core CI workflow and runs": "CI ワークフローと実行履歴",
    "Open original event": "元の施策を開く",
    "Open PRs": "未マージ PR",
    "Opened": "作成",
    "Merged": "マージ",
    "Failed": "失敗",
    "Retries": "再試行",
    "Core runs": "CI 実行数",
    "Job-hours": "ジョブ時間",
    "Core job-hours": "CI ジョブ時間",
    "Cancelled unallocated": "未割当で中止",
    "Allocated wait": "割当済みの待機",
    "Cancelled wait": "中止時の待機",
    "Median": "中央値",
    "P90": "P90",
    "Hours": "時間",
    "PRs / day": "PR / 日",
    "Count / day": "件 / 日",
    "Jobs / day": "ジョブ / 日",
    "Job-hours / run": "ジョブ時間 / 実行",
    "Job-hours / day": "ジョブ時間 / 日",
    "Open-to-merge": "マージまでの時間",
    "Core job-hours/run": "CI ジョブ時間 / 実行",
    "Core runs/day · workload context": "CI 実行数 / 日 · 作業量",
    "Before": "前",
    "After": "後",
    "Changes ·": "変更",
    "Gaps": "欠測",
    "No observations": "観測なし",
    "No data available": "データなし",
    "No data available in this window.": "この期間のデータはありません。",
    "Last 7 days table": "過去 7 日の表",
    "UTC date": "UTC 日付",
    "All runs": "全実行",
    "All retries": "全再試行",
    "Core retries": "CI 再試行",
    "Failed core runs": "失敗した CI 実行",
    "Pending core runs": "未完了の CI 実行",
    "Cancelled unallocated core jobs": "未割当で中止された CI ジョブ",
    "Core job-hours": "CI ジョブ時間",
    "Into main": "main へのマージ",
    "Closed unmerged": "未マージで終了",
    "Change in merges/day": "マージ数の前日差",
    "Open to merge, median / P90 (h)": "マージまでの時間 中央値 / P90 (h)",
    "Runner label": "ランナー",
    "Allocated jobs": "割当済みジョブ",
    "Wait median / P90 (h)": "待機時間 中央値 / P90 (h)",
    "Wait lost to cancellation (job-h)": "中止による待機 (job-h)",
    "Waiting now": "現在の待機数",
    "Oldest current wait (h)": "現在の最長待機 (h)",
    "Unknown samples": "不明サンプル",
    "Wait before allocated builds (job-h)": "割当済みビルドの待機 (job-h)",
    "Wait before cancelled builds (job-h)": "中止ビルドの待機 (job-h)",
    "Event": "施策",
    "Landed (UTC)": "反映日 (UTC)",
    "Core runs/day": "CI 実行 / 日",
    "Core job-hours/day": "CI ジョブ時間 / 日",
    "macos wait (h)": "macOS 待機 (h)",
    "ubuntu wait (h)": "Ubuntu 待機 (h)",
    "windows wait (h)": "Windows 待機 (h)",
    "Open-to-merge (h)": "マージまで (h)",
    "Overlapping events": "期間が重なる施策",
    "Job group": "ジョブ分類",
    "Failed / eligible": "失敗 / 対象",
    "Failure rate": "失敗率",
    "Affected runs": "該当実行",
    "Change pending until the 14-day window ends.": "14 日の観測期間終了まで判定を保留します。",
    "Change unavailable without data on both sides.": "前後のデータが不足しています。",
    "Latency uses creation to merge, including draft time, grouped by merge date. P90 uses nearest rank. A dash means no observation. Merges include candidate and stacked branches; they measure integration activity, not accepted features.": "作成からマージまでの時間には下書き期間を含み、マージ日で集計します。P90 は最近順位法を使用します。ダッシュは観測なしです。候補・積み重ねブランチのマージも含み、統合活動を表します。",
    "Runs use their original UTC creation date. Job-hours sum the first-to-last completed step interval for assigned jobs, including observed retries and parallel jobs. CI job-hours per run use paired totals. Queue time and billing are excluded. Pending runs can add time.": "実行は最初の UTC 作成日で集計します。割当済みジョブの最初から最後の完了ステップまでを再試行・並列実行も含めて合計します。実行当たりの値は対応する合計から算出します。待機時間と請求額は含みません。未完了の実行で値が増える場合があります。",
    "Wait starts at the later of job creation or Change scope success and ends at the first recorded step or cancellation. Setup can be included. Queued jobs are measured to observation time. Unknown samples are excluded. Parallel waits are summed in job-hours.": "ジョブ作成と Change scope 成功の遅い方から、最初の記録ステップまたは中止までを計測します。準備時間を含む場合があります。待機中は観測時点までを計測します。不明な値は除外し、並列待機はジョブ時間で合計します。",
    "Daily differences compare consecutive complete UTC days. Positive values mean a decrease. Seven-day values pool samples or paired totals over adjacent windows. Coverage is shown in days. A daily change can reflect normal variation. PR merge time is a local proxy for delivery lead time.": "連続する完了済み UTC 日を比較します。正の値は減少を表します。7 日値は隣接期間のサンプルまたは対応する合計から算出し、観測日数を表示します。日次差には通常の変動も含まれます。PR マージ時間はデリバリー時間の一部を表す指標です。",
    "Merge time uses PR creation to merge, grouped by merge day.": "マージ時間は PR 作成からマージまでをマージ日別に集計します。",
    "CI effort divides observed core job-hours, including retries, by core runs created that day. Pending runs and days with missing job steps are excluded.": "CI 作業量は再試行を含むジョブ時間を当日の CI 実行数で割ります。未完了実行やステップ時刻が欠けた日は除外します。",
    "CI failure rate divides failed eligible jobs by all eligible completed jobs. Observed retry attempts are included.": "CI 失敗率は対象の失敗ジョブ数を対象の完了ジョブ数で割ります。観測した再試行を含みます。",
    "Runner wait uses the median of allocated build waits pooled across all runner labels.": "ランナー待機時間は全ランナーの割当済みビルド待機時間を合算した中央値です。",
    "Acceleration is the current daily improvement minus the previous daily improvement. Positive values mean improvement is speeding up or deterioration is slowing. It requires three consecutive observed days and can amplify noise.": "加速度は当日の日次改善幅から前日の日次改善幅を引いた値です。正の値は改善の加速または悪化の減速を表します。連続する3日分の観測が必要で、ばらつきが増幅される場合があります。",
    "Acceleration needs three consecutive UTC days with observations.": "加速度には連続する3 UTC 日の観測値が必要です。",
    "Chart period changed.": "表示期間を変更しました。",
    "Date selection cleared.": "日付選択を解除しました。",
    "No data (0d)": "データなし (0d)",
    "partial data coverage": "一部のみ観測",
    "line chart": "折れ線グラフ",
    "bar chart": "棒グラフ",
    "grouped bar chart": "集合棒グラフ",
    "data series": "データ系列",
    "Sample data: review queue and CI failures.": "サンプルデータ：レビュー待ちと CI 失敗",
    "Published data snapshot.": "公開データのスナップショット",
  };
  const phrases = [
    ["No daily observations", "日次の観測なし"],
    ["No weekly observations", "週次の観測なし"],
    ["Public development activity.", "公開開発活動"],
    ["no PRs were merged", "マージされた PR がない"],
    ["The charts use complete UTC days.", "グラフは完了済みの UTC 日を使用します。"],
    ["Workload and overlapping changes can affect results.", "作業量や同時期の変更が結果に影響する場合があります。"],
    ["14 UTC days before / after · Daily medians · Landing day excluded", "前後各 14 UTC 日 · 日次中央値 · 反映日は除外"],
    ["rates are daily averages; backlog is the last value; latency and waits use pooled samples.", "率は日次平均、滞留は最終値、時間はサンプルの合算です。"],
    ["Events use issues and PRs labeled development-process. Markers use the main landing date or issue close date. Bottom ticks mark issue creation. Comparisons exclude the landing day and cannot establish causality.", "development-process ラベル付きの Issue と PR を対象とします。マーカーは main への反映日または Issue 終了日、下の目盛りは Issue 作成日です。反映日は比較から除外します。因果関係は確定できません。"],
    ["A first review is a submitted review by a human other than the author. Age starts at PR creation and can include draft time. A reviewed PR may still need changes or another review. Unknown includes unavailable API results or the request limit.", "初回レビューは作成者以外の人による提出済みレビューです。経過時間は PR 作成時から計測し、下書き期間を含む場合があります。レビュー済みでも修正や再レビューが必要な場合があります。不明には API の取得失敗や上限到達を含みます。"],
    ["A first review is a submitted review by a human other than the author. Age starts at PR creation and can include draft time. A reviewed PR may still need changes or another review. Creation age does not establish a delay. Version groups use explicit milestones, named trackers or title versions compared with the main workspace version. Unknown includes unavailable API results or the request limit.", "初回レビューは作成者以外の人による提出済みレビューです。作成からの経過には下書き期間を含む場合があります。レビュー済みでも修正や再レビューが必要な場合があります。経過日数だけでは遅延を判定しません。対象版はマイルストーン、明示されたトラッカー、タイトルの版を main の作業版と比較します。不明には API の取得失敗や上限到達を含みます。"],
    ["Eligible jobs have a success, failure, timeout or startup-failure conclusion. Counts include observed retry attempts. Job groups identify where to investigate; the cause is recorded in the run logs.", "対象は成功、失敗、タイムアウト、起動失敗で終了したジョブです。観測した再試行を含みます。原因は実行ログで確認できます。"],
    ["A day needs observations on both it and the preceding UTC day.", "当日と前日の両方に観測値が必要です。"],
    ["Change scope / step timestamps were unavailable or no builds allocated", "Change scope またはステップ時刻が不明、あるいは割当済みビルドがない"],
    ["job-hours or run counts were unavailable, or no core runs were created", "ジョブ時間または実行数が不明、あるいは CI 実行がない"],
    ["PR history is missing", "PR 履歴がない"],
    ["GitHub Actions run history is not available", "Actions 実行履歴がない"],
    ["step timestamps were unavailable or run history ended", "ステップ時刻が不明、あるいは実行履歴がない"],
    ["GitHub Actions job history is not available", "Actions ジョブ履歴がない"],
    ["Change scope and step timestamps were not available together", "Change scope とステップ時刻の両方が取得できない"],
  ];
  function lookup(value) {
    if (Object.prototype.hasOwnProperty.call(labels, value)) return labels[value];
    let m;
    if ((m = value.match(/^Daily change · (.+)$/))) return "日次差 · " + lookup(m[1]);
    if ((m = value.match(/^Acceleration · (.+)$/))) return "加速度 · " + lookup(m[1]);
    if ((m = value.match(/^Acceleration \/ (.+)$/))) return "加速度 / " + m[1];
    if ((m = value.match(/^Runner wait · (.+)$/))) return "ランナー待機時間 · " + m[1];
    if ((m = value.match(/^Improvement \/ (.+)$/))) return "改善 / " + m[1];
    if ((m = value.match(/^Open PRs (\d.*)$/))) return "未マージ PR " + m[1];
    if ((m = value.match(/^· Public development activity\.$/))) return "· 公開開発活動";
    if ((m = value.match(/^(#\d+) landed (\d{4}-\d{2}-\d{2}): (.+)$/))) return m[1] + " · " + m[2] + " に反映 · " + m[3];
    if ((m = value.match(/^Run (\d+)$/))) return "実行 " + m[1];
    if ((m = value.match(/^(.+-latest) wait$/))) return m[1] + " 待機";
    if ((m = value.match(/^Median \/ P90 (.+?) · (\d+) measured · (\d+) without a qualifying review · (\d+) unknown · (\d+)\/7 days collected\. Time starts at creation and can include draft time\.$/)))
      return "中央値 / P90 " + m[1] + " · 計測 " + m[2] + " · 対象レビューなし " + m[3] + " · 不明 " + m[4] + " · " + m[5] + "/7 日。作成時から計測し、下書き期間を含む場合があります。";
    if ((m = value.match(/^14 UTC days before \/ after · Daily medians · Landing day excluded · Workload and overlapping changes can affect results\.$/)))
      return "前後各 14 UTC 日 · 日次中央値 · 反映日は除外 · 作業量や同時期の変更が結果に影響する場合があります。";
    for (const key of ["Median", "P90", "Opened", "Merged", "Failed", "Retries", "Core runs",
                       "Job-hours", "Core job-hours", "Allocated wait", "Cancelled wait", "Cancelled unallocated"]) {
      if (value.startsWith(key + " ") && /^[+\-−\d—]/.test(value.slice(key.length + 1))) {
        return labels[key] + value.slice(key.length);
      }
    }
    if ((m = value.match(/^Latest complete UTC day · (.+)$/))) return "最新の完了 UTC 日 · " + m[1];
    if ((m = value.match(/^Latest ISO week · (.+)$/))) {
      const parts = m[1].split(" · rates are daily averages; backlog is the last value; latency and waits use pooled samples.");
      return "最新の ISO 週 · " + parts[0].replace(" · partial through ", " · 集計途中 ") +
        (parts.length > 1 ? " · 率は日次平均、滞留は最終値、時間はサンプルの合算です。" : "");
    }
    if ((m = value.match(/^History from (\S+) to (\S+) \((\d+) UTC days stored; tables show the last 7 complete UTC days\)\. (.*)$/)))
      return m[1] + " 〜 " + m[2] + "（" + m[3] + " UTC 日を保存、表は直近 7 日）" + (m[4] ? " " + lookup(m[4]) : "");
    if ((m = value.match(/^(\d+) open PRs at the last observation\.$/))) return "最終観測時の未マージ PR " + m[1] + " 件";
    if ((m = value.match(/^Snapshot · (.+) · (\d+) open PRs$/))) return "観測 · " + m[1] + " · 未マージ PR " + m[2] + " 件";
    if ((m = value.match(/^Last 7 complete UTC days through (\S+) · (\d+)\/7 days with job counts$/)))
      return m[1] + " までの 7 UTC 日 · ジョブ数 " + m[2] + "/7 日";
    if ((m = value.match(/^eligible jobs failed · (.+)$/))) return "対象ジョブの失敗 · " + m[1];
    if ((m = value.match(/^(.+) open at least 7 days\.$/))) return m[1] + " 件が 7 日以上未マージ";
    if ((m = value.match(/^After window is still collecting \((\d+)\/14 days\)\.$/))) return "比較期間を収集中 (" + m[1] + "/14 日)";
    if ((m = value.match(/^(.+) · collecting (\d+)\/14 days$/))) return m[1] + " · 収集中 " + m[2] + "/14 日";
    if ((m = value.match(/^· 14 days on each side, excluding (.+)\.$/))) return "· 前後各 14 日、" + m[1] + " を除外";
    if ((m = value.match(/^14 days on each side, excluding (.+)\.$/))) return "前後各 14 日、" + m[1] + " を除外";
    if ((m = value.match(/^Observed change (.+)$/))) return "実測差 " + m[1].replace("partial data coverage", "一部のみ観測");
    if ((m = value.match(/^Overlapping events within 14 days ·$/))) return "14 日以内の施策 ·";
    if ((m = value.match(/^Median \/ P90 (.+) hours · (.+)$/))) return "中央値 / P90 " + m[1] + " 時間 · " + m[2];
    if ((m = value.match(/^No (.+) observations in this window\.$/))) return "この期間に観測なし · " + phrases.reduce((s, p) => s.replace(p[0], p[1]), m[1]);
    if ((m = value.match(/^Gaps mark dates where (.+); gaps are never interpolated\.$/)))
      return "欠測日は補間しません · " + phrases.reduce((s, p) => s.replace(p[0], p[1]), m[1]);
    if ((m = value.match(/^Data starts (\S+); earlier dates are left as gaps \((.+)\)\.$/)))
      return m[1] + " から観測 · " + phrases.reduce((s, p) => s.replace(p[0], p[1]), m[2]);
    if ((m = value.match(/^(.+) → collecting (\d+)\/14 days$/))) return m[1] + " → 収集中 " + m[2] + "/14 日";
    if ((m = value.match(/^(.+) · Use left and right arrow keys to compare dates\.$/)))
      return lookup(m[1]) + "。左右の矢印キーで日付を比較します。";
    if ((m = value.match(/^Selected (.+)$/))) return m[1] + " を選択";
    for (const p of phrases) if (value === p[0]) return p[1];
    return value;
  }
  function translate(value) {
    const trimmed = value.trim();
    if (!trimmed) return value;
    let result = lookup(trimmed);
    // SVG descriptions contain generated sentences and dates.
    if (result === trimmed && trimmed.includes(". Window ")) {
      result = trimmed.replace(/^(.+?) \(([^()]*)\)\. Window (\S+) to (\S+) \((daily|weekly aggregation)\)\./,
        function (_, title, axis, start, end, mode) {
          return lookup(title) + "（" + lookup(axis) + "）。期間 " + start + " 〜 " + end + "（" +
            (mode === "daily" ? "日次" : "週次集計") + "）。";
        }).replace(/Latest \(([^)]+)\): (.+?)\.(?= |$)/g, function (_, date, values) {
          return "最新 " + date + " · " + values.split(", ").map(lookup).join("、") + "。";
        }).replace("No data available in this window.", labels["No data available in this window."])
        .replace("Flow improvement events:", "改善施策：")
        .replace(/(?:Gaps mark dates where .+?; gaps are never interpolated\.|Data starts .+?; earlier dates are left as gaps \(.+?\)\.|No .+? observations in this window\.|A day needs observations on both it and the preceding UTC day\.)/g, lookup);
    }
    return value.slice(0, value.indexOf(trimmed)) + result + value.slice(value.indexOf(trimmed) + trimmed.length);
  }
  let language = "en";
  function init() {
    const root = document.querySelector(".flow-dashboard");
    if (!root) return;
    const original = new WeakMap(), attributes = new WeakMap();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.parentElement.closest("script, style, .flow-language, [data-flow-copy]")) {
        original.set(node, node.nodeValue);
        nodes.push(node);
      }
    }
    const attrs = Array.from(root.querySelectorAll("[aria-label], [aria-roledescription], [title]"));
    attrs.forEach(function (el) {
      const saved = {};
      for (const name of ["aria-label", "aria-roledescription", "title"]) if (el.hasAttribute(name)) saved[name] = el.getAttribute(name);
      attributes.set(el, saved);
    });
    const title = document.title;
    const buttons = Array.from(root.querySelectorAll("[data-flow-language]"));
    function apply(lang, persist) {
      language = lang === "ja" ? "ja" : "en";
      nodes.forEach(function (node) {
        const value = original.get(node);
        const translated = language === "ja" ? translate(value) : value;
        if (node.nodeValue !== translated) node.nodeValue = translated;
      });
      attrs.forEach(function (el) {
        const saved = attributes.get(el);
        Object.keys(saved).forEach(function (name) {
          el.setAttribute(name, language === "ja" ? translate(saved[name]) : saved[name]);
        });
      });
      root.lang = language;
      document.documentElement.lang = language;
      document.title = language === "ja" ? title.replace("Development flow", labels["Development flow"]) : title;
      buttons.forEach(function (button) {
        button.setAttribute("aria-pressed", String(button.dataset.flowLanguage === language));
      });
      if (persist) {
        try { localStorage.setItem("alopex-flow-language", language); } catch (_) {}
        try {
          const url = new URL(location.href);
          url.searchParams.set("lang", language);
          history.replaceState(history.state, "", url);
        } catch (_) {}
      }
      document.dispatchEvent(new CustomEvent("flowlanguagechange", { detail: language }));
    }
    let saved;
    try { saved = localStorage.getItem("alopex-flow-language"); } catch (_) {}
    const requested = new URLSearchParams(location.search).get("lang");
    const initial = ["en", "ja"].includes(requested) ? requested :
      ["en", "ja"].includes(saved) ? saved : /^ja\b/i.test(navigator.language || "") ? "ja" : "en";
    buttons.forEach(function (button) {
      button.addEventListener("click", function () { apply(button.dataset.flowLanguage, true); });
    });
    apply(initial, false);
    document.documentElement.classList.add("flow-localized");
  }
  window.FlowLocale = {
    init: init,
    text: function (value) { return language === "ja" ? translate(value) : value; },
    language: function () { return language; }
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
}());

