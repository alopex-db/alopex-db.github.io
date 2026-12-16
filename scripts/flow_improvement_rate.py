"""One view of merge-time improvement, its daily change and acceleration."""
from datetime import date, timedelta
import html
import json
import math
from statistics import median


def copy(en, ja):
    return (f'<span data-flow-copy="en" lang="en">{html.escape(en)}</span>'
            f'<span data-flow-copy="ja" lang="ja">{html.escape(ja)}</span>')


def improvement_rates(daily, days):
    """Compare trailing seven-day pooled medians with the first seven days.

    A point needs all seven daily inventories. Empty days are valid inventories,
    but a window with no merged PRs or a zero baseline has no defined rate.
    Differences and second differences require consecutive observed days.
    """
    def samples(day):
        pr = (daily.get(day) or {}).get("pr") or {}
        values = pr.get("open_to_merge_hours")
        if pr.get("definition") != 1 or not isinstance(values, list):
            return None
        if any(isinstance(v, bool) or not isinstance(v, (int, float))
               or not math.isfinite(v) or v < 0 for v in values):
            return None
        if "merged" in pr and pr["merged"] != len(values):
            return None
        return values

    def pool(window):
        values = [samples(d) for d in window]
        if any(v is None for v in values):
            return None
        return [v for row in values for v in row]

    baseline_values = pool(days[:7]) if len(days) >= 7 else None
    baseline = median(baseline_values) if baseline_values else None
    rows = []
    for i, day in enumerate(days):
        window = [(date.fromisoformat(day) - timedelta(days=n)).isoformat() for n in range(7)]
        values = pool(window) if i >= 6 else None
        current = median(values) if values else None
        rate = 100 * (baseline - current) / baseline if baseline and current is not None else None
        previous = rows[-1]["rate"] if rows else None
        earlier = rows[-2]["rate"] if len(rows) > 1 else None
        delta = rate - previous if rate is not None and previous is not None else None
        acceleration = delta - (previous - earlier) if delta is not None and earlier is not None else None
        rows.append({"date": day, "rate": rate, "delta": delta, "acceleration": acceleration,
                     "current": current, "n": len(values) if values is not None else None})
    return {"baseline": baseline, "baseline_n": len(baseline_values) if baseline_values else 0, "rows": rows}


def _step(span):
    raw = max(span / 4, 1)
    power = 10 ** math.floor(math.log10(raw))
    return next(n * power for n in (1, 2, 2.5, 5, 10) if n * power >= raw)


def _percent(value, digits=0):
    if abs(value) < 0.5 * 10 ** -digits:
        value = 0
    return f"{value:+.{digits}f}%".replace("-", "−") if value else f"{0:.{digits}f}%"


def render(daily, days):
    result = improvement_rates(daily, days)
    rows, baseline = result["rows"], result["baseline"]
    values = [r["rate"] for r in rows if r["rate"] is not None]
    heading = copy("PR merge time improvement", "PR マージ時間の改善率")
    out = ['<section class="flow-rate-lead"><h2 id="flow-rate-title">' + heading + '</h2>']
    if not values:
        return "".join(out) + '<p class="flow-impact-pending">' + copy(
            "No comparable observations", "比較できる観測なし") + '</p></section>'

    step = _step(max(0, max(values)) - min(0, min(values)))
    low = min(-step, math.floor(min(values) / step) * step)
    high = max(step, math.ceil(max(values) / step) * step)
    ticks = [low + i * step for i in range(round((high - low) / step) + 1)]
    if 0 not in ticks:
        ticks.append(0)

    def plot(width, height, variant):
        left, right, top, bottom = 58, width - 64, 18, height - 29
        first, last = date.fromisoformat(days[0]), date.fromisoformat(days[-1])
        def x(i):
            return left + (right - left) * (date.fromisoformat(days[i]) - first).days / max(1, (last - first).days)
        def y(v):
            return bottom - (v - low) / (high - low) * (bottom - top)
        zero = y(0)
        clip = "flow-rate-" + variant
        svg = [f'<svg class="flow-rate-svg flow-rate-{variant}" viewBox="0 0 {width} {height}" '
               f'data-plot-left="{left}" data-plot-right="{right}" aria-hidden="true">',
               f'<defs><clipPath id="{clip}-good"><rect x="{left}" y="{top}" width="{right-left}" '
               f'height="{zero-top:.2f}"/></clipPath><clipPath id="{clip}-bad">'
               f'<rect x="{left}" y="{zero:.2f}" width="{right-left}" height="{bottom-zero:.2f}"/></clipPath></defs>',
               f'<rect class="flow-rate-baseline" x="{left}" y="{top}" width="{x(6)-left:.2f}" height="{bottom-top}"/>']
        for tick in sorted(ticks):
            yy = y(tick)
            css = "flow-rate-zero" if tick == 0 else "flow-rate-grid"
            svg.append(f'<path class="{css}" d="M{left} {yy:.2f} H{right}"/>'
                       f'<text class="flow-rate-tick" x="{left-7}" y="{yy+4:.2f}" text-anchor="end">'
                       f'{_percent(tick)}</text>')
        # The shaded first week is the reference period.
        for lang, label in (("en", "Baseline"), ("ja", "基準")):
            svg.append(f'<text data-flow-copy="{lang}" lang="{lang}" class="flow-rate-baseline-label" '
                       f'x="{(left+x(6))/2:.2f}" y="{top+11}" text-anchor="middle">{label}</text>')
        indices = ({0, len(days)//2, len(days)-1} if variant == "narrow" else
                   {0, 6, len(days)//3, 2*len(days)//3, len(days)-1})
        for i in sorted(indices):
            if i >= len(days):
                continue
            anchor = "start" if i == 0 else "end" if i == len(days)-1 else "middle"
            svg.append(f'<text class="flow-rate-tick" x="{x(i):.2f}" y="{height-7}" '
                       f'text-anchor="{anchor}">{days[i][5:]}</text>')
        segments, current = [], []
        for i, row in enumerate(rows):
            if row["rate"] is None:
                if current:
                    segments.append(current)
                    current = []
            else:
                current.append((i, row["rate"]))
        if current:
            segments.append(current)
        for segment in segments:
            points = " ".join(f"{x(i):.2f},{y(v):.2f}" for i, v in segment)
            a, b = segment[0][0], segment[-1][0]
            area = f"M{x(a):.2f} {zero:.2f} L" + " L".join(
                f"{x(i):.2f} {y(v):.2f}" for i, v in segment) + f" L{x(b):.2f} {zero:.2f} Z"
            for tone in ("good", "bad"):
                svg.append(f'<g clip-path="url(#{clip}-{tone})"><path class="flow-rate-area-{tone}" d="{area}"/>'
                           f'<polyline class="flow-rate-line-{tone}" points="{points}" fill="none"/></g>')
        for i, row in enumerate(rows):
            value = row["rate"]
            if value is None:
                continue
            tone = "good" if value > 0 else "bad" if value < 0 else "neutral"
            svg.append(f'<circle class="flow-rate-point flow-rate-{tone}" data-rate-index="{i}" '
                       f'cx="{x(i):.2f}" cy="{y(value):.2f}" r="2.5"/>')
        end = max(i for i, row in enumerate(rows) if row["rate"] is not None)
        value = rows[end]["rate"]
        tone = "good" if value > 0 else "bad" if value < 0 else "neutral"
        svg.append(f'<circle class="flow-rate-end flow-rate-{tone}" cx="{x(end):.2f}" cy="{y(value):.2f}" r="4.5"/>'
                   f'<text class="flow-rate-end-label flow-rate-{tone}" x="{x(end)+8:.2f}" '
                   f'y="{y(value)+4:.2f}">{_percent(value, 1)}</text></svg>')
        return "".join(svg)

    payload = html.escape(json.dumps(rows, separators=(",", ":")), quote=True)
    out.append(f'<div class="flow-rate-plot" tabindex="0" role="group" aria-labelledby="flow-rate-title" '
               f'data-rate-points="{payload}">')
    out.extend((plot(900, 245, "wide"), plot(360, 210, "narrow"),
                '<output class="flow-rate-inspect" aria-live="polite" hidden></output></div>'))
    out.append('<details class="flow-rate-method"><summary>' + copy("Measurement", "計測方法") +
               '</summary><p>' + copy("Trailing 7-day median compared with the first 7 days shown. "
                                      "Positive values mean shorter merge time. Daily change and acceleration "
                                      "are available by selecting a point.",
                                      "表示期間の最初の7日間を基準に、直近7日間の中央値を比較します。"
                                      "正の値はマージ時間の短縮です。点を選ぶと日次差分と加速度を確認できます。") +
               f'</p><p>{days[0]} – {days[6]} · {baseline:.1f} h · n={result["baseline_n"]}</p></details></section>')
    return "".join(out)
