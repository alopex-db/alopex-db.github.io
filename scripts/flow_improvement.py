"""Visualize comparable development outcomes and their measurement coverage."""
from collections import Counter
from datetime import date, datetime, timedelta, timezone
import html
import math
from statistics import median

try:
    from .flow_measurements import instant, REPO
    from . import flow_outcome_grid, flow_slices_view
except ImportError:
    from flow_measurements import instant, REPO
    import flow_outcome_grid, flow_slices_view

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
        if len(series) == 1:
            out.append('<span>' + copy + ' · ' + html.escape(unit) + ' / ' + bi("day", "日") + '</span>')
        else:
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


def _metric_panel(title, values, days, unit, targets=(), secondary=None):
    series = [(("Median", "中央値"), values)]
    if secondary is not None:
        series.append(("P90", secondary))
    return ('<section class="flow-impact-panel"><h3>' + title + '</h3>' +
            chart(days, series, unit, targets) + '</section>')




def _latest_local(local, kind):
    rows = [r for r in local if r.get("kind") == kind]
    return max(rows, key=lambda r: r["recorded_at"]) if rows else None


def _local_goals(data):
    local = data.get("local") or []
    out = ['<section class="flow-impact-panel"><h3>' + bi("Build and storage", "ビルドと容量") + '</h3>']
    if not local and not any(r.get("owners") for r in data.get("runs", [])):
        out.append('<p class="flow-impact-pending">' + bi("Local evidence pending", "ローカル計測待ち") + '</p>')
        out.append('<details><summary>' + bi("Required measurements", "必要な計測") + '</summary><ul>')
        for number, en, ja in ((233, "Paired cold/warm profile", "cold/warm の対比較"),
                               (234, "Owner build signatures", "owner のビルド署名"),
                               (235, "Managed inventory before/after", "管理対象容量の前後")):
            out.append('<li>' + bi(en, ja) + ' · ' + link(f"issues/{number}", f"#{number}") + '</li>')
        return "".join(out) + '</ul></details></section>'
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
    """Inspect one change at a time on a shared calendar axis."""
    all_runs = [r for r in data.get("runs", []) if r.get("created")]
    runs = [r for r in all_runs if r.get("scope") == "product"]
    events = data.get("interventions", [])[:8]
    out = ['<section id="flow-interventions" class="flow-impact-panel"><h3>' + bi("Changes and observed effects", "施策と観測された変化") + '</h3>']
    if not events:
        return "".join(out) + '<p>' + bi("No observed changes", "施策の観測なし") + '</p></section>'
    def coverage(e):
        day = instant(e["merged"]).date()
        return min(sum(day - timedelta(days=14) <= instant(r["created"]).date() < day for r in runs),
                   sum(day < instant(r["created"]).date() <= day + timedelta(days=14) for r in runs))
    events = sorted(events, key=lambda e: (coverage(e), e["merged"]), reverse=True)
    out.append('<label class="flow-event-picker">' + bi("Change", "施策") +
               '<select data-flow-change-select hidden>')
    for i, event in enumerate(events):
        out.append(f'<option value="{i}">#{event["number"]} · ' + html.escape(event["title"]) + '</option>')
    out.append('</select></label>')
    for i, event in enumerate(events):
        day = instant(event["merged"]).date()
        start, end = day - timedelta(days=14), day + timedelta(days=14)
        before = [r for r in runs if start <= instant(r["created"]).date() < day]
        after = [r for r in runs if day < instant(r["created"]).date() <= end]
        observed_days = [instant(r["created"]).date() for r in all_runs]
        complete = (bool(before and after and observed_days) and min(observed_days) <= start and
                    max(observed_days) >= end and "runs" not in data.get("errors", []) and not any(
                    r.get("scope") == "unknown" and start <= instant(r["created"]).date() <= end
                    for r in all_runs))
        overlap = sum(abs((instant(e["merged"]).date() - day).days) <= 14
                      for e in data.get("interventions", []) if e["number"] != event["number"])
        out.append(f'<details class="flow-impact-event" data-flow-change="{i}"' + (' open' if i == 0 else '') +
                   '><summary>' + link(f"pull/{event['number']}", f"#{event['number']}") +
                   ' · ' + html.escape(event["title"]) + '</summary><small>' + day.isoformat() +
                   f' · {start}–{day - timedelta(days=1)} (n={len(before)}) → '
                   f'{day + timedelta(days=1)}–{end} (n={len(after)}) · ' + bi("Nearby changes", "近接施策") +
                   f' {overlap}</small>')
        dates = [(day + timedelta(days=n)).isoformat() for n in range(-14, 15)]
        for key, label in (("wall", bi("Product CI wall", "製品 CI 経過")),
                           ("job_minutes", bi("Product job time", "製品ジョブ時間"))):
            values = [[r[key] for r in group if r.get(key) is not None and
                       (key != "wall" or r.get("conclusion") == "success")] for group in (before, after)]
            daily = []
            for d in dates:
                sample = [r[key] for r in runs if r["created"][:10] == d and
                          r.get(key) is not None and (key != "wall" or r.get("conclusion") == "success")]
                daily.append(median(sample) if sample and d != day.isoformat() else None)
            out.append('<div class="flow-impact-compare"><strong>' + label + '</strong>')
            if any(v is not None for v in daily):
                out.append(chart(dates, [("Median", daily)], "min",
                                 markers=[(day.isoformat(), event["number"], event)]))
            if complete and all(values):
                a, b = map(median, values)
                out.append(comparison_points(a, b, "min"))
            else:
                out.append('<small>' + bi("Incomplete comparison", "比較未確定") +
                           f' · n={len(values[0])} → {len(values[1])}</small>')
            out.append('</div>')
        out.append('</details>')
    out.append('<small>' + bi("Adjacent changes and workload can affect comparisons.",
                               "近接施策や変更内容の差が比較に影響します。") + '</small></section>')
    return "".join(out)


def render(data, daily_by_date=None, now=None, slices=None):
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
           flow_slices_view.overview_controls() if slices else "",
           flow_outcome_grid.render(daily_by_date, days[:-1]),
           flow_slices_view.render(slices),
           _interventions(data),
           '<section id="ci-quality" class="flow-impact-panel"><h3>' +
           bi("CI targets and verification quality", "CI の目標と検証品質") + '</h3>']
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
    cache = data.get("cache")
    if cache:
        out.append('<div class="flow-ci-storage"><h4>' + bi("CI storage", "CI の保存量") + '</h4>' +
                   '<strong>' + bi("Repository cache", "リポジトリ全体のキャッシュ") + '</strong> · ' +
                   fmt(cache["bytes"] / GIB, "GiB") + ' · ' + html.escape(cache["date"][:10]))
        history = {r["date"][:10]: r["bytes"] / GIB for r in data.get("cache_history", [])}
        if len(history) > 1:
            cache_days = sorted(history)
            out.append(chart(cache_days, [("Cache", [history[d] for d in cache_days])], "GiB"))
        artifact_values = []
        for day in days:
            rows = sorted((r for r in data.get("runs", []) if r.get("scope") == "product" and
                           r.get("created") and r["created"][:10] <= day),
                          key=lambda r: r["created"], reverse=True)[:20]
            vals = [(r.get("retained_artifacts") or {}).get("bytes") for r in rows]
            artifact_values.append(median(vals) / GIB if len(vals) == 20 and all(v is not None for v in vals) else None)
        if any(v is not None for v in artifact_values):
            out.append('<h4>' + bi("Retained artifacts per product PR", "製品 PR あたりの保持中成果物") + '</h4>' +
                       chart(days, [("Median", artifact_values)], "GiB"))
        out.append('</div>')
    pairs = [r for r in data.get("local", []) if r.get("kind") == "ci-pair" and
             all(v.get("artifact_id") and v.get("validation_scope") for side in ("baseline", "candidate")
                 for v in (r.get(side) or {}).values()) and r.get("baseline") and r.get("candidate")]
    out.append('<div class="flow-ci-pair"><h4>' + bi("CI verification configuration comparison", "CI 検証構成の比較") +
               '</h4><small>' + bi("Runner time reduction target", "ランナー時間削減目標") + ' ≥ 30%</small>')
    if pairs:
        pair = max(pairs, key=lambda r: r["recorded_at"])
        a, b = (sum(w["job_minutes"] for w in pair[side].values()) for side in ("baseline", "candidate"))
        out.append(comparison_points(a, b, "min") + '<small>' +
                   (fmt((a - b) / a * 100, "%", True) if a else "—") + ' · ' +
                   bi("Product commit", "製品コミット") + ' ' +
                   link("commit/" + pair["source_sha"], pair["source_sha"][:8]) + '</small>')
    else:
        out.append('<small>' + bi("Matched baseline and candidate runs not yet measured",
                                  "基準構成と候補構成の対応実行は未計測") + '</small>')
    out.append('</div></section>')
    out.extend((_local_goals(data), _dependencies(data)))
    out.append('<small>' + bi("Collected", "収集日時") + ' · ' + html.escape(data.get("collected_at") or "—"))
    if data.get("errors"):
        out.append(' · ' + bi("Some measurements are stale or incomplete", "一部の計測が古いか不完全です"))
    out.append('</small></section>')
    return ["".join(out), ""]
