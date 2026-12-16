"""Public, source-bound evidence for development-process outcomes.

The curated cases define the question and its scope. GitHub Actions supplies
execution evidence. A job count is never converted into a time saving.
"""
import html
import re
from datetime import datetime, timezone
from http.client import HTTPException
from statistics import median

REPO = "https://github.com/alopex-db/alopex"
SCHEMA = 1
RUNS = {
    "965-pr-ci": (49218962258, 1, "30b98ef3cc856a4428bf79f978e9796c8f644cdb"),
    "965-pr-release": (49218962249, 1, "30b98ef3cc856a4428bf79f978e9796c8f644cdb"),
    "965-pr-compat": (49218962211, 1, "30b98ef3cc856a4428bf79f978e9796c8f644cdb"),
    "965-candidate": (49327761628, 2, "3d485497bb9098559ce1418b9d88ea32f27a8073"),
    "965-candidate-release": (49327761732, 1, "3d485497bb9098559ce1418b9d88ea32f27a8073"),
    "965-candidate-compat": (49327761781, 1, "3d485497bb9098559ce1418b9d88ea32f27a8073"),
    "965-candidate-advisory": (49327761831, 1, "3d485497bb9098559ce1418b9d88ea32f27a8073"),
    "1014-initial-ci": (49720100209, 1, "0011a3163b54ad0f0957ba07d5678e463a193ba6"),
    "1014-initial-release": (49720100320, 1, "0011a3163b54ad0f0957ba07d5678e463a193ba6"),
    "1014-initial-advisory": (49720100440, 1, "0011a3163b54ad0f0957ba07d5678e463a193ba6"),
    "1014-routing-ci": (49721969744, 1, "609f51260a43383f958bb49cda1ad1e30d0ab8b8"),
    "1014-routing-release": (49721969758, 1, "609f51260a43383f958bb49cda1ad1e30d0ab8b8"),
    "1014-routing-advisory": (49721969696, 1, "609f51260a43383f958bb49cda1ad1e30d0ab8b8"),
    "1014-guard-ci": (49735305755, 1, "2659e8123fe90ef69d0f3ac78309bda6ab7937d7"),
    "1014-guard-release": (49735305710, 1, "2659e8123fe90ef69d0f3ac78309bda6ab7937d7"),
    "1014-guard-advisory": (49735305756, 1, "2659e8123fe90ef69d0f3ac78309bda6ab7937d7"),
}
MOVED = ("Clippy (beta)", "Test Suite (ubuntu-latest, beta)",
         "Test Suite (macos-latest, stable)", "Code Coverage",
         "v0.8 Implementation Surface Contract (ubuntu-latest)")
PRODUCT = ("Test Suite (", "Build (", "v0.8 Implementation Surface Contract (",
           "Clippy", "Code Coverage", "Rustfmt", "SQL transaction model",
           "HNSW public harness contract")
PUBLIC_NAMES = ("Change scope", "Process contract", "Security Audit", "CI Success",
                "Delivery workflow contract", "Release report state model",
                "Select advisory measurement from source diff", "measure in read-only job",
                "persist allowlisted public record without diagnostics",
                "persist trusted history and notify")
CONCLUSIONS = {"success", "failure", "skipped", "cancelled", "timed_out",
               "startup_failure", "neutral", "action_required", "stale"}
TRACKED_WORKFLOWS = ("CI", "Release Process Contract")
RUN_STATUSES = {"queued", "in_progress", "waiting", "requested", "pending", "completed"}
EVENTS = {"965-pr-ci": "pull_request", "965-pr-release": "pull_request",
          "965-pr-compat": "pull_request"}


def public_job(job):
    """Allowlist job names, results and timestamps at collection time."""
    name = job.get("name") or ""
    if name not in PUBLIC_NAMES and name not in MOVED and not name.startswith(PRODUCT):
        return None
    # Matrix names can contain arbitrary input. Only retain known labels.
    if name not in PUBLIC_NAMES and name not in MOVED:
        if name.startswith("Clippy") and name not in ("Clippy", "Clippy (beta)"):
            return None
        if name.startswith("Code Coverage") and name != "Code Coverage":
            return None
        if name.startswith(("Rustfmt", "SQL transaction model", "HNSW public harness contract")) and name not in (
                "Rustfmt", "SQL transaction model", "HNSW public harness contract"):
            return None
        if name.startswith("Build (") and name not in (
                "Build (ubuntu-latest)", "Build (macos-latest)", "Build (windows-latest)"):
            return None
        if name.startswith("Test Suite (") and name not in (
                "Test Suite (ubuntu-latest, beta)", "Test Suite (macos-latest, stable)",
                "Test Suite (ubuntu-latest, stable)", "Test Suite (windows-latest, stable)"):
            return None
        if name.startswith("v0.8 Implementation Surface Contract (") and name not in (
                "v0.8 Implementation Surface Contract (ubuntu-latest)",
                "v0.8 Implementation Surface Contract (windows-latest)"):
            return None
    result = job.get("conclusion")
    return {"name": name, "conclusion": result if result in CONCLUSIONS else None,
            "started_at": job.get("started_at"), "completed_at": job.get("completed_at")}


def _all_jobs(fetch, root):
    """Read a complete job inventory for one attempt."""
    jobs, total = [], None
    for page in range(1, 11):
        response = fetch(f"{root}/jobs?per_page=100&page={page}")
        if total is None:
            total = response.get("total_count")
        if not isinstance(total, int) or response.get("total_count") != total:
            raise ValueError("Incomplete job inventory")
        batch = response.get("jobs")
        if not isinstance(batch, list):
            raise ValueError("Missing job inventory")
        jobs.extend(batch)
        if len(jobs) >= total:
            break
        if len(batch) < 100:
            raise ValueError("Incomplete job inventory")
    if len(jobs) != total:
        raise ValueError("Incomplete job inventory")
    return jobs


def read_run(fetch, run_id, attempt=1, expected_sha=None, expected_event=None):
    """Read one exact attempt, requiring complete pagination and matching identity."""
    root = f"actions/runs/{run_id}/attempts/{attempt}"
    run = fetch(root)
    sha = run.get("head_sha")
    event = run.get("event")
    if (run.get("id") != run_id or run.get("run_attempt") != attempt
            or not sha or (expected_sha and sha != expected_sha)
            or (expected_event and event != expected_event)
            or run.get("status") != "completed"):
        raise ValueError("Run identity or completion could not be verified")
    jobs = _all_jobs(fetch, root)
    allowed = [j for job in jobs if (j := public_job(job)) is not None]
    minutes = 0.0
    for job in jobs:
        if job.get("conclusion") == "skipped":
            continue
        try:
            parse = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00"))
            duration = (parse(job["completed_at"]) - parse(job["started_at"])).total_seconds() / 60
            if duration < 0:
                raise ValueError("Invalid job duration")
            minutes += duration
        except (KeyError, TypeError, AttributeError, ValueError):
            minutes = None
            break
    return {"id": run_id, "attempt": attempt, "sha": sha, "event": event,
            "conclusion": run.get("conclusion") if run.get("conclusion") in CONCLUSIONS else None,
            "created_at": run.get("created_at"), "jobs": allowed,
            "job_minutes": round(minutes, 2) if minutes is not None else None}


def collect_outcomes(fetch, previous=None, now=None, recent_limit=30):
    """Refresh public evidence. Retain verified immutable attempts on API errors."""
    old = previous if isinstance(previous, dict) and previous.get("schema") == SCHEMA else {}
    runs = dict(old.get("runs") or {})
    unavailable = []
    for key, (run_id, attempt, sha) in RUNS.items():
        saved = runs.get(key)
        if saved and (saved.get("id"), saved.get("attempt"), saved.get("sha")) == (run_id, attempt, sha):
            continue
        try:
            runs[key] = read_run(fetch, run_id, attempt, sha, EVENTS.get(key, "push"))
        except (RuntimeError, OSError, HTTPException, ValueError, KeyError):
            unavailable.append(key)

    # A bounded series of observed PR CI attempts. Product scope is established
    # from executed product jobs. This is deliberately not the #232 SLO cohort.
    recent = []
    try:
        listing = fetch(f"actions/workflows/ci.yml/runs?event=pull_request&per_page={recent_limit}")
        for run in listing.get("workflow_runs") or []:
            if run.get("event") != "pull_request" or run.get("status") != "completed":
                continue
            rid, attempt = run.get("id"), run.get("run_attempt", 1)
            if not isinstance(rid, int) or not isinstance(attempt, int):
                continue
            key = f"pr-{rid}-{attempt}"
            item = runs.get(key)
            if not item:
                try:
                    item = read_run(fetch, rid, attempt, run.get("head_sha"), "pull_request")
                    runs[key] = item
                except (RuntimeError, OSError, HTTPException, ValueError, KeyError):
                    unavailable.append(key)
                    continue
            recent.append(key)
    except (RuntimeError, OSError, HTTPException, ValueError, KeyError):
        unavailable.append("recent-pr-runs")
        recent = list(old.get("recent") or [])
    try:
        tracked = read_tracked_pr(fetch, 1020, now)
    except (RuntimeError, OSError, HTTPException, ValueError, KeyError):
        unavailable.append("pr-1020")
        tracked = old.get("tracked")
    keep = set(RUNS) | set(recent)
    stamp = (now or datetime.now(timezone.utc)).isoformat()
    return {"schema": SCHEMA, "collected_at": stamp, "runs": {k: v for k, v in runs.items() if k in keep},
            "recent": recent, "recent_limit": recent_limit, "tracked": tracked, "unavailable": unavailable}


def read_tracked_pr(fetch, number, now=None):
    """Record only named workflow status for the exact PR head."""
    pr = fetch(f"pulls/{number}")
    sha = (pr.get("head") or {}).get("sha") or ""
    if not re.fullmatch(r"[0-9a-f]{40}", sha):
        raise ValueError("PR head is unavailable")
    response = fetch(f"actions/runs?head_sha={sha}&event=pull_request&per_page=100")
    if not isinstance(response.get("workflow_runs"), list):
        raise ValueError("PR workflow inventory is unavailable")
    workflows = {}
    for run in response["workflow_runs"]:
        name = run.get("name")
        if (name not in TRACKED_WORKFLOWS or run.get("head_sha") != sha
                or run.get("event") != "pull_request" or name in workflows):
            continue
        rid, attempt = run.get("id"), run.get("run_attempt", 1)
        if not isinstance(rid, int) or not isinstance(attempt, int):
            continue
        status = run.get("status")
        conclusion = run.get("conclusion")
        workflows[name] = {"id": rid, "attempt": attempt,
                           "status": status if status in RUN_STATUSES else "unknown",
                           "conclusion": conclusion if conclusion in CONCLUSIONS else None}
        if name == "CI":
            jobs = _all_jobs(fetch, f"actions/runs/{rid}/attempts/{attempt}")
            if any(j.get("head_sha", sha) != sha or j.get("run_id", rid) != rid
                   or j.get("run_attempt", attempt) != attempt for j in jobs):
                raise ValueError("PR job identity could not be verified")
            groups = {name: [] for name in ("Change scope", "Process contract",
                                           "PR package owner", "Product checks", "CI Success")}
            for job in jobs:
                label = job.get("name") or ""
                group = label if label in groups and label != "Product checks" else None
                if label.startswith(PRODUCT):
                    group = "Product checks"
                if group:
                    result = job.get("conclusion") or job.get("status") or "unknown"
                    groups[group].append(result if result in CONCLUSIONS | RUN_STATUSES else "unknown")
            workflows[name]["job_groups"] = {
                group: next(iter(set(states))) if len(set(states)) == 1 else "mixed"
                for group, states in groups.items() if states
            }
    return {"number": number, "sha": sha, "workflows": workflows,
            "observed_at": (now or datetime.now(timezone.utc)).isoformat()}


def elapsed_minutes(run):
    """Elapsed CI workflow time to its aggregate, including initial wait."""
    if run.get("attempt") != 1:
        return None  # created_at belongs to the original attempt
    jobs = [j for j in run.get("jobs", []) if j["name"] == "CI Success"]
    if len(jobs) != 1 or not jobs[0].get("completed_at") or not run.get("created_at"):
        return None
    try:
        parse = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00"))
        value = (parse(jobs[0]["completed_at"]) - parse(run["created_at"])).total_seconds() / 60
        return round(value, 2) if value >= 0 else None
    except (ValueError, TypeError):
        return None


def pr_series(data):
    """Return comparable definitions with explicit exclusions, newest first."""
    series = []
    for key in data.get("recent") or []:
        run = (data.get("runs") or {}).get(key)
        if not run or run.get("event") != "pull_request":
            continue
        product = any(j["name"].startswith(PRODUCT) and j.get("conclusion") not in (None, "skipped")
                      for j in run.get("jobs", []))
        if not product:
            continue
        created = run.get("created_at") or ""
        series.append({"id": run["id"], "attempt": run["attempt"], "time": elapsed_minutes(run),
                       "conclusion": run.get("conclusion"), "date": created[:10],
                       "created": created})
    return series


def _bi(en, ja):
    return ('<span data-flow-copy="en" lang="en">' + html.escape(en) + '</span>'
            '<span data-flow-copy="ja" lang="ja">' + html.escape(ja) + '</span>')


def _link(path, label):
    return f'<a href="{REPO}/{path}">{html.escape(label)}</a>'


def _run_link(run, label):
    return _link(f"actions/runs/{run['id']}/attempts/{run['attempt']}", label)


def _state(run, names):
    if not run:
        return "unknown"
    jobs = [j for j in run.get("jobs", []) if j["name"] in names]
    if not jobs:
        return "absent"
    states = {j.get("conclusion") or "unknown" for j in jobs}
    return states.pop() if len(states) == 1 else "mixed"


def _badge(state):
    labels = {"success": ("Passed", "成功"), "skipped": ("Skipped", "スキップ"),
              "cancelled": ("Canceled", "中止"), "failure": ("Failed", "失敗"),
              "rejected": ("Rejected", "再利用不可"),
              "queued": ("Queued", "待機中"), "in_progress": ("Running", "実行中"),
              "waiting": ("Waiting", "待機中"), "requested": ("Requested", "要求済み"),
              "pending": ("Pending", "保留"),
              "absent": ("Not listed", "記録なし"), "unknown": ("Unknown", "不明"),
              "mixed": ("Mixed", "混在")}
    en, ja = labels.get(state, (state, state))
    return f'<span class="flow-outcome-state state-{html.escape(state)}">{_bi(en, ja)}</span>'


def _spark(series):
    ordered = list(reversed(series))
    points = [s["time"] for s in ordered if s["time"] is not None and s["conclusion"] == "success"]
    if not points:
        return _bi("Insufficient successful samples", "成功サンプル不足")
    high = max(1, max(points))
    segments, current, dots, ticks = [], [], [], []
    dates = {s["date"] for s in ordered}
    for i, item in enumerate(ordered):
        x = 38 + i * 284 / (len(ordered) - 1) if len(ordered) > 1 else 180
        if i in {0, (len(ordered) - 1) // 2, len(ordered) - 1}:
            label = (item["created"][11:16] if len(dates) == 1
                     else item["date"][5:10])
            anchor = "start" if i == 0 else "end" if i == len(ordered) - 1 else "middle"
            ticks.append(f'<text x="{x:.1f}" y="104" text-anchor="{anchor}">{html.escape(label)}</text>')
        v = item["time"]
        if v is None or item["conclusion"] != "success":
            if current:
                segments.append(current)
                current = []
            dots.append(f'<path class="flow-outcome-missing" d="M{x-3:.1f} 85 l6 6 m0 -6 l-6 6">'
                        f'<title>{html.escape(item["created"])} · {html.escape(item["conclusion"] or "unknown")}'
                        '</title></path>')
            continue
        y = 76 - v * 62 / high
        current.append(f"{x:.1f},{y:.1f}")
        dots.append(f'<a href="{REPO}/actions/runs/{item["id"]}/attempts/{item["attempt"]}">'
                    f'<circle cx="{x:.1f}" cy="{y:.1f}" r="3.2"><title>{v:.1f} min · '
                    f'{html.escape(item["created"])} · #{item["id"]}</title></circle></a>')
    if current:
        segments.append(current)
    paths = "".join('<polyline points="' + " ".join(s) + '" />' for s in segments if len(s) > 1)
    label = _bi(f"{len(points)}/{len(ordered)} eligible runs measured",
                f"対象 {len(ordered)} 件中 {len(points)} 件を計測")
    axis = next(iter(dates)) + " · UTC" if len(dates) == 1 else "UTC"
    return (f'<svg class="flow-outcome-spark" viewBox="0 0 340 112" role="img" '
            f'aria-label="CI elapsed minutes in run creation order">'
            f'<path d="M38 12 V76 H322" class="flow-outcome-axis" />'
            f'<text x="34" y="17" text-anchor="end">{high:.0f}</text>'
            f'<text x="34" y="79" text-anchor="end">0</text>{paths}{"".join(dots)}'
            f'{"".join(ticks)}</svg><small>min · {html.escape(axis)} · {label}</small>')


def _phase_one():
    """Reported representative measurements from #196, with their scope intact."""
    metrics = (
        (("Required CI wall time", "Required CI 経過時間"), 2610, 1192, "43m 30s", "19m 52s"),
        (("Runner time", "ランナー使用時間"), 11962, 6673, "199m 22s", "111m 13s"),
    )
    out = ['<h3>' + _bi("Phase 1 · reported results", "Phase 1 · 報告された改善結果") +
           ' ' + _link("issues/196", "#196") + '</h3>', '<div class="flow-outcome-grid">']
    for (en, ja), before, after, before_label, after_label in metrics:
        reduction = (before - after) / before * 100
        out.append('<article class="flow-outcome-card"><h4>' + _bi(en, ja) + '</h4>'
                   f'<strong class="flow-outcome-value">−{reduction:.1f}%</strong>'
                   '<div class="flow-phase-bars">')
        for label, value, duration, kind in (
                (_bi("Baseline", "基準値"), before, before_label, "baseline"),
                (_bi("Initial production", "本番初期値"), after, after_label, "initial")):
            out.append(f'<div class="flow-phase-row {kind}"><span>{label}</span>'
                       f'<span class="flow-phase-track"><span style="width:{value / before * 100:.2f}%"></span></span>'
                       f'<strong>{duration}</strong></div>')
        out.append('</div></article>')
    out.append('</div><small>' + _bi("Representative measurements reported in #196. Rolling-20 SLO: median ≤25 min, p90 ≤35 min. Assessment pending.",
                                     "#196 の代表報告値です。rolling-20 SLO は中央値 ≤25分、p90 ≤35分。判定は未確定です。")
               + ' ' + _link("issues/232", "#232") + '</small>')
    return out


def _stage_comparison(runs):
    """Compare recorded attempts, preserving distinct stage and workflow scope."""
    pairs = (("CI", "ci"), ("Release Process Contract", "release"),
             ("Compatibility", "compat"), ("Python Performance Advisory", "advisory"))
    rows = []
    for label, key in pairs:
        pr = runs.get("965-pr-" + key)
        candidate = runs.get("965-candidate" if key == "ci" else "965-candidate-" + key)
        rows.append((label, pr, candidate))
    high = max([r["job_minutes"] for _, a, b in rows for r in (a, b)
                if r and r.get("job_minutes") is not None] or [1]) or 1
    out = ['<h3 id="observed-work">' + _bi("Observed work by workflow", "ワークフロー別の実行量") + '</h3>',
           '<div class="flow-outcome-table"><table><thead><tr><th scope="col">' + _bi("Workflow", "ワークフロー") + '</th><th scope="col">' +
           _bi("PR attempt", "PR の試行") + '</th><th scope="col">' + _bi("Candidate attempt", "候補統合の試行") +
           '</th></tr></thead><tbody>']
    for label, pr, candidate in rows:
        out.append('<tr><th scope="row">' + html.escape(label) + '</th>')
        for run in (pr, candidate):
            if not run or run.get("job_minutes") is None:
                out.append('<td>' + _badge("unknown") + '</td>')
                continue
            minutes = run["job_minutes"]
            out.append(f'<td><span class="flow-outcome-bar" style="--bar:{100 * minutes / high:.2f}%"></span>'
                       f'{minutes:.1f} min · ' + _run_link(run, f'#{run["id"]} / {run["attempt"]}') + '</td>')
        out.append('</tr>')
    out.append('</tbody></table></div><small>' +
               _bi("Sum of job elapsed minutes in each recorded attempt. Different stages and scopes. "
                   "Other attempts and unlisted workflows are excluded. These values do not establish net savings.",
                   "各試行のジョブ経過分の合計です。工程と対象範囲は異なります。別試行と未掲載のワークフローは含みません。"
                   "この比較から純削減量は判断できません。") + '</small>')
    return out


def _product_jobs(run):
    if not run:
        return _badge("unknown")
    jobs = [j for j in run.get("jobs", []) if j["name"].startswith(PRODUCT)]
    if not jobs or any(j.get("conclusion") is None for j in jobs):
        return _badge("unknown")
    executed = sum(j["conclusion"] != "skipped" for j in jobs)
    return f'{executed} ' + _bi("recognized executions", "認識済みの実行数")


def render_outcomes(data, events=()):
    data = data if isinstance(data, dict) and data.get("schema") == SCHEMA else {}
    runs = data.get("runs") or {}
    series = pr_series(data)
    out = ['<section id="process-outcomes" class="flow-outcomes">',
           '<h2>' + _bi("Development process outcomes", "開発プロセスの改善成果") + '</h2>']
    out.extend(_phase_one())
    out.extend([
           '<div class="flow-outcome-grid">',
           '<article class="flow-outcome-card"><h3>' + _bi("PR CI elapsed · median", "PR の CI 経過時間・中央値") + '</h3>'])
    values = [s["time"] for s in series if s["time"] is not None and s["conclusion"] == "success"]
    if values:
        out.append(f'<strong class="flow-outcome-value">{median(values):.1f} min</strong>')
    else:
        out.append(_badge("unknown"))
    out.append(_spark(series))
    limit = int(data.get("recent_limit") or 30)
    out.append('<small>' + _bi(f"CI creation to CI Success, successful first attempts with recognized product checks. Latest {limit} PR runs examined.",
                                f"製品向けの検証を実行した初回成功試行の CI 作成から CI Success まで。直近 {limit} 実行を調査。") + '</small>')
    out.append('<small>' + _bi("The #232 rolling-20 SLO population is not yet verified.",
                                "#232 の rolling-20 SLO と同じ対象かは未確認です。") + ' ' +
               _link("issues/232", "#232") + '</small></article>')
    out.append('<article class="flow-outcome-card"><h3>' + _bi("PR and candidate verification", "PR と候補統合の検証") + '</h3>')
    candidate = runs.get("965-candidate")
    if candidate:
        actual = {j["name"]: j.get("conclusion") for j in candidate["jobs"]}
        passed = sum(actual.get(name) == "success" for name in MOVED)
        out.append(f'<strong class="flow-outcome-value">{passed}/{len(MOVED)}</strong>')
        out.append('<ul class="flow-outcome-checks">' + "".join(
            '<li><span>' + html.escape(n) + '</span>' + _badge(actual.get(n) or "unknown") + '</li>'
            for n in MOVED) + '</ul>')
        out.append('<small>' + _bi("Moved checks passed on the recorded candidate", "移動した検証の候補統合での成功数")
                   + ' · ' + _run_link(candidate, "CI #49327761628") + '</small>')
    else:
        out.append(_badge("unknown"))
    out.append('<small>' + _bi("Net time and runner savings require matched PR and candidate runs.",
                                "時間とランナー使用量の純削減には比較可能な PR・候補実行が必要です。")
               + ' ' + _link("issues/965", "#965") + '</small></article>')
    out.append('</div>')
    out.extend(_stage_comparison(runs))
    out.append('<h3>' + _bi("Process-only routing", "プロセス変更の実行経路") + '</h3>')
    out.append('<div class="flow-outcome-table"><table><thead><tr>' +
               "".join('<th scope="col">' + _bi(a, b) + '</th>' for a, b in (
                   ("Main SHA", "main SHA"), ("CI", "CI"), ("Product jobs", "製品ジョブ"), ("Release contracts", "リリース契約"),
                   ("Advisory measurement", "アドバイザリ計測"))) + '</tr></thead><tbody>')
    for prefix, sha in (("initial", "0011a316"), ("routing", "609f5126"), ("guard", "2659e812")):
        ci, release, advisory = (runs.get(f"1014-{prefix}-{kind}") for kind in ("ci", "release", "advisory"))
        ci_state = _state(ci, ("Process contract", "CI Success"))
        release_state = _state(release, ("Delivery workflow contract", "Release report state model"))
        adv_state = "cancelled" if advisory and advisory.get("conclusion") == "cancelled" else _state(advisory, ("measure in read-only job",))
        out.append('<tr><th scope="row"><code>' + sha + '</code></th><td>' +
                   _badge(ci_state) + (' ' + _run_link(ci, "CI") if ci else "") + '</td><td>' +
                   _product_jobs(ci) + '</td><td>' +
                   _badge(release_state) + (' ' + _run_link(release, "Run") if release else "") + '</td><td>' +
                   _badge(adv_state) + (' ' + _run_link(advisory, "Run") if advisory else "") + '</td></tr>')
    out.append('</tbody></table></div><small>' + _bi("Each row is an exact main SHA. Canceled and skipped are distinct.",
               "各行は特定の main SHA です。中止とスキップを区別します。") + ' ' + _link("issues/1014", "#1014") + '</small>')
    out.append('<h3>' + _bi("Published release reuse", "公開リリース検証の再利用") + '</h3>')
    out.append('<div class="flow-outcome-table"><table><tbody><tr><th scope="row">v0.8.17</th><td>' +
               _badge("rejected") + '</td><td>' +
               _bi("Packaged test input differs", "配布クレート内のテストが異なる") +
               ' <a href="' + REPO + '/issues/1019#issuecomment-7764656084">#1019</a></td></tr><tr><th scope="row">' +
               _bi("First eligible merge", "最初の適格な統合") + '</th><td>' + _badge("unknown") + '</td><td>' +
               _bi("Hosted evidence pending in the reviewed issue", "調査時点では GitHub Actions の実証待ち") +
               ' ' + _link("issues/1019", "#1019") + '</td></tr></tbody></table></div>')
    out.append('<h3>' + _bi("Verification by domain", "担当領域別の検証") + ' ' +
               _link("pull/1020", "#1020") + '</h3>')
    tracked = data.get("tracked") or {}
    if tracked.get("sha"):
        out.append('<div class="flow-outcome-table"><table><thead><tr><th scope="col">SHA</th>' +
                   '<th scope="col">' + _bi("Workflow", "ワークフロー") + '</th><th scope="col">' +
                   _bi("Status", "状態") + '</th></tr></thead><tbody>')
        for name in TRACKED_WORKFLOWS:
            run = (tracked.get("workflows") or {}).get(name)
            state = (run.get("conclusion") or run.get("status") or "unknown") if run else "unknown"
            out.append('<tr><th scope="row"><code>' + html.escape(tracked["sha"][:8]) +
                       '</code></th><td>' + html.escape(name) + '</td><td>' + _badge(state) +
                       (' ' + _run_link(run, "Run") if run else "") + '</td></tr>')
        out.append('</tbody></table></div>')
        if tracked.get("observed_at"):
            out.append('<small>' + _bi("PR status observed", "PR 状態の観測日時") + ' · ' +
                       html.escape(tracked["observed_at"]) + '</small>')
        groups = ((tracked.get("workflows") or {}).get("CI") or {}).get("job_groups") or {}
        if groups:
            out.append('<ul class="flow-outcome-checks">')
            for name in ("Change scope", "Process contract", "PR package owner", "Product checks", "CI Success"):
                if name in groups:
                    label = _bi("Product checks", "製品向け検証") if name == "Product checks" else html.escape(name)
                    out.append('<li><span>' + label + '</span>' + _badge(groups[name]) + '</li>')
            out.append('</ul>')
    else:
        out.append(_badge("unknown"))
    out.append('<small>' + _bi("PR workflow status does not prove domain-level savings or a successful main release reuse.",
                               "PR の成功だけでは担当領域別の削減量や main での再利用成功は確定できません。") +
               ' ' + _link("issues/1019", "#1019") + '</small>')
    if data.get("unavailable"):
        out.append('<small>' + _bi("Some evidence could not be refreshed.", "一部の証拠を更新できませんでした。") + '</small>')
    if data.get("collected_at"):
        out.append('<small>' + _bi("Evidence collected", "証拠の収集日時") + ' · ' +
                   html.escape(data["collected_at"]) + '</small>')
    known = {965, 966, 1014, 1016, 1017, 1018, 1019, 1020}
    other = [e for e in events if e.get("number") not in known and e.get("issue_number") not in known]
    if other:
        out.append('<details><summary>' + _bi("Other recorded changes", "その他の記録済み施策") + '</summary><ul>')
        for e in reversed(other):
            url = e.get("url") or ""
            if url.startswith(REPO + "/"):
                out.append(f'<li><a href="{html.escape(url, quote=True)}">#{int(e["number"])}</a> ' +
                           _bi("Outcome not assessed", "成果未評価") + '</li>')
        out.append('</ul></details>')
    out.append('</section>')
    return out + [""]
