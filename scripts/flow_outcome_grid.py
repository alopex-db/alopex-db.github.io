"""Compact, calendar-aligned views of development outcomes."""
from datetime import date
import html
import json
import math
from statistics import median

try:
    from .flow_improvement_rate import _step, _percent, copy
except ImportError:
    from flow_improvement_rate import _step, _percent, copy


def numeric(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and value >= 0


def percentile90(values):
    return sorted(values)[(9 * len(values) + 9) // 10 - 1] if values else None


def observations(daily, days, kind):
    """Pool seven complete UTC inventories; preserve gaps and denominators."""
    def inventory(day):
        row = daily.get(day) or {}
        if kind == "merge":
            pr = row.get("pr") or {}
            values = pr.get("open_to_merge_hours")
            if (pr.get("definition") != 1 or not isinstance(values, list)
                    or not all(numeric(v) for v in values)
                    or ("merged" in pr and pr["merged"] != len(values))):
                return None
            return values
        if kind == "wait":
            wait = row.get("native_wait") or {}
            runners = wait.get("by_runner")
            if wait.get("definition") != 1 or not isinstance(runners, dict):
                return None
            values = [v for r in runners.values() for v in r.get("allocated_hours", [])]
            return [v * 60 for v in values] if all(numeric(v) for v in values) else None
        runs, jobs = row.get("ci_runs") or {}, row.get("ci_jobs") or {}
        n = runs.get("core_runs")
        if (runs.get("definition") != 1 or runs.get("pending_core_runs") != 0
                or not isinstance(n, int) or isinstance(n, bool) or n < 0):
            return None
        if kind == "effort":
            value = jobs.get("core_job_hours")
            if jobs.get("definition") != 1 or not numeric(value):
                return None
        else:
            value = runs.get("failed_core_runs")
            if not isinstance(value, int) or isinstance(value, bool) or not 0 <= value <= n:
                return None
        return (value, n)

    # A missing calendar date cannot be silently compressed into the window.
    parsed = [date.fromisoformat(d) for d in days]
    inventories = [inventory(d) for d in days]
    rows = []
    baseline = None
    for i, day in enumerate(days):
        value = upper = n = None
        window = inventories[max(0, i - 6):i + 1]
        consecutive = i >= 6 and (parsed[i] - parsed[i - 6]).days == 6
        if consecutive and all(v is not None for v in window):
            if kind in ("merge", "wait"):
                samples = [v for group in window for v in group]
                n = len(samples)
                if samples:
                    value, upper = median(samples), percentile90(samples)
            else:
                n = sum(v[1] for v in window)
                if n:
                    value = sum(v[0] for v in window) / n * (100 if kind == "failure" else 1)
        if i == 6:
            baseline = value
        change = None
        if value is not None and baseline is not None:
            if kind == "failure":
                change = baseline - value  # percentage points
            elif baseline > 0:
                change = 100 * (baseline - value) / baseline
        previous = rows[-1]["change"] if rows else None
        earlier = rows[-2]["change"] if len(rows) > 1 else None
        delta = change - previous if change is not None and previous is not None else None
        acceleration = delta - (previous - earlier) if delta is not None and earlier is not None else None
        rows.append({"date": day, "value": value, "upper": upper, "n": n, "baseline": baseline,
                     "change": change, "delta": delta, "acceleration": acceleration})
    return rows


def value_text(value, unit):
    if value is None:
        return "—"
    digits = 1 if value < 100 else 0
    return f"{value:,.{digits}f}" + ("%" if unit == "%" else " " + unit)


def chart(rows, unit, kind):
    values = [v for r in rows for v in (r["value"], r["upper"]) if v is not None]
    if not values:
        return '<div class="flow-chart-empty">' + copy("No comparable observations", "比較できる観測なし") + '</div>'
    maximum = max(values)
    primary = sorted(r["value"] for r in rows if r["value"] is not None)
    logarithmic = maximum > 8 * max(1, median(primary)) and kind in ("merge", "wait")
    transform = math.log1p if logarithmic else lambda v: v
    step = _step(maximum) if maximum else 1
    high = max(step, math.ceil(maximum / step) * step)
    if logarithmic:
        middle = max(1, 10 ** math.floor(math.log10(max(1, math.sqrt(1 + high) - 1))))
        ticks = [0, middle, high] if middle < high else [0, high]
    else:
        ticks = [0, high / 2, high]

    def plot(width, height, variant):
        left, right, top, bottom = 43, width - (37 if kind in ("merge", "wait") else 10), 19, height - 24
        first, last = date.fromisoformat(rows[0]["date"]), date.fromisoformat(rows[-1]["date"])
        def x(i):
            return left + (right - left) * (date.fromisoformat(rows[i]["date"]) - first).days / max(1, (last - first).days)
        def y(v):
            return bottom - transform(v) / transform(high) * (bottom - top)
        out = [f'<svg class="flow-outcome-svg flow-outcome-{variant}" viewBox="0 0 {width} {height}" aria-hidden="true" '
               f'data-left="{left}" data-right="{right}">']
        if len(rows) >= 7:
            out.append(f'<rect class="flow-outcome-baseline" x="{left}" y="{top}" '
                       f'width="{x(6)-left:.1f}" height="{bottom-top}"/>')
        for tick in ticks:
            yy = y(tick)
            label = f"{tick:.1f}".rstrip("0").rstrip(".") if tick else "0"
            out.append(f'<path class="flow-outcome-gridline" d="M{left} {yy:.1f} H{right}"/>'
                       f'<text x="{left-5}" y="{yy+4:.1f}" text-anchor="end">{label}</text>')
        if logarithmic:
            out.append(f'<text class="flow-outcome-log" x="{left+3}" y="{top-5}">log(1+x)</text>')
        for i in sorted({0, len(rows) // 2, len(rows) - 1}):
            anchor = "start" if i == 0 else "end" if i == len(rows)-1 else "middle"
            out.append(f'<text x="{x(i):.1f}" y="{height-5}" text-anchor="{anchor}">{rows[i]["date"][5:]}</text>')
        segments, segment = [], []
        for i, row in enumerate(rows):
            if row["value"] is None:
                if segment:
                    segments.append(segment)
                    segment = []
            else:
                segment.append(i)
        if segment:
            segments.append(segment)
        for segment in segments:
            lower = " ".join(f'{x(i):.1f},{y(rows[i]["value"]):.1f}' for i in segment)
            if all(rows[i]["upper"] is not None for i in segment):
                upper = " ".join(f'{x(i):.1f},{y(rows[i]["upper"]):.1f}' for i in segment)
                band = upper + " " + " ".join(
                    f'{x(i):.1f},{y(rows[i]["value"]):.1f}' for i in reversed(segment))
                out.append(f'<polygon class="flow-outcome-band" points="{band}"/>'
                           f'<polyline class="flow-outcome-upper" points="{upper}"/>')
            out.append(f'<polyline class="flow-outcome-line" points="{lower}"/>')
            for i in segment:
                out.append(f'<circle class="flow-outcome-point" data-index="{i}" '
                           f'cx="{x(i):.1f}" cy="{y(rows[i]["value"]):.1f}" r="2.2"/>')
        end = max(i for i, r in enumerate(rows) if r["value"] is not None)
        if rows[end]["upper"] is not None:
            out.append(f'<text class="flow-outcome-upper-label" x="{x(end)+4:.1f}" '
                       f'y="{max(12, y(rows[end]["upper"])+4):.1f}">P90</text>')
        out.append('</svg>')
        return "".join(out)
    return plot(520, 154, "wide") + plot(360, 154, "narrow")


def render(daily, days):
    if not days:
        return ""
    cards = (
        ("merge", "PR merge time · median", "PR マージ時間・中央値", "h"),
        ("effort", "Core CI job-hours per run", "CI 実行あたりのジョブ時間", "h/run"),
        ("wait", "Runner wait · median", "ランナー待機時間・中央値", "min"),
        ("failure", "Core CI failure rate", "CI 失敗率", "%"),
    )
    out = ['<section class="flow-outcome-overview" aria-label="Development outcome trends">',
           '<p class="flow-outcome-period">' + copy(
               f"7-day windows · baseline {days[0]} – {days[min(6, len(days)-1)]} · + improves",
               f"7日集計 · 基準 {days[0]} 〜 {days[min(6, len(days)-1)]} · ＋は改善") + '</p>',
           '<div class="flow-outcome-grid">']
    for kind, en, ja, unit in cards:
        rows = observations(daily, days, kind)
        latest = next((r for r in reversed(rows) if r["value"] is not None), None)
        out.append(f'<article class="flow-outcome-card"><h2 id="flow-outcome-{kind}">' + copy(en, ja) + '</h2>')
        if latest:
            change = latest["change"]
            tone = ("neutral" if change is None or abs(change) < .05 else
                    "good" if change > 0 else "bad")
            if change is not None and abs(change) > 100 and kind != "failure":
                difference = latest["baseline"] - latest["value"]
                change_text = f"{difference:+,.1f} {unit}".replace("-", "−")
            else:
                change_text = ("—" if change is None else
                               (f"{change:+.1f} pp".replace("-", "−") if kind == "failure" else _percent(change, 1)))
            out.append('<div class="flow-outcome-head"><strong>' + value_text(latest["value"], unit) +
                       f'</strong><span class="flow-outcome-change flow-outcome-{tone}">{change_text}</span>')
            if latest["upper"] is not None:
                out.append('<span class="flow-outcome-p90">P90 ' + value_text(latest["upper"], unit) + '</span>')
            out.append(f'<time datetime="{latest["date"]}">{latest["date"][5:]}</time></div>')
            payload = html.escape(json.dumps(rows, separators=(",", ":")), quote=True)
            out.append(f'<div class="flow-outcome-plot" tabindex="0" role="group" aria-labelledby="flow-outcome-{kind}" data-unit="{unit}" '
                       f'data-points="{payload}">' + chart(rows, unit, kind) +
                       '<output class="flow-outcome-inspect" aria-live="polite" hidden></output></div>')
        else:
            out.append(chart(rows, unit, kind))
        out.append('</article>')
    out.append('</div><details class="flow-outcome-method"><summary>' + copy("Measurement", "計測方法") +
               '</summary><p>' + copy(
                   "PR time uses all merged PRs. Runner wait pools allocated builds across runners. "
                   "CI effort divides observed core job-hours, including retries, by core runs. "
                   "CI failure rate counts failed core runs. P90 is the nearest rank. "
                   "Changes compare with the first seven days; failure changes use percentage points. "
                   "Changes over 100% use the original unit. "
                   "Select a point for sample size, daily change and acceleration.",
                   "PR は全マージ PR、待機時間は全ランナーの割当済みビルドが対象です。"
                   "CI ジョブ時間は再試行を含む計測時間を実行数で割り、失敗率は失敗実行数を使います。"
                   "P90 は順位法です。最初の7日間と比較し、失敗率の差はポイントで表示します。"
                   "変化が100%を超える場合は元の単位を使います。"
                   "点を選ぶと件数、日次差分、加速度を確認できます。") + '</p></details></section>')
    return "".join(out)
