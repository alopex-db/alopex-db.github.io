"""Visualize comparable development outcomes and their measurement coverage."""
from collections import Counter
from datetime import date, datetime, timedelta, timezone
import html
import math
from statistics import median

try:
    from .flow_measurements import instant, REPO
except ImportError:
    from flow_measurements import instant, REPO

COLORS = ("var(--flow-series-1)", "var(--flow-series-2)", "var(--flow-series-3)")
GIB = 1024 ** 3


def bi(en, ja):
    return ('<span data-flow-copy="en" lang="en">' + html.escape(en) +
            '</span><span data-flow-copy="ja" lang="ja">' + html.escape(ja) + '</span>')


def link(path, label):
    return '<a href="' + REPO + "/" + html.escape(path, quote=True) + '">' + html.escape(label) + '</a>'


def fmt(value, unit="", signed=False):
    if value is None:
        return "—"
    number = f"{value:+.1f}" if signed else f"{value:.1f}"
    return number + (" " + unit if unit else "")


def rolling(runs, through, size=20):
    """Last N product runs, preserving unknown scope and unsuccessful runs."""
    eligible, unknown = [], False
    for run in sorted(runs, key=lambda r: (r.get("created") or "", r.get("id") or 0), reverse=True):
        if not run.get("created") or instant(run["created"]).date() > through:
            continue
        if run.get("scope") == "unknown":
            unknown = True
        if run.get("scope") != "product":
            continue
        eligible.append(run)
        if len(eligible) == size:
            break
    times = [r["wall"] for r in eligible if r.get("conclusion") == "success" and r.get("wall") is not None]
    costs = [r["job_minutes"] for r in eligible if r.get("job_minutes") is not None]
    ordered = sorted(times)
    complete = len(eligible) == size and not unknown and len(times) == size
    return {"n": len(eligible), "success_n": len(times), "cost_n": len(costs),
            "median": median(times) if times else None,
            "p90": ordered[(9 * len(ordered) + 9) // 10 - 1] if ordered else None,
            "cost": median(costs) if costs else None, "complete": complete,
            "retried": sum(r.get("attempts", 1) > 1 for r in eligible),
            "failed": sum(r.get("conclusion") not in ("success", None) for r in eligible),
            "unknown": unknown}


def change_series(values):
    """Positive means improvement. Acceleration requires three observed days."""
    delta, acceleration = [], []
    for i, value in enumerate(values):
        previous = values[i - 1] if i else None
        earlier = values[i - 2] if i >= 2 else None
        delta.append(previous - value if previous is not None and value is not None else None)
        acceleration.append((previous - value) - (earlier - previous)
                            if all(v is not None for v in (earlier, previous, value)) else None)
    return delta, acceleration


def previous_window(runs, through, size=20):
    """Compare disjoint windows, stopping at any unclassified run."""
    ordered = sorted((r for r in runs if r.get("created") and instant(r["created"]).date() <= through),
                     key=lambda r: (r["created"], r.get("id") or 0), reverse=True)
    groups, group = [[], []], 0
    for run in ordered:
        if run.get("scope") == "unknown":
            return None
        if run.get("scope") != "product":
            continue
        groups[group].append(run)
        if len(groups[group]) == size:
            if group:
                break
            group = 1
    if any(len(g) != size for g in groups):
        return None
    result = {}
    for key in ("wall", "job_minutes"):
        values = [[r.get(key) for r in g if r.get(key) is not None and
                   (key != "wall" or r.get("conclusion") == "success")] for g in groups]
        if all(len(v) == size for v in values):
            result[key] = (median(values[1]), median(values[0]))
    return result


def chart(days, series, unit, target=(), signed=False, markers=()):
    """Calendar-aligned SVG with gaps, common scale and keyboard-readable values."""
    all_values = [v for _, values in series for v in values if v is not None] + list(target)
    if not days or not all_values:
        return '<div class="flow-chart-empty">' + bi("No observations", "観測なし") + '</div>'
    logarithmic = bool(not signed and (target and max(all_values) > 10 * max(target)
                       or not target and max(all_values) > 50 and
                       max(all_values) > 30 * max(1, min(all_values))))
    if signed:
        limit = max(max(abs(v) for v in all_values), 0.1)
        low, high = -limit, limit
    else:
        low, high = 0, max(max(all_values) * 1.08, 1)
    transform = math.log1p if logarithmic else lambda value: value
    first, last = date.fromisoformat(days[0]), date.fromisoformat(days[-1])
    def plot(width, height, compact):
        left, right, top, bottom = 49, width - 12, 30 if markers else 13, height - 30
        def x(i):
            return left + (right - left) * (date.fromisoformat(days[i]) - first).days / max(1, (last - first).days)
        def y(v):
            return bottom - (transform(v) - transform(low)) / (transform(high) - transform(low)) * (bottom - top)
        out = [f'<svg class="flow-impact-chart {"flow-chart-narrow" if compact else "flow-chart-wide"}" '
               f'viewBox="0 0 {width} {height}" role="img" aria-label="{html.escape(unit, quote=True)}">']
        ticks = ([v for v in (0, 10, 30, 100, 300, 1000, 3000, 10000) if v <= high]
                 if logarithmic else (low, (low + high) / 2, high))
        for v in ticks:
            out.append(f'<path class="flow-grid-line" d="M{left} {y(v):.1f} H{right}"/>'
                       f'<text x="{left - 6}" y="{y(v) + 4:.1f}" text-anchor="end">{v:.0f}</text>')
        for v in target:
            out.append(f'<path class="flow-target-line" d="M{left} {y(v):.1f} H{right}"/>')
        for day, number, event in markers:
            if day not in days:
                continue
            xx = x(days.index(day))
            url = html.escape(REPO + '/pull/' + str(event['number']), quote=True)
            label = html.escape(f"#{event['number']} · {event['title']}", quote=True)
            out.append(f'<a href="{url}" aria-label="{label}"><title>{label}</title>'
                       f'<path class="flow-event-line" d="M{xx:.1f} {top} V{bottom}"/>'
                       f'<circle class="flow-event-dot" cx="{xx:.1f}" cy="12" r="9"/>'
                       f'<text class="flow-event-number" x="{xx:.1f}" y="16" text-anchor="middle">{number}</text></a>')
        indices = {0, len(days) // 2, len(days) - 1} if compact else {
            0, len(days) // 4, len(days) // 2, 3 * len(days) // 4, len(days) - 1}
        for i in sorted(indices):
            anchor = "start" if i == 0 else "end" if i == len(days) - 1 else "middle"
            out.append(f'<text x="{x(i):.1f}" y="{height - 7}" text-anchor="{anchor}">{days[i][5:]}</text>')
        for index, (label, values) in enumerate(series):
            label = label[0] if isinstance(label, tuple) else label
            segments, current = [], []
            for i, value in enumerate(values):
                if value is None:
                    if current:
                        segments.append(current)
                        current = []
                else:
                    current.append(f"{x(i):.1f},{y(value):.1f}")
            if current:
                segments.append(current)
            for segment in segments:
                if len(segment) > 1:
                    out.append(f'<polyline class="flow-plot-series-{index}" points="{" ".join(segment)}" fill="none" stroke="{COLORS[index % 3]}"/>')
            for i, value in enumerate(values):
                if value is not None:
                    out.append(f'<circle cx="{x(i):.1f}" cy="{y(value):.1f}" r="2.6" '
                               f'fill="{COLORS[index % 3]}"><title>{days[i]} · '
                               f'{html.escape(label)} · {value:.2f} {html.escape(unit)}</title></circle>')
        return "".join(out) + '</svg>'
    out = [plot(900, 210, False), plot(360, 180, True), '<div class="flow-impact-legend">']
    for i, (label, _) in enumerate(series):
        copy = bi(*label) if isinstance(label, tuple) else html.escape(label)
        out.append(f'<span style="--series:{COLORS[i % 3]}">' + copy + '</span>')
    out.append('<span>' + html.escape(unit) + '</span>')
    if target:
        out.append('<span>' + bi("Targets", "目標") + ' ' + " / ".join(f"{v:g}" for v in target) + '</span>')
    if logarithmic:
        out.append('<span>' + bi("Log scale", "対数目盛") + '</span>')
    out.append('</div>')
    return "".join(out)


def comparison_points(before, after, unit):
    """Two observed values on a common scale, without a decorative bar."""
    high = max(before, after, 1) * 1.15
    y1, y2 = (65 - 49 * value / high for value in (before, after))
    return (f'<div class="flow-point-compare"><svg viewBox="0 0 260 78" role="img" '
            f'aria-label="{fmt(before, unit)} → {fmt(after, unit)}">'
            f'<path d="M55 {y1:.1f} L205 {y2:.1f}" stroke="var(--flow-series-1)"/>'
            f'<circle cx="55" cy="{y1:.1f}" r="4"/><circle cx="205" cy="{y2:.1f}" r="4"/>'
            f'<text x="55" y="{y1 - 7:.1f}" text-anchor="middle">{fmt(before, unit)}</text>'
            f'<text x="205" y="{y2 - 7:.1f}" text-anchor="middle">{fmt(after, unit)}</text></svg>'
            '<div><span>' + bi("Baseline", "基準") + '</span><span>' + bi("Comparison", "比較値") + '</span></div></div>')


def derived(values, days, unit):
    delta, acceleration = change_series(values)
    return ('<div class="flow-impact-derived"><div><h4>' + bi("Daily change", "日次差分") +
            '</h4>' + chart(days, [("Δ", delta)], unit + "/day", signed=True) +
            '</div><div><h4>' + bi("Acceleration", "加速度") + '</h4>' +
            chart(days, [("Δ²", acceleration)], unit + "/day²", signed=True) + '</div></div>')


def _metric_panel(title, values, days, unit, targets=(), secondary=None):
    series = [(("Median", "中央値"), values)]
    if secondary is not None:
        series.append(("P90", secondary))
    return ('<section class="flow-impact-panel"><h3>' + title + '</h3>' +
            chart(days, series, unit, targets) + derived(values[:-1], days[:-1], unit) + '</section>')


def _merge_trend(daily, days, events):
    """Show complete UTC days and pooled seven-day distributions of all merged PRs."""
    def samples(day):
        pr = (daily.get(day) or {}).get("pr") or {}
        values = pr.get("open_to_merge_hours")
        if pr.get("definition") != 1 or not isinstance(values, list):
            return None
        if any(not isinstance(v, (int, float)) or isinstance(v, bool) or
               not math.isfinite(v) or v < 0 for v in values):
            return None
        return values

    daily_values = [samples(day) for day in days]
    medians = [median(v) if v else None for v in daily_values]
    pooled_median, pooled_p90 = [], []
    for i in range(len(days)):
        window_days = [(date.fromisoformat(days[i]) - timedelta(days=n)).isoformat() for n in range(7)]
        window = [samples(day) for day in window_days]
        values = sorted(v for row in window if row is not None for v in row)
        pooled_median.append(median(values) if all(row is not None for row in window) and values else None)
        pooled_p90.append(values[(9 * len(values) + 9) // 10 - 1]
                          if all(row is not None for row in window) and values else None)
    # One marker per date, with enough space for the labels on small screens.
    selected, occupied = [], []
    for event in sorted(events, key=lambda e: e.get("merged", ""), reverse=True):
        day = (event.get("merged") or "")[:10]
        if day not in days or any(abs((date.fromisoformat(day) - d).days) < 4 for d in occupied):
            continue
        selected.append((day, event))
        occupied.append(date.fromisoformat(day))
        if len(selected) == 4:
            break
    markers = [(day, i, event) for i, (day, event) in enumerate(sorted(selected), 1)]
    out = ['<section class="flow-impact-lead"><h2>' + bi("Open to merge", "PR 作成からマージ") + '</h2>',
           chart(days, [(("7-day median", "7日間の中央値"), pooled_median), (("7-day P90", "7日間 P90"), pooled_p90),
                        (("Daily median", "日次中央値"), medians)], "h", markers=markers)]
    if len(pooled_median) >= 8 and pooled_median[-8] is not None and pooled_median[-1] is not None:
        before, after = pooled_median[-8], pooled_median[-1]
        change = (after - before) / before * 100 if before else None
        out.append('<div class="flow-trend-change">' + bi("Previous 7 days → latest 7 days", "前の7日間 → 直近7日間") +
                   f' · <strong>{fmt(before, "h")} → {fmt(after, "h")}</strong>' +
                   (' · ' + fmt(change, "%", True) if change is not None else '') + '</div>')
    if markers:
        out.append('<div class="flow-event-key">')
        for day, number, event in markers:
            out.append(f'<span><b>{number}</b> ' + link(f"pull/{event['number']}", f"#{event['number']}") +
                       ' · ' + day + '</span>')
        out.append('</div>')
    out.append('<small>' + bi("All merged PRs · complete UTC days · markers show merged changes",
                              "全マージ PR・完了した UTC 日・印は統合済み施策") + '</small>')
    out.append(derived(medians, days, "h") + '</section>')
    return "".join(out)


def _latest_local(local, kind):
    rows = [r for r in local if r.get("kind") == kind]
    return max(rows, key=lambda r: r["recorded_at"]) if rows else None


def _local_goals(data):
    local = data.get("local") or []
    out = ['<section class="flow-impact-panel"><h3>' + bi("Build and storage", "ビルドと容量") + '</h3>']
    profile = _latest_local(local, "profile")
    out.append('<h4>' + link("issues/233", "#233") + " · " + bi("Profile A/B", "プロファイル A/B") + '</h4>')
    if profile:
        out.append('<div class="flow-impact-table"><table><thead><tr>' +
                   "".join('<th>' + bi(en, ja) + '</th>' for en, ja in (
                       ("Mode", "条件"), ("Target", "target"), ("Wall", "経過時間"),
                       ("Binary", "バイナリ"), ("Incremental", "増分"), ("Debug", "デバッグ"))) +
                   '</tr></thead><tbody>')
        for mode in ("cold", "warm"):
            out.append('<tr><th>' + mode + '</th>')
            for key, divisor, unit in (("target_bytes", GIB, "GiB"), ("wall_ms", 1000, "s"),
                                       ("binary_bytes", GIB, "GiB"), ("incremental_bytes", GIB, "GiB")):
                vals = [median(r[key] for r in profile["runs"] if r["mode"] == mode and
                               r["variant"] == side) / divisor for side in ("baseline", "candidate")]
                out.append('<td>' + fmt(vals[0], unit) + ' → ' + fmt(vals[1], unit) + '</td>')
            ok = all(r["debug_ok"] for r in profile["runs"] if r["mode"] == mode)
            out.append('<td>' + (bi("Passed", "成功") if ok else bi("Unverified", "未確認")) + '</td></tr>')
        out.append('</tbody></table></div><small>' + html.escape(profile["recorded_at"][:10]) +
                   ' · <a href="' + html.escape(profile["evidence"], quote=True) + '">' +
                   bi("Evidence", "証拠") + '</a></small>')
        for mode in ("cold", "warm"):
            values = [median(r["target_bytes"] for r in profile["runs"] if r["mode"] == mode and
                             r["variant"] == side) / GIB for side in ("baseline", "candidate")]
            reduction = (values[0] - values[1]) / values[0] * 100 if values[0] else None
            out.append('<h5>' + mode + ' · ' + bi("Target size", "target 容量") + '</h5>' +
                       comparison_points(*values, "GiB") + '<small>' +
                       (fmt(reduction, "%", True) if reduction is not None else "—") +
                       ' · ' + bi("Reduction target", "削減目標") + ' ≥ 50%</small>')
    else:
        out.append('<p class="flow-impact-pending">' + bi("Awaiting 3 paired cold/warm trials", "cold/warm 各3回の比較を待機") + '</p>')
    signatures = _latest_local(local, "signatures")
    out.append('<h4>' + link("issues/234", "#234") + " · " + bi("Build signatures", "ビルド署名") + '</h4>')
    owner_runs = [r for r in data.get("runs", []) if r.get("owners") and r.get("created")]
    if owner_runs:
        per_day = {}
        for run in owner_runs:
            for owner in run["owners"]:
                if owner.get("success"):
                    per_day.setdefault(run["created"][:10], []).append(owner["target_bytes"] / GIB)
        owner_days = sorted(per_day)
        if owner_days:
            out.append('<h5>' + bi("Observed owner target size", "計測済み owner の target 容量") + '</h5>' +
                       chart(owner_days, [("Median", [median(per_day[d]) for d in owner_days])], "GiB"))
            out.append('<small>' + bi("Instrumented owners only", "計測された owner のみ") + '</small>')
    if signatures:
        counts = Counter(r["signature"] for r in signatures["executions"])
        duplicates = sum(n - 1 for n in counts.values())
        out.append(f'<p>{duplicates} / {sum(counts.values())} ' + bi("duplicate executions", "重複実行") +
                   ' · ' + html.escape(signatures["recorded_at"][:10]) + '</p>')
        history = {}
        for row in local:
            if row.get("kind") == "signatures":
                groups = Counter(r["signature"] for r in row["executions"])
                history[row["recorded_at"][:10]] = sum(n - 1 for n in groups.values())
        if history:
            signature_days = sorted(history)
            out.append(chart(signature_days, [("Duplicates", [history[d] for d in signature_days])], "count"))
    else:
        out.append('<p class="flow-impact-pending">' + bi("Awaiting owner signature inventory", "owner の署名台帳を待機") + '</p>')
    inventory = _latest_local(local, "inventory")
    out.append('<h4>' + link("issues/235", "#235") + " · " + bi("Managed artifacts", "管理対象成果物") + '</h4>')
    if inventory:
        out.append('<p>' + fmt(inventory["managed_bytes"] / GIB, "GiB") + ' / 50 GiB · ' +
                   bi("Unknown ownership", "所有不明") + ' ' + fmt(inventory["unknown_bytes"] / GIB, "GiB") +
                   ' · ' + bi("Active", "使用中") + ' ' + fmt(inventory["active_bytes"] / GIB, "GiB") +
                   ' · ' + html.escape(inventory["recorded_at"][:10]) + '</p>')
        matching = [r for r in local if r.get("kind") == "inventory" and
                    r.get("scope") == inventory["scope"] and r.get("cycle") == inventory["cycle"]]
        phases = {r["phase"]: r for r in sorted(matching, key=lambda r: r["recorded_at"])}
        if "before" in phases and "after" in phases:
            out.append(comparison_points(phases["before"]["managed_bytes"] / GIB,
                                       phases["after"]["managed_bytes"] / GIB, "GiB"))
    else:
        out.append('<p class="flow-impact-pending">' + bi("Awaiting a standard local cycle inventory", "標準開発後の容量計測を待機") + '</p>')
    out.append('</section>')
    return "".join(out)


def _dependencies(data):
    rows = [r for r in data.get("dependencies", []) if r.get("date")]
    out = ['<section class="flow-impact-panel"><h3>' + link("issues/236", "#236") + " · " +
           bi("Dependency convergence", "依存関係の収束") + '</h3>']
    if not rows:
        return "".join(out) + '<p>' + bi("No observations", "観測なし") + '</p></section>'
    daily = {r["date"][:10]: r for r in rows}
    days = sorted(daily)
    for key, label in (("duplicate_families", bi("Duplicate families", "重複ファミリー")),
                       ("exceptions", bi("Policy exceptions", "ポリシー例外"))):
        out.append('<h4>' + label + f' · {daily[days[0]][key]} → {daily[days[-1]][key]}</h4>')
        out.append(chart(days, [(key.replace("_", " "), [daily[d][key] for d in days])], "count"))
    out.append('<small>' + link("blob/" + rows[-1]["sha"] + "/Cargo.lock", "Cargo.lock") +
               ' · ' + link("blob/" + rows[-1]["sha"] + "/deny.toml", "deny.toml") + '</small></section>')
    return "".join(out)


def _interventions(data):
    all_runs = [r for r in data.get("runs", []) if r.get("created")]
    runs = [r for r in all_runs if r.get("scope") == "product"]
    events = data.get("interventions", [])[:8]
    out = ['<section id="flow-interventions" class="flow-impact-panel"><h3>' + bi("Changes and observed effects", "施策と観測された変化") + '</h3>']
    if not events:
        out.append('<p>' + bi("No verified merged changes collected", "統合済み施策の収集待ち") + '</p>')
    for event in events:
        day = instant(event["merged"]).date()
        before = sorted((r for r in runs if instant(r["created"]).date() < day),
                        key=lambda r: r["created"], reverse=True)[:20]
        after = sorted((r for r in runs if instant(r["created"]).date() > day),
                       key=lambda r: r["created"])[:20]
        scope_complete = bool(before and after) and not any(
            r.get("scope") == "unknown" and before[-1]["created"] <= r["created"] <= after[-1]["created"]
            for r in all_runs)
        overlap = sum(abs((instant(e["merged"]).date() - day).days) <= 7
                      for e in data.get("interventions", []) if e["number"] != event["number"])
        out.append('<article class="flow-impact-event"><h4>' + link(f"pull/{event['number']}", f"#{event['number']}") +
                   ' · ' + html.escape(event["title"]) + '</h4><small>' + day.isoformat() +
                   f' · {len(before)}/20 → {len(after)}/20 · ' +
                   bi("Nearby changes", "近接施策") + f' {overlap}</small>')
        for key, label, unit in (("wall", bi("CI wall", "CI 経過"), "min"),
                                 ("job_minutes", bi("Job time", "ジョブ時間"), "min")):
            values = [[r[key] for r in group if r.get(key) is not None and
                       (key != "wall" or r.get("conclusion") == "success")] for group in (before, after)]
            if scope_complete and len(before) == len(after) == 20 and all(len(v) == 20 for v in values):
                a, b = map(median, values)
                reduction = (a - b) / a * 100 if a else None
                out.append('<div class="flow-impact-compare"><strong>' + label + ' · ' +
                           (fmt(reduction, "%", True) if reduction is not None else "—") + '</strong>' +
                           comparison_points(a, b, unit) + '</div>')
            else:
                out.append('<div class="flow-impact-compare"><span>' + label + '</span><span>' +
                           bi("Incomplete comparison", "比較未確定") + f' · {len(values[0])}/{len(values[1])}</span></div>')
        out.append('</article>')
    out.append('<small>' + bi("Adjacent changes and workload can affect comparisons.",
                               "近接施策や変更内容の差が比較に影響します。") + '</small></section>')
    return "".join(out)


def render(data, daily_by_date=None, now=None):
    data = data or {}
    daily_by_date = daily_by_date or {}
    now = now or datetime.now(timezone.utc)
    today = now.astimezone(timezone.utc).date()
    days = [(today - timedelta(days=n)).isoformat() for n in range(30, -1, -1)]
    windows = [rolling(data.get("runs", []), date.fromisoformat(d)) for d in days]
    current = windows[-1]
    comparison = (previous_window(data.get("runs", []), today) or {}) if data.get("selection_complete") else {}
    out = ['<section id="process-outcomes" class="flow-impact"><h1>' +
           bi("Development process improvement", "開発プロセスの改善度") + '</h1>',
           _merge_trend(daily_by_date, days[:-1], data.get("interventions", []))]
    out.append(_metric_panel(bi("Required CI wall time", "Required CI 経過時間"),
                             [w["median"] for w in windows], days, "min", (25, 35),
                             [w["p90"] for w in windows]))
    status = ("pass" if current["median"] <= 25 and current["p90"] <= 35 else "fail") if (
        current["complete"] and data.get("selection_complete") and "runs" not in data.get("errors", [])) else "unknown"
    status_text = {"pass": bi("Within targets", "目標内"), "fail": bi("Above target", "目標超過"),
                   "unknown": bi("Unverified", "判定保留")}[status]
    out.append('<small class="flow-measure-note">' + bi("Last 20 product PR runs", "製品 PR 直近20実行") +
               f' · {current["success_n"]}/20 ' + bi("first-attempt successes", "初回成功") +
               f' · <span class="flow-status-{status}">' + status_text + '</span> · ' + link("issues/232", "#232") + '</small>')
    out.append(_metric_panel(bi("Total job time per PR", "PR あたり総ジョブ時間"),
                             [w["cost"] for w in windows], days, "min"))
    if comparison.get("job_minutes"):
        a, b = comparison["job_minutes"]
        out.append('<small class="flow-measure-note">' + bi("Previous 20 vs latest 20", "前の20件と直近20件") +
                   ' · ' + (fmt((a - b) / a * 100, "%", True) if a else "—") + '</small>')
    wait = []
    for d in days:
        runners = (((daily_by_date.get(d) or {}).get("native_wait") or {}).get("by_runner") or {})
        samples = [v for runner in runners.values() for v in runner.get("allocated_hours", [])]
        wait.append(median(samples) if samples and d != today.isoformat() else None)
    out.append(_metric_panel(bi("Runner wait · pooled", "ランナー待機時間・全体"), wait, days, "h"))
    cache = data.get("cache")
    if cache:
        out.append('<section class="flow-impact-panel"><h3>' + bi("Repository Actions cache", "リポジトリ Actions キャッシュ") +
                   '</h3><strong>' + fmt(cache["bytes"] / GIB, "GiB") + '</strong><small>' +
                   str(cache["count"]) + ' · ' + html.escape(cache["date"][:10]) + '</small>')
        history = {r["date"][:10]: r["bytes"] / GIB for r in data.get("cache_history", [])}
        if history:
            cache_days = sorted(history)
            out.append(chart(cache_days, [("Cache", [history[d] for d in cache_days])], "GiB"))
        artifact_values = []
        for day in days:
            rows = sorted((r for r in data.get("runs", []) if r.get("scope") == "product" and
                           r.get("created") and r["created"][:10] <= day),
                          key=lambda r: r["created"], reverse=True)[:20]
            vals = [(r.get("retained_artifacts") or {}).get("bytes") for r in rows]
            artifact_values.append(median(vals) / GIB if len(vals) == 20 and all(v is not None for v in vals) else None)
        out.append('<h4>' + bi("Retained artifacts per PR", "PR あたり保持中の成果物") + '</h4>' +
                   chart(days, [("Median", artifact_values)], "GiB") + '</section>')
    out.extend((_interventions(data), _local_goals(data), _dependencies(data)))
    pairs = [r for r in data.get("local", []) if r.get("kind") == "ci-pair"]
    out.append('<section class="flow-impact-panel"><h3>' + bi("Same-source CI comparison", "同一ソース CI 比較") +
               '</h3><small>' + bi("Runner-time reduction target", "ランナー時間削減目標") + ' ≥ 30%</small>')
    if pairs:
        pair = max(pairs, key=lambda r: r["recorded_at"])
        a, b = (sum(w["job_minutes"] for w in pair[side].values()) for side in ("baseline", "candidate"))
        out.append(comparison_points(a, b, "min") + '<small>' +
                   (fmt((a - b) / a * 100, "%", True) if a else "—") + ' · ' +
                   link("commit/" + pair["source_sha"], pair["source_sha"][:8]) + '</small>')
    else:
        out.append('<p class="flow-impact-pending">' + bi("Matched workflow evidence pending",
                                                           "対応するワークフローの比較証拠を待機") + '</p>')
    out.append('</section>')
    out.append('<small>' + bi("Collected", "収集日時") + ' · ' + html.escape(data.get("collected_at") or "—"))
    if data.get("errors"):
        out.append(' · ' + bi("Some measurements are stale or incomplete", "一部の計測が古いか不完全です"))
    out.append('</small></section>')
    return ["".join(out), ""]
