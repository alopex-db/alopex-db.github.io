"""Render public aggregate development metrics for the existing Pages build."""
import argparse
import json
import math
import os
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path
from statistics import median
from urllib.parse import urlencode
from urllib.request import Request, urlopen

API = "https://api.github.com/repos/alopex-db/alopex/"
UTC = timezone.utc
BUILD_LABELS = {f"Build ({label}-latest)" for label in ("ubuntu", "macos", "windows")}


def get(path):
    headers = {"Accept": "application/vnd.github+json"}
    if os.getenv("GITHUB_TOKEN"):
        headers["Authorization"] = "Bearer " + os.environ["GITHUB_TOKEN"]
    with urlopen(Request(API + path, headers=headers), timeout=60) as response:
        return json.load(response)


def pages(fetch, path, params, key=None):
    page = 1
    while True:
        data = fetch(path + "?" + urlencode({**params, "per_page": 100, "page": page}))
        rows = data[key] if key else data
        yield from rows
        if len(rows) < 100:
            break
        page += 1


def instant(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def hours(start, end):
    return (instant(end) - instant(start)).total_seconds() / 3600


def latency(values):
    if not values:
        return "—"
    values = sorted(values)
    return f"{median(values):.1f} / {values[math.ceil(.9 * len(values)) - 1]:.1f}"


def build_wait(job, ready, now):
    """Job creation and completed prerequisites bound the earliest eligibility."""
    if job["name"] not in BUILD_LABELS or job["conclusion"] == "skipped":
        return None
    if not job.get("created_at") or ready is None:
        return None
    eligible = max(instant(job["created_at"]), ready)
    if job["runner_id"]:
        start = next((instant(s["started_at"]) for s in job["steps"]
                      if s["started_at"] and s["conclusion"] != "skipped"), None)
        if start is None:
            return None
        category, stop = "allocated", start
    elif job["conclusion"] == "cancelled" and not job["steps"]:
        category, stop = "cancelled", instant(job["completed_at"])
    elif job["status"] == "queued":
        category, stop = "waiting", now
    else:
        return None
    if stop < eligible:
        return None
    return category, (stop - eligible).total_seconds() / 3600


def collect(now, fetch=get):
    end = now.replace(hour=0, minute=0, second=0, microsecond=0)
    days = [(end - timedelta(days=n)).date().isoformat() for n in range(7, 0, -1)]
    counts = {d: Counter() for d in days}
    times = {d: [] for d in days}
    seen = set()
    for pr in pages(fetch, "pulls", {"state": "all", "sort": "updated", "direction": "desc"}):
        if pr["updated_at"][:10] < days[0]:
            break
        if pr["number"] in seen:
            continue
        seen.add(pr["number"])
        for field, metric in (("created_at", "opened"), ("merged_at", "merged")):
            day = (pr[field] or "")[:10]
            if day in counts:
                counts[day][metric] += 1
                if metric == "merged":
                    times[day].append(hours(pr["created_at"], pr[field]))
                    counts[day]["main"] += pr["base"]["ref"] == "main"
        closed = (pr["closed_at"] or "")[:10]
        if closed in counts and not pr["merged_at"]:
            counts[closed]["closed"] += 1
    open_prs = {p["number"]: p for p in pages(fetch, "pulls", {"state": "open"})}
    ages = [(now - instant(p["created_at"])).total_seconds() / 3600 for p in open_prs.values()]
    waits = {}
    for day in [*days, end.date().isoformat()]:
        params = {"created": day}
        runs = list(pages(fetch, "actions/runs", params, "workflow_runs"))
        if len(runs) >= 1000:
            raise ValueError("GitHub search result cap reached")
        for run in {r["id"]: r for r in runs}.values():
            if day in counts:
                counts[day]["repo_runs"] += 1
                counts[day]["repo_retries"] += run["run_attempt"] - 1
            if run["path"] != ".github/workflows/ci.yml":
                continue
            c = counts.get(day, Counter())
            c["runs"] += 1
            c["retries"] += run["run_attempt"] - 1
            c["pending"] += run["status"] != "completed"
            c["failed"] += run["conclusion"] == "failure"
            jobs = list(pages(fetch, f"actions/runs/{run['id']}/jobs", {"filter": "all"}, "jobs"))
            scopes = {j["run_attempt"]: instant(j["completed_at"]) for j in jobs
                      if j["name"] == "Change scope" and j["conclusion"] == "success"}
            handled = set()
            for job in sorted(jobs, key=lambda j: j["run_attempt"]):
                # GitHub can copy completed jobs into a retry with a new id and old times.
                identity = (job["name"], job["started_at"], job["completed_at"])
                if identity in handled or (job["completed_at"] and job.get("created_at")
                                           and instant(job["completed_at"]) < instant(job["created_at"])):
                    continue
                handled.add(identity)
                wait = build_wait(job, scopes.get(job["run_attempt"]), now)
                if wait and (day in counts or wait[0] == "waiting"):
                    if wait[0] != "waiting":
                        c["wait_" + wait[0]] += wait[1]
                    key = (job["name"][7:-1], wait[0])
                    waits.setdefault(key, []).append(wait[1])
                if not wait and day in counts and job["name"] in BUILD_LABELS and job["conclusion"] != "skipped":
                    waits.setdefault((job["name"][7:-1], "unknown"), []).append(None)
                if job["conclusion"] == "cancelled" and not job["runner_id"]:
                    c["unassigned"] += 1
                steps = [s for s in job["steps"] if s["started_at"] and s["completed_at"]
                         and s["conclusion"] != "skipped"]
                if steps and job["runner_id"]:
                    c["hours"] += hours(min(s["started_at"] for s in steps),
                                        max(s["completed_at"] for s in steps))
    return counts, times, ages, waits


def render(now, fetch=get):
    counts, times, ages, waits = collect(now, fetch)
    lines = ["# Development flow", "",
             "Repository: [alopex-db/alopex](https://github.com/alopex-db/alopex). "
             f"Observed {now:%Y-%m-%d %H:%M} UTC. Seven complete UTC days. Scheduled daily at 02:23 UTC; the displayed timestamp is the last successful collection.", "",
             f"**Open pull requests at observation: {len(ages)}.** "
             f"Open age, median / P90: {latency(ages)} hours. "
             f"Open at least 7 days: {sum(a >= 168 for a in ages)}.", "",
             "## Pull request flow", "",
             "| UTC date | Opened | Merged | Into main | Closed unmerged | Change in merges/day | Open to merge, median / P90 (h) |",
             "|---|---:|---:|---:|---:|---:|---:|"]
    previous = None
    for d, c in counts.items():
        delta = "—" if previous is None else f"{c['merged'] - previous:+d}"
        lines.append(f"| {d} | {c['opened']} | {c['merged']} | {c['main']} | {c['closed']} | {delta} | {latency(times[d])} |")
        previous = c["merged"]
    lines.extend(["", "Latency uses creation to merge, including draft time, grouped by merge date. "
                  "P90 uses nearest rank. A dash means no observation. Merges include candidate and stacked branches; "
                  "they measure integration activity, not accepted features.", "",
                  "## GitHub Actions usage", "",
                  "Repository totals cover all workflows. The remaining columns cover the core CI workflow.", "", "[CI workflow and runs](https://github.com/alopex-db/alopex/actions/workflows/ci.yml). "
                  "Runs are grouped by their original creation date; retries and job time include all attempts observed. "
                  "Job-hours sum the first-to-last completed step interval on each assigned job. Parallel jobs count separately. "
                  "Queue time and hosted-runner billing are outside this measure. Pending runs can still add time.", "",
                  "| UTC date | All runs | All retries | Core runs | Core retries | Failed core runs | Pending core runs | Cancelled unallocated core jobs | Core job-hours |",
                  "|---|---:|---:|---:|---:|---:|---:|---:|---:|"])
    for d, c in counts.items():
        lines.append(f"| {d} | {c['repo_runs']} | {c['repo_retries']} | {c['runs']} | {c['retries']} | {c['failed']} | {c['pending']} | {c['unassigned']} | {c['hours']:.2f} |")
    lines.extend(["", "## Native build runner wait", "",
                  "For Build jobs downstream of Change scope, estimated wait starts at the later of job creation "
                  "and scope success. For allocated jobs it ends at the first recorded step, so runner setup can be included. "
                  "A cancellation before allocation ends at cancellation. Still-queued jobs are measured to the observation time. "
                  "Completed samples use the seven displayed run cohorts; the current queue also includes today's cohort; older runs are outside this window. "
                  "Unknown samples lack the prerequisite or timestamp needed for classification and are excluded from durations. Queue-hours sum parallel waits, not elapsed PR delay.", "",
                  "| Runner label | Allocated jobs | Wait median / P90 (h) | Cancelled unallocated | Wait lost to cancellation (job-h) | Waiting now | Oldest current wait (h) | Unknown samples |",
                  "|---|---:|---:|---:|---:|---:|---:|---:|"])
    for label in sorted({key[0] for key in waits}):
        allocated = waits.get((label, "allocated"), [])
        cancelled = waits.get((label, "cancelled"), [])
        waiting = waits.get((label, "waiting"), [])
        unknown = len(waits.get((label, "unknown"), []))
        oldest = f"{max(waiting):.2f}" if waiting else "—"
        lines.append(f"| {label} | {len(allocated)} | {latency(allocated)} | {len(cancelled)} | {sum(cancelled):.2f} | {len(waiting)} | {oldest} | {unknown} |")
    lines.extend(["", "### Queue time by CI run creation date", "",
                  "| UTC date | Wait before allocated builds (job-h) | Wait before cancelled builds (job-h) |",
                  "|---|---:|---:|"])
    for d, c in counts.items():
        lines.append(f"| {d} | {c['wait_allocated']:.2f} | {c['wait_cancelled']:.2f} |")
    peak = max(1, max(c["wait_allocated"] + c["wait_cancelled"] for c in counts.values()))
    lines.extend(["", "Total observed wait for finished native builds (job-hours):", "", "<ul>"])
    for d, c in counts.items():
        value = c["wait_allocated"] + c["wait_cancelled"]
        lines.append(f'<li>{d} <meter aria-label="Finished build wait on {d}" '
                     f'min="0" max="{peak:.4f}" value="{value:.4f}"></meter> {value:.1f} h</li>')
    lines.append("</ul>")
    return "\n".join(lines) + "\n"


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.write_text(render(datetime.now(UTC)), encoding="utf-8")
