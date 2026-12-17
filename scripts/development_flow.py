"""Collect, store, backfill, and render public development flow metrics."""
import argparse
import html
import http.client
import json
import math
import os
import re
import sys
import tempfile
import time
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from statistics import median
from urllib.parse import urlencode
from urllib.parse import urlsplit
from urllib.request import urlopen

try:
    from . import flow_improvement, flow_measurements, flow_review_context, flow_slices_view
except ImportError:
    import flow_improvement
    import flow_measurements
    import flow_review_context
    import flow_slices_view

OWNER = "alopex-db"
REPO = "alopex"
API = f"https://api.github.com/repos/{OWNER}/{REPO}/"
REPO_WEB = f"https://github.com/{OWNER}/{REPO}"
UTC = timezone.utc
BUILD_LABELS = {f"Build ({label}-latest)" for label in ("ubuntu", "macos", "windows")}
RUNNER_LABELS = ("macos-latest", "ubuntu-latest", "windows-latest")
SERIES_STYLES = (
    ("var(--flow-series-1)", ""),
    ("var(--flow-series-2)", "6 3"),
    ("var(--flow-series-3)", "2 3"),
)
DEFAULT_PR_START = "2025-12-30"
DEFAULT_CI_START = "2026-06-28"
DEFINITION_VERSION = 1
REVIEW_REQUEST_LIMIT = 200
FAILED_JOB_GROUPS = (
    "Change scope", "Process contract", "Rustfmt", "Clippy", "Test Suite",
    "Build", "Code Coverage", "Security Audit", "SQL transaction model",
)
CLOSING_RE_TEMPLATE = r"(?i)\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#{number}\b"


class BudgetExhausted(Exception):
    """Raised before making an API request that would exceed the run budget."""


class GitHubClient:
    """Persistent HTTPS client for api.github.com with transient retry support."""

    def __init__(self, token=None, timeout=60):
        self.token = token if token is not None else os.getenv("GITHUB_TOKEN")
        self.timeout = timeout
        self._conn = None

    def _connect(self):
        if self._conn is not None:
            self._conn.close()
        self._conn = http.client.HTTPSConnection("api.github.com", timeout=self.timeout)

    def close(self):
        if self._conn is not None:
            self._conn.close()
            self._conn = None

    def download_artifact(self, artifact_id):
        """Fetch a public archive without forwarding the API token to storage."""
        if not isinstance(artifact_id, int) or artifact_id <= 0:
            raise ValueError("Invalid artifact ID")
        conn = http.client.HTTPSConnection("api.github.com", timeout=self.timeout)
        headers = {"Accept": "application/vnd.github+json", "User-Agent": "alopex-development-flow"}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        try:
            conn.request("GET", f"/repos/{OWNER}/{REPO}/actions/artifacts/{artifact_id}/zip", headers=headers)
            response = conn.getresponse()
            location = response.getheader("Location")
            response.read()
            if response.status != 302 or not location:
                raise RuntimeError(f"Artifact download returned HTTP {response.status}")
        finally:
            conn.close()
        url = urlsplit(location)
        if url.scheme != "https" or not url.hostname or url.username or url.password:
            raise ValueError("Invalid artifact redirect")
        with urlopen(location, timeout=self.timeout) as archive:
            data = archive.read(16 * 1024 * 1024 + 1)
        if len(data) > 16 * 1024 * 1024:
            raise ValueError("Artifact exceeds size limit")
        return data

    def __call__(self, path):
        if path.startswith("https://"):
            prefix = "https://api.github.com"
            target = path[len(prefix):] if path.startswith(prefix) else path
        else:
            target = f"/repos/{OWNER}/{REPO}/{path.lstrip('/')}"
        headers = {
            "Accept": "application/vnd.github+json",
            "User-Agent": "alopex-development-flow",
        }
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"

        last_err = None
        for attempt in range(3):
            if self._conn is None:
                self._connect()
            try:
                self._conn.request("GET", target, headers=headers)
                response = self._conn.getresponse()
                body = response.read()
                if response.status in (500, 502, 503, 504) and attempt < 2:
                    time.sleep(0.5 * (attempt + 1))
                    self._connect()
                    continue
                if response.status >= 400:
                    msg = body.decode("utf-8", errors="replace")[:300]
                    raise RuntimeError(f"GitHub API {response.status} on {target}: {msg}")
                return json.loads(body.decode("utf-8"))
            except (http.client.HTTPException, OSError) as exc:
                last_err = exc
                self._connect()
                if attempt == 2:
                    raise
                time.sleep(0.5 * (attempt + 1))
        raise last_err


_DEFAULT_CLIENT = None


def get(path):
    """Fetch a JSON resource relative to the alopex repository API."""
    global _DEFAULT_CLIENT
    if _DEFAULT_CLIENT is None:
        _DEFAULT_CLIENT = GitHubClient()
    return _DEFAULT_CLIENT(path)


def download_artifact(artifact_id):
    if _DEFAULT_CLIENT is None:
        get("branches/main")
    return _DEFAULT_CLIENT.download_artifact(artifact_id)


class RequestBudget:
    """Wrap a fetch callable and enforce an upper bound on request count."""

    def __init__(self, fetch, limit):
        self.fetch = fetch
        self.limit = limit
        self.used = 0

    def __call__(self, path):
        if self.limit is not None and self.used >= self.limit:
            raise BudgetExhausted(f"API request budget exhausted ({self.used}/{self.limit})")
        self.used += 1
        return self.fetch(path)


def pages(fetch, path, params, key=None):
    """Iterate paginated GitHub REST results."""
    page = 1
    while True:
        data = fetch(path + "?" + urlencode({**params, "per_page": 100, "page": page}))
        rows = data[key] if key else data
        yield from rows
        if len(rows) < 100:
            break
        page += 1


def instant(value):
    """Parse an ISO-8601 UTC timestamp."""
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def hours(start, end):
    """Return elapsed hours between two ISO-8601 timestamps."""
    return (instant(end) - instant(start)).total_seconds() / 3600


def p90(values):
    """Return nearest-rank 90th percentile of a non-empty sequence."""
    ordered = sorted(values)
    return ordered[math.ceil(0.9 * len(ordered)) - 1]


def latency_stats(values):
    """Return (median, p90) floats for a sequence or (None, None) if empty."""
    if not values:
        return None, None
    ordered = sorted(values)
    return median(ordered), ordered[math.ceil(0.9 * len(ordered)) - 1]


def latency(values):
    """Format median / P90 latency string."""
    med, ninety = latency_stats(values)
    if med is None:
        return "—"
    return f"{med:.1f} / {ninety:.1f}"


def _round4(value):
    return round(float(value), 4)


def _date_range(start_str, end_str):
    start_d = date.fromisoformat(start_str)
    end_d = date.fromisoformat(end_str)
    out = []
    cur = start_d
    while cur <= end_d:
        out.append(cur.isoformat())
        cur += timedelta(days=1)
    return out


def build_wait(job, ready, now):
    """Job creation and completed prerequisites bound the earliest eligibility."""
    if job["name"] not in BUILD_LABELS or job["conclusion"] == "skipped":
        return None
    if not job.get("created_at") or ready is None:
        return None
    eligible = max(instant(job["created_at"]), ready)
    if job["runner_id"]:
        start = next((instant(s["started_at"]) for s in job.get("steps") or []
                      if s.get("started_at") and s.get("conclusion") != "skipped"), None)
        if start is None:
            return None
        category, stop = "allocated", start
    elif job["conclusion"] == "cancelled" and not (job.get("steps") or []):
        if not job.get("completed_at"):
            return None
        category, stop = "cancelled", instant(job["completed_at"])
    elif job["status"] == "queued":
        category, stop = "waiting", now
    else:
        return None
    if stop < eligible:
        return None
    return category, (stop - eligible).total_seconds() / 3600


def _dedup_run_jobs(jobs):
    """Deduplicate jobs copied across retry attempts and skip invalid timestamps."""
    handled = set()
    kept = []
    for job in sorted(jobs, key=lambda j: j.get("run_attempt", 1)):
        identity = (job["name"], job.get("started_at"), job.get("completed_at"))
        if identity in handled or (
            job.get("completed_at")
            and job.get("created_at")
            and instant(job["completed_at"]) < instant(job["created_at"])
        ):
            continue
        handled.add(identity)
        kept.append(job)
    return kept


def _compute_open_eod(prs_by_number, day):
    count = 0
    for pr in prs_by_number.values():
        if pr["created_at"][:10] > day:
            continue
        closed_at = pr.get("closed_at") or pr.get("merged_at")
        if closed_at is None or closed_at[:10] > day:
            count += 1
    return count


def failed_job_group(name):
    """Map public CI job names to a fixed set of publishable groups."""
    for group in FAILED_JOB_GROUPS:
        if name == group or name.startswith(group + " ("):
            return group
    return "Other"


def first_external_review(reviews, pr):
    """Return the first submitted human review from someone other than the author.

    None means no qualifying review. An unidentifiable submitted reviewer makes
    the result unavailable, since it could be the first qualifying review.
    """
    author = ((pr.get("user") or {}).get("login") or "").casefold()
    times = []
    for review in reviews:
        submitted = review.get("submitted_at")
        if not submitted or review.get("state") == "PENDING":
            continue
        user = review.get("user") or {}
        if user.get("type") == "Bot":
            continue
        login = (user.get("login") or "").casefold()
        if not login or not author or user.get("type") != "User":
            raise ValueError("Review author cannot be classified")
        if login == author:
            continue
        timestamp = instant(submitted)
        if timestamp < instant(pr["created_at"]) or (
            pr.get("merged_at") and timestamp > instant(pr["merged_at"])
        ):
            continue
        times.append(timestamp)
    return min(times) if times else None


def collect_review_metrics(fetch, open_prs, merged_prs, now, days, request_limit=REVIEW_REQUEST_LIMIT):
    """Collect first-review latency and current queue without storing reviewer identities.

    Open non-draft PRs are checked before merged PRs. A failed request or exhausted
    budget leaves remaining PRs unknown, preserving the distinction from no review.
    """
    budget = RequestBudget(fetch, request_limit)
    daily = {day: {"hours": [], "without_review": 0, "unknown": 0} for day in days}
    queue = {"draft": 0, "awaiting_first_review": 0, "reviewed": 0, "unknown": 0}
    waiting = []
    candidates = []
    for pr in sorted(open_prs.values(), key=lambda p: p["number"]):
        if pr.get("draft"):
            queue["draft"] += 1
        else:
            candidates.append(("open", pr))
    for pr in sorted(merged_prs, key=lambda p: p["merged_at"], reverse=True):
        if pr["merged_at"][:10] in daily:
            candidates.append(("merged", pr))

    unavailable = False
    for kind, pr in candidates:
        review = None
        known = not unavailable
        if known:
            try:
                reviews = list(pages(budget, f"pulls/{pr['number']}/reviews", {}))
                review = first_external_review(reviews, pr)
            except (BudgetExhausted, RuntimeError, OSError, http.client.HTTPException):
                unavailable = True
                known = False
            except (ValueError, KeyError, TypeError):
                known = False
        if kind == "open":
            if not known:
                queue["unknown"] += 1
            elif review is None:
                queue["awaiting_first_review"] += 1
                age = max(0.0, (now - instant(pr["created_at"])).total_seconds() / 3600)
                waiting.append({"number": pr["number"], "age_hours": _round4(age)})
            else:
                queue["reviewed"] += 1
        else:
            row = daily[pr["merged_at"][:10]]
            if not known:
                row["unknown"] += 1
            elif review is None:
                row["without_review"] += 1
            else:
                row["hours"].append(_round4((review - instant(pr["created_at"])).total_seconds() / 3600))
    return {
        "daily": daily,
        "queue": {
            **queue,
            "waiting": sorted(waiting, key=lambda p: p["number"]),
        },
        "requests_used": budget.used,
    }


def _collect_day_ci(fetch, day, now, include_waiting=False, require_computability=False):
    """Collect CI run, job-hour, and native-wait metrics for a single UTC day."""
    runs = list(pages(fetch, "actions/runs", {"created": day}, "workflow_runs"))
    if len(runs) >= 1000:
        raise ValueError(f"GitHub search result cap reached on {day}")

    counts = Counter()
    daily_waits = {}
    waiting_samples = {}
    all_dedup_jobs = []
    core_runs = 0
    failed_jobs = Counter()
    completed_jobs = Counter()
    failed_runs = {}
    failed_jobs_complete = True

    for run in {r["id"]: r for r in runs}.values():
        counts["repo_runs"] += 1
        counts["repo_retries"] += run.get("run_attempt", 1) - 1
        if run.get("path") != ".github/workflows/ci.yml":
            continue
        core_runs += 1
        counts["runs"] += 1
        counts["retries"] += run.get("run_attempt", 1) - 1
        counts["pending"] += run.get("status") != "completed"
        counts["failed"] += run.get("conclusion") == "failure"

        jobs = list(pages(fetch, f"actions/runs/{run['id']}/jobs", {"filter": "all"}, "jobs"))
        if not jobs:
            failed_jobs_complete = False
        scopes = {
            j.get("run_attempt", 1): instant(j["completed_at"])
            for j in jobs
            if j["name"] == "Change scope" and j.get("conclusion") == "success" and j.get("completed_at")
        }
        dedup_jobs = _dedup_run_jobs(jobs)
        all_dedup_jobs.extend(dedup_jobs)
        for job in dedup_jobs:
            group = failed_job_group(job.get("name") or "")
            if job.get("conclusion") in ("success", "failure", "timed_out", "startup_failure"):
                completed_jobs[group] += 1
            if job.get("conclusion") in ("failure", "timed_out", "startup_failure"):
                failed_jobs[group] += 1
                ids = failed_runs.setdefault(group, [])
                if run["id"] not in ids and len(ids) < 3:
                    ids.append(run["id"])
            wait = build_wait(job, scopes.get(job.get("run_attempt", 1)), now)
            if wait:
                cat, dur = wait
                label = job["name"][7:-1]
                if cat == "waiting":
                    if include_waiting:
                        waiting_samples.setdefault(label, []).append(dur)
                else:
                    counts["wait_" + cat] += dur
                    daily_waits.setdefault(label, {"allocated": [], "cancelled": [], "unknown": 0})
                    daily_waits[label][cat].append(dur)
            elif job["name"] in BUILD_LABELS and job.get("conclusion") != "skipped":
                label = job["name"][7:-1]
                daily_waits.setdefault(label, {"allocated": [], "cancelled": [], "unknown": 0})
                daily_waits[label]["unknown"] += 1

            if job.get("conclusion") == "cancelled" and not job.get("runner_id"):
                counts["unassigned"] += 1

            steps = [
                s for s in (job.get("steps") or [])
                if s.get("started_at") and s.get("completed_at") and s.get("conclusion") != "skipped"
            ]
            if steps and job.get("runner_id"):
                counts["hours"] += hours(
                    min(s["started_at"] for s in steps),
                    max(s["completed_at"] for s in steps),
                )

    steps_computable = True
    scope_computable = True
    if require_computability and core_runs > 0:
        assigned_done = [
            j for j in all_dedup_jobs
            if j.get("runner_id")
            and j.get("status") == "completed"
            and j.get("conclusion") not in ("skipped", "cancelled")
        ]
        target_jobs = assigned_done or [
            j for j in all_dedup_jobs
            if j.get("runner_id") and j.get("status") == "completed" and j.get("conclusion") != "skipped"
        ]
        steps_computable = failed_jobs_complete and counts["pending"] == 0
        if target_jobs:
            steps_computable = steps_computable and all(
                any(s.get("started_at") and s.get("completed_at") and s.get("conclusion") != "skipped"
                    for s in (j.get("steps") or []))
                for j in target_jobs
            )
        elif any(j.get("runner_id") for j in all_dedup_jobs):
            steps_computable = False

        has_scope = any(j["name"] == "Change scope" for j in all_dedup_jobs)
        assigned_builds = [
            j for j in all_dedup_jobs
            if j["name"] in BUILD_LABELS and j.get("conclusion") != "skipped" and j.get("runner_id")
        ]
        build_steps_ok = not assigned_builds or any(j.get("steps") for j in assigned_builds)
        scope_computable = has_scope and steps_computable and build_steps_ok

    return {
        "counts": counts,
        "daily_waits": daily_waits,
        "waiting_samples": waiting_samples,
        "steps_computable": steps_computable,
        "scope_computable": scope_computable,
        "core_runs": core_runs,
        "failed_jobs_by_group": dict(failed_jobs) if failed_jobs_complete else None,
        "completed_jobs_by_group": dict(completed_jobs) if failed_jobs_complete else None,
        "failed_runs_by_group": failed_runs if failed_jobs_complete else None,
    }


def collect_snapshot(now, fetch=get, include_review_metrics=False):
    """Collect the 7-day daily window and live point-in-time observation."""
    if now.tzinfo is None:
        now = now.replace(tzinfo=UTC)
    else:
        now = now.astimezone(UTC)
    end = now.replace(hour=0, minute=0, second=0, microsecond=0)
    days = [(end - timedelta(days=n)).date().isoformat() for n in range(7, 0, -1)]
    counts = {d: Counter() for d in days}
    times = {d: [] for d in days}
    seen_prs = {}
    for pr in pages(fetch, "pulls", {"state": "all", "sort": "updated", "direction": "desc"}):
        if pr["updated_at"][:10] < days[0]:
            break
        if pr["number"] in seen_prs:
            continue
        seen_prs[pr["number"]] = pr
        for field, metric in (("created_at", "opened"), ("merged_at", "merged")):
            day = (pr.get(field) or "")[:10]
            if day in counts:
                counts[day][metric] += 1
                if metric == "merged":
                    times[day].append(hours(pr["created_at"], pr[field]))
                    counts[day]["main"] += pr["base"]["ref"] == "main"
        closed = (pr.get("closed_at") or "")[:10]
        if closed in counts and not pr.get("merged_at"):
            counts[closed]["closed"] += 1

    open_prs = {p["number"]: p for p in pages(fetch, "pulls", {"state": "open"})}
    ages = [(now - instant(p["created_at"])).total_seconds() / 3600 for p in open_prs.values()]
    all_known_prs = {**seen_prs, **open_prs}
    open_eod = {d: _compute_open_eod(all_known_prs, d) for d in days}
    review_metrics = None
    if include_review_metrics:
        review_metrics = collect_review_metrics(
            fetch, open_prs, [p for p in seen_prs.values() if p.get("merged_at")], now, days
        )

    waits = {}
    daily_records = {}

    for day in days:
        res = _collect_day_ci(fetch, day, now, include_waiting=True, require_computability=True)
        c = res["counts"]
        counts[day].update(c)
        for label, info in res["daily_waits"].items():
            for cat in ("allocated", "cancelled"):
                if info[cat]:
                    waits.setdefault((label, cat), []).extend(info[cat])
            if info["unknown"]:
                waits.setdefault((label, "unknown"), []).extend([None] * info["unknown"])
        for label, wvals in res["waiting_samples"].items():
            waits.setdefault((label, "waiting"), []).extend(wvals)

        daily_records[day] = {
            "date": day,
            "pr": {
                "definition": DEFINITION_VERSION,
                "source": "observed",
                "opened": counts[day]["opened"],
                "merged": counts[day]["merged"],
                "into_main": counts[day]["main"],
                "closed_unmerged": counts[day]["closed"],
                "open_eod": open_eod[day],
                "open_to_merge_hours": [_round4(x) for x in times[day]],
            },
            "ci_runs": {
                "definition": DEFINITION_VERSION,
                "source": "observed",
                "all_runs": counts[day]["repo_runs"],
                "all_retries": counts[day]["repo_retries"],
                "core_runs": counts[day]["runs"],
                "core_retries": counts[day]["retries"],
                "failed_core_runs": counts[day]["failed"],
                "pending_core_runs": counts[day]["pending"],
            },
            "ci_jobs": {
                "definition": DEFINITION_VERSION,
                "source": "observed",
                "cancelled_unallocated_core_jobs": counts[day]["unassigned"],
                "core_job_hours": _round4(counts[day]["hours"]) if res["steps_computable"] else None,
                "failed_by_group": res["failed_jobs_by_group"],
                "completed_by_group": res["completed_jobs_by_group"],
                "failed_runs_by_group": res["failed_runs_by_group"],
            },
            "native_wait": {
                "definition": DEFINITION_VERSION,
                "source": "observed",
                "wait_allocated_hours": _round4(counts[day]["wait_allocated"]),
                "wait_cancelled_hours": _round4(counts[day]["wait_cancelled"]),
                "by_runner": {
                    label: {
                        "allocated_hours": [_round4(x) for x in info["allocated"]],
                        "cancelled_hours": [_round4(x) for x in info["cancelled"]],
                        "unknown_count": info["unknown"],
                    }
                    for label, info in sorted(res["daily_waits"].items())
                    if info["allocated"] or info["cancelled"] or info["unknown"]
                },
            },
        }
        if review_metrics is not None:
            review_day = review_metrics["daily"][day]
            daily_records[day]["pr_review"] = {
                "definition": 1,
                "source": "observed",
                "first_review_hours": review_day["hours"],
                "without_review": review_day["without_review"],
                "unknown": review_day["unknown"],
            }

    # Include today's partial UTC cohort strictly for waiting-now queue observations.
    today = end.date().isoformat()
    today_res = _collect_day_ci(fetch, today, now, include_waiting=True, require_computability=False)
    for label, wvals in today_res["waiting_samples"].items():
        waits.setdefault((label, "waiting"), []).extend(wvals)

    ages_sorted = sorted(ages)
    waiting_by_runner = {}
    for label in sorted({key[0] for key in waits} | set(RUNNER_LABELS)):
        wvals = waits.get((label, "waiting"), [])
        waiting_by_runner[label] = {
            "count": len(wvals),
            "oldest_hours": _round4(max(wvals)) if wvals else None,
        }
    observation = {
        "observed_at": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "definition": DEFINITION_VERSION,
        "open_prs": len(ages),
        "open_age_hours": [_round4(x) for x in ages],
        "open_age_median_hours": _round4(median(ages_sorted)) if ages_sorted else None,
        "open_age_p90_hours": _round4(p90(ages_sorted)) if ages_sorted else None,
        "open_at_least_7d": sum(a >= 168 for a in ages),
        "waiting_now_by_runner": waiting_by_runner,
    }
    if review_metrics is not None:
        observation["pr_review"] = {"definition": 1, **review_metrics["queue"]}
    return {
        "now": now,
        "days": days,
        "counts": counts,
        "times": times,
        "ages": ages,
        "waits": waits,
        "daily_records": daily_records,
        "observation": observation,
    }


def collect(now, fetch=get):
    """Backwards-compatible 7-day collection returning (counts, times, ages, waits)."""
    snap = collect_snapshot(now, fetch)
    return snap["counts"], snap["times"], snap["ages"], snap["waits"]


def _write_atomic(path, text):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text)
        os.replace(tmp_name, path)
    except BaseException:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise


def load_daily(data_dir):
    """Load daily.jsonl keyed by UTC date string."""
    path = Path(data_dir) / "daily.jsonl"
    if not path.exists():
        return {}
    records = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        row = json.loads(line)
        records[row["date"]] = row
    return dict(sorted(records.items()))


def save_daily(data_dir, records_by_date):
    """Atomically write sorted daily.jsonl."""
    lines = [
        json.dumps(records_by_date[d], separators=(",", ":"), sort_keys=False)
        for d in sorted(records_by_date)
    ]
    text = ("\n".join(lines) + "\n") if lines else ""
    _write_atomic(Path(data_dir) / "daily.jsonl", text)


def load_observations(data_dir):
    """Load observations.jsonl sorted by observed_at."""
    path = Path(data_dir) / "observations.jsonl"
    if not path.exists():
        return []
    rows = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        row = json.loads(line)
        rows[row["observed_at"]] = row
    return [rows[k] for k in sorted(rows)]


def save_observations(data_dir, observations):
    """Atomically write sorted, deduplicated observations.jsonl."""
    dedup = {row["observed_at"]: row for row in observations}
    lines = [
        json.dumps(dedup[k], separators=(",", ":"), sort_keys=False)
        for k in sorted(dedup)
    ]
    text = ("\n".join(lines) + "\n") if lines else ""
    _write_atomic(Path(data_dir) / "observations.jsonl", text)


def load_events(data_dir):
    """Load events.json or return empty list if absent."""
    path = Path(data_dir) / "events.json"
    if not path.exists():
        return []
    return json.loads(path.read_text(encoding="utf-8"))


def save_events(data_dir, events):
    """Atomically write events.json."""
    text = json.dumps(events, indent=2, ensure_ascii=False) + "\n"
    _write_atomic(Path(data_dir) / "events.json", text)


def load_improvement(data_dir=None):
    """Use the reviewed public snapshot until the data branch has one."""
    path = Path(data_dir) / "improvement.json" if data_dir is not None else None
    if path is None or not path.exists():
        path = Path(__file__).with_name("flow-improvement-seed.json")
    return json.loads(path.read_text(encoding="utf-8"))


def load_slices(data_dir):
    """Load the collected cohort snapshot, falling back to the reviewed seed."""
    path = Path(data_dir) / "slice-context.json"
    seeded = not path.exists()
    if seeded:
        path = Path(__file__).with_name("flow-slices-seed.json")
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        # Older snapshots can contain roadmap milestone names such as
        # v1.6-Cluster-Integration. They are not release versions.
        for collection in ("issues", "prs", "runs"):
            for row in (data.get(collection) or {}).values():
                v = row.get("version")
                if v and not re.fullmatch(r"\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)(?:[.-]\d+)?)?", v, re.I):
                    row["version"] = None
                    if collection != "issues":
                        row["version_status"] = "unknown"
        for run in (data.get("runs") or {}).values():
            pr = (data.get("prs") or {}).get(str(run.get("pr"))) or {}
            run.setdefault("link_status", pr.get("link_status") or
                           ("linked" if pr.get("linked_complete") else "partial" if pr.get("links") else "unlinked"))
        for pr in (data.get("prs") or {}).values():
            pr.setdefault("link_status", "linked" if pr.get("linked_complete") else
                          "partial" if pr.get("links") else "unlinked")
        if seeded:
            review_seed = json.loads(Path(__file__).with_name("flow-review-seed.json").read_text(encoding="utf-8"))
            for n, review in review_seed["reviews"].items():
                if n in data["prs"]:
                    data["prs"][n]["review"] = review
            data["gates"] = review_seed["gates"]
        return data
    except (OSError, ValueError):
        return None


def load_review_context(data_dir):
    """Optional build-time metadata for the matching queue snapshot."""
    path = Path(data_dir) / "review-context.json"
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def upsert_daily_records(existing_by_date, new_records, mutable_start):
    """Replace dates >= mutable_start while leaving older dates untouched."""
    merged = dict(existing_by_date)
    for d, rec in new_records.items():
        if d < mutable_start:
            continue
        merged[d] = rec
    return dict(sorted(merged.items()))


def _is_same_repo_pr(src_issue):
    if not src_issue or not src_issue.get("pull_request"):
        return False
    repo_name = (src_issue.get("repository") or {}).get("full_name")
    if repo_name is not None and repo_name != f"{OWNER}/{REPO}":
        return False
    html_url = src_issue.get("html_url") or src_issue["pull_request"].get("html_url") or ""
    if html_url and not html_url.startswith(f"{REPO_WEB}/pull/"):
        return False
    return True


def _pr_closes_issue(pr, issue_number, ev_names, closed_times):
    if "connected" in ev_names:
        return True
    body = pr.get("body") or ""
    pattern = CLOSING_RE_TEMPLATE.format(number=issue_number)
    if re.search(pattern, body):
        return True
    merged_ts = instant(pr["merged_at"])
    for closed_ts in closed_times:
        if abs((closed_ts - merged_ts).total_seconds()) <= 120:
            return True
    return False


def collect_events(fetch=get):
    """Resolve development-process labeled issues/PRs to their main landing dates."""
    items = list(pages(fetch, "issues", {"labels": "development-process", "state": "all"}))
    pr_cache = {}

    def get_pr(number, stub=None):
        if number in pr_cache:
            return pr_cache[number]
        if stub and "base" in stub and "body" in stub:
            pr_cache[number] = stub
            return stub
        pr_cache[number] = fetch(f"pulls/{number}")
        return pr_cache[number]

    resolved = {}

    def record_event(ev):
        key = (ev["kind"], ev["number"])
        prev = resolved.get(key)
        if prev is None:
            resolved[key] = ev
        else:
            # Prefer record that carries issue cross-reference metadata.
            if ev.get("issue_number") and not prev.get("issue_number"):
                resolved[key] = ev
            elif prev.get("issue_number") and not ev.get("issue_number"):
                pass

    for item in items:
        if item.get("pull_request") is not None:
            pr = get_pr(item["number"], item)
            merged_at = pr.get("merged_at")
            base_ref = (pr.get("base") or {}).get("ref")
            if merged_at and base_ref == "main":
                record_event({
                    "number": pr["number"],
                    "kind": "pr",
                    "title": pr["title"],
                    "url": pr.get("html_url") or f"{REPO_WEB}/pull/{pr['number']}",
                    "landing_date": merged_at[:10],
                    "created_date": pr["created_at"][:10],
                    "issue_number": None,
                    "issue_url": None,
                    "issue_created_date": None,
                })
            continue

        issue_num = item["number"]
        timeline = list(pages(fetch, f"issues/{issue_num}/timeline", {}))
        closed_times = [
            instant(ev["created_at"])
            for ev in timeline
            if ev.get("event") == "closed" and ev.get("created_at")
        ]
        candidate_events = {}
        for ev in timeline:
            ev_type = ev.get("event")
            if ev_type not in ("cross-referenced", "connected"):
                continue
            src_issue = (ev.get("source") or {}).get("issue")
            if not _is_same_repo_pr(src_issue):
                continue
            if not src_issue["pull_request"].get("merged_at"):
                continue
            pr_num = src_issue["number"]
            candidate_events.setdefault(pr_num, set()).add(ev_type)

        issue_closed_day = (item.get("closed_at") or "")[:10] if item.get("state") == "closed" else ""
        linked_prs = []
        for pr_num, ev_names in candidate_events.items():
            pr = get_pr(pr_num)
            merged_at = pr.get("merged_at")
            base_ref = (pr.get("base") or {}).get("ref")
            if not merged_at or base_ref != "main":
                continue
            if issue_closed_day and merged_at[:10] > issue_closed_day:
                continue
            linked_prs.append((pr, ev_names))

        if linked_prs:
            closing = [(pr, evs) for pr, evs in linked_prs if _pr_closes_issue(pr, issue_num, evs, closed_times)]
            chosen = closing if closing else linked_prs
            for pr, _ in chosen:
                record_event({
                    "number": pr["number"],
                    "kind": "pr",
                    "title": pr["title"],
                    "url": pr.get("html_url") or f"{REPO_WEB}/pull/{pr['number']}",
                    "landing_date": pr["merged_at"][:10],
                    "created_date": pr["created_at"][:10],
                    "issue_number": issue_num,
                    "issue_url": item.get("html_url") or f"{REPO_WEB}/issues/{issue_num}",
                    "issue_created_date": item["created_at"][:10],
                })
        elif item.get("state") == "closed" and item.get("closed_at"):
            record_event({
                "number": issue_num,
                "kind": "issue",
                "title": item["title"],
                "url": item.get("html_url") or f"{REPO_WEB}/issues/{issue_num}",
                "landing_date": item["closed_at"][:10],
                "created_date": item["created_at"][:10],
                "issue_number": issue_num,
                "issue_url": item.get("html_url") or f"{REPO_WEB}/issues/{issue_num}",
                "issue_created_date": item["created_at"][:10],
            })

    return sorted(resolved.values(), key=lambda e: (e["landing_date"], e["number"]))


def collect_to_store(data_dir, now=None, fetch=get):
    """Collect the latest 7-day window, observation, and events into data_dir."""
    if now is None:
        now = datetime.now(UTC)
    existing_daily = load_daily(data_dir)
    existing_obs = load_observations(data_dir)
    snap = collect_snapshot(now, fetch, include_review_metrics=True)
    events = collect_events(fetch)
    improvement = flow_measurements.collect(fetch, load_improvement(data_dir), now,
                                            download_artifact if fetch is get else None)

    mutable_start = snap["days"][0]
    updated_daily = upsert_daily_records(existing_daily, snap["daily_records"], mutable_start)
    existing_obs.append(snap["observation"])

    save_daily(data_dir, updated_daily)
    save_observations(data_dir, existing_obs)
    save_events(data_dir, events)
    _write_atomic(Path(data_dir) / "improvement.json",
                  json.dumps(improvement, ensure_ascii=False, separators=(",", ":")) + "\n")
    return snap, updated_daily, events


def backfill(
    data_dir,
    budget=500,
    start_date=DEFAULT_PR_START,
    ci_start_date=DEFAULT_CI_START,
    end_date=None,
    now=None,
    fetch=get,
):
    """Resumable budgeted backfill of PR and CI daily history as source='reconstructed'."""
    if now is None:
        now = datetime.now(UTC)
    elif now.tzinfo is None:
        now = now.replace(tzinfo=UTC)
    else:
        now = now.astimezone(UTC)
    if end_date is None:
        end_date = (now.replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=1)).date().isoformat()

    budgeted_fetch = RequestBudget(fetch, budget)
    daily_by_date = load_daily(data_dir)
    pr_dates = _date_range(start_date, end_date)
    missing_pr_dates = [d for d in pr_dates if not (daily_by_date.get(d) or {}).get("pr")]

    stopped_at = None
    pr_filled = 0
    ci_filled = 0

    if missing_pr_dates:
        try:
            all_prs = {}
            for pr in pages(budgeted_fetch, "pulls", {"state": "all", "sort": "created", "direction": "asc"}):
                all_prs[pr["number"]] = pr

            by_day_opened = Counter()
            by_day_merged = Counter()
            by_day_main = Counter()
            by_day_closed = Counter()
            by_day_times = {}
            for pr in all_prs.values():
                created_day = pr["created_at"][:10]
                by_day_opened[created_day] += 1
                merged_at = pr.get("merged_at")
                if merged_at:
                    m_day = merged_at[:10]
                    by_day_merged[m_day] += 1
                    by_day_main[m_day] += (pr.get("base") or {}).get("ref") == "main"
                    by_day_times.setdefault(m_day, []).append(_round4(hours(pr["created_at"], merged_at)))
                elif pr.get("closed_at"):
                    by_day_closed[pr["closed_at"][:10]] += 1

            for d in missing_pr_dates:
                row = dict(daily_by_date.get(d, {"date": d}))
                if (row.get("pr") or {}).get("source") == "observed":
                    continue
                row["pr"] = {
                    "definition": DEFINITION_VERSION,
                    "source": "reconstructed",
                    "opened": by_day_opened[d],
                    "merged": by_day_merged[d],
                    "into_main": by_day_main[d],
                    "closed_unmerged": by_day_closed[d],
                    "open_eod": _compute_open_eod(all_prs, d),
                    "open_to_merge_hours": by_day_times.get(d, []),
                }
                daily_by_date[d] = row
                pr_filled += 1
            save_daily(data_dir, daily_by_date)
        except BudgetExhausted:
            return {
                "requests_used": budgeted_fetch.used,
                "pr_filled": pr_filled,
                "ci_filled": ci_filled,
                "stopped_at": "pulls",
            }

    ci_dates = _date_range(ci_start_date, end_date)
    any_prior_native_wait = any(
        (daily_by_date.get(dt) or {}).get("native_wait") is not None
        for dt in sorted(daily_by_date)
        if dt < ci_start_date
    )
    for d in ci_dates:
        existing_row = daily_by_date.get(d, {"date": d})
        if existing_row.get("native_wait") is not None:
            any_prior_native_wait = True
        if existing_row.get("ci_runs") is not None:
            continue
        try:
            res = _collect_day_ci(
                budgeted_fetch, d, now, include_waiting=False, require_computability=True
            )
        except BudgetExhausted:
            stopped_at = d
            break

        c = res["counts"]
        row = dict(existing_row)
        row["ci_runs"] = {
            "definition": DEFINITION_VERSION,
            "source": "reconstructed",
            "all_runs": c["repo_runs"],
            "all_retries": c["repo_retries"],
            "core_runs": c["runs"],
            "core_retries": c["retries"],
            "failed_core_runs": c["failed"],
            "pending_core_runs": c["pending"],
        }
        row["ci_jobs"] = {
            "definition": DEFINITION_VERSION,
            "source": "reconstructed",
            "cancelled_unallocated_core_jobs": c["unassigned"],
            "core_job_hours": _round4(c["hours"]) if res["steps_computable"] else None,
            "failed_by_group": res["failed_jobs_by_group"],
            "completed_by_group": res["completed_jobs_by_group"],
            "failed_runs_by_group": res["failed_runs_by_group"],
        }
        if res["core_runs"] == 0:
            if any_prior_native_wait:
                row["native_wait"] = {
                    "definition": DEFINITION_VERSION,
                    "source": "reconstructed",
                    "wait_allocated_hours": 0.0,
                    "wait_cancelled_hours": 0.0,
                    "by_runner": {},
                }
            else:
                row["native_wait"] = None
        elif res["scope_computable"]:
            any_prior_native_wait = True
            row["native_wait"] = {
                "definition": DEFINITION_VERSION,
                "source": "reconstructed",
                "wait_allocated_hours": _round4(c["wait_allocated"]),
                "wait_cancelled_hours": _round4(c["wait_cancelled"]),
                "by_runner": {
                    label: {
                        "allocated_hours": [_round4(x) for x in info["allocated"]],
                        "cancelled_hours": [_round4(x) for x in info["cancelled"]],
                        "unknown_count": info["unknown"],
                    }
                    for label, info in sorted(res["daily_waits"].items())
                    if info["allocated"] or info["cancelled"] or info["unknown"]
                },
            }
        else:
            row["native_wait"] = None

        daily_by_date[d] = row
        ci_filled += 1
        save_daily(data_dir, daily_by_date)

    events_path = Path(data_dir) / "events.json"
    if not events_path.exists() and stopped_at is None:
        try:
            save_events(data_dir, collect_events(budgeted_fetch))
        except BudgetExhausted:
            stopped_at = stopped_at or "events"

    return {
        "requests_used": budgeted_fetch.used,
        "pr_filled": pr_filled,
        "ci_filled": ci_filled,
        "stopped_at": stopped_at,
    }


def _week_monday(day_str):
    d = date.fromisoformat(day_str)
    return (d - timedelta(days=d.weekday())).isoformat()


def _core_hours_per_run(row):
    """Job-hours of runs created on the same UTC day, including observed retries."""
    hours_value = (row.get("ci_jobs") or {}).get("core_job_hours")
    runs = (row.get("ci_runs") or {}).get("core_runs")
    if hours_value is None or runs is None or runs <= 0:
        return None
    return hours_value / runs


def _aggregate_weeks(daily_by_date):
    """Group daily rows into Monday-anchored ISO weeks preserving raw samples."""
    if not daily_by_date:
        return []
    first_date = min(daily_by_date)
    last_date = max(daily_by_date)
    first_monday = date.fromisoformat(_week_monday(first_date))
    last_monday = date.fromisoformat(_week_monday(last_date))

    weeks = []
    cur = first_monday
    while cur <= last_monday:
        week_end = cur + timedelta(days=6)
        w_dates = [(cur + timedelta(days=i)).isoformat() for i in range(7)]
        rows = [daily_by_date[d] for d in w_dates if d in daily_by_date]

        def avg_count(extractor):
            vals = [v for r in rows if (v := extractor(r)) is not None]
            if not vals:
                return None, None
            return sum(vals) / len(vals), (sum(vals), len(vals))

        def last_level(extractor):
            vals = [v for r in rows if (v := extractor(r)) is not None]
            return vals[-1] if vals else None

        def pooled_samples(extractor):
            samples = []
            for r in rows:
                s = extractor(r)
                if s:
                    samples.extend(s)
            return samples

        otm_samples = pooled_samples(lambda r: (r.get("pr") or {}).get("open_to_merge_hours"))
        otm_med, otm_p90 = latency_stats(otm_samples)
        wait_samples = pooled_samples(_allocated_wait_samples)
        wait_median, wait_p90 = latency_stats(wait_samples)

        runner_stats = {}
        for label in RUNNER_LABELS:
            rs = pooled_samples(
                lambda r, lbl=label: (((r.get("native_wait") or {}).get("by_runner") or {}).get(lbl) or {}).get("allocated_hours")
            )
            rmed, rp90 = latency_stats(rs)
            runner_stats[label] = {"median": rmed, "p90": rp90, "n": len(rs)}

        opened_v, opened_meta = avg_count(lambda r: (r.get("pr") or {}).get("opened"))
        merged_v, merged_meta = avg_count(lambda r: (r.get("pr") or {}).get("merged"))
        open_eod_v = last_level(lambda r: (r.get("pr") or {}).get("open_eod"))
        core_runs_v, core_runs_meta = avg_count(lambda r: (r.get("ci_runs") or {}).get("core_runs"))
        failed_v, failed_meta = avg_count(lambda r: (r.get("ci_runs") or {}).get("failed_core_runs"))
        retries_v, retries_meta = avg_count(lambda r: (r.get("ci_runs") or {}).get("core_retries"))
        hours_v, hours_meta = avg_count(lambda r: (r.get("ci_jobs") or {}).get("core_job_hours"))
        paired = [
            ((r.get("ci_jobs") or {}).get("core_job_hours"), (r.get("ci_runs") or {}).get("core_runs"))
            for r in rows if _core_hours_per_run(r) is not None
        ]
        paired_hours = sum(h for h, _ in paired)
        paired_runs = sum(n for _, n in paired)
        unassigned_v, unassigned_meta = avg_count(
            lambda r: (r.get("ci_jobs") or {}).get("cancelled_unallocated_core_jobs")
        )
        wait_alloc_v, wait_alloc_meta = avg_count(
            lambda r: (r.get("native_wait") or {}).get("wait_allocated_hours")
        )
        wait_cancel_v, wait_cancel_meta = avg_count(
            lambda r: (r.get("native_wait") or {}).get("wait_cancelled_hours")
        )

        weeks.append({
            "start": cur.isoformat(),
            "end": week_end.isoformat(),
            "opened": opened_v,
            "opened_meta": opened_meta,
            "merged": merged_v,
            "merged_meta": merged_meta,
            "open_eod": open_eod_v,
            "otm_median": otm_med,
            "otm_p90": otm_p90,
            "otm_n": len(otm_samples),
            "wait_median": wait_median,
            "wait_p90": wait_p90,
            "wait_n": len(wait_samples),
            "core_runs": core_runs_v,
            "core_runs_meta": core_runs_meta,
            "failed_core_runs": failed_v,
            "failed_core_runs_meta": failed_meta,
            "core_retries": retries_v,
            "core_retries_meta": retries_meta,
            "core_job_hours": hours_v,
            "core_job_hours_meta": hours_meta,
            "core_hours_per_run": paired_hours / paired_runs if paired_runs else None,
            "core_hours_per_run_meta": (paired_hours, paired_runs, len(paired)),
            "unassigned": unassigned_v,
            "unassigned_meta": unassigned_meta,
            "wait_allocated": wait_alloc_v,
            "wait_allocated_meta": wait_alloc_meta,
            "wait_cancelled": wait_cancel_v,
            "wait_cancelled_meta": wait_cancel_meta,
            "runners": runner_stats,
        })
        cur += timedelta(days=7)
    return weeks


def _nice_ticks(max_val, target_intervals=4):
    if max_val <= 0:
        return [0.0, 0.25, 0.5, 0.75, 1.0]
    rough = max_val / target_intervals
    exp = 10 ** math.floor(math.log10(rough))
    frac = rough / exp
    if frac <= 1:
        step = 1 * exp
    elif frac <= 2:
        step = 2 * exp
    elif frac <= 2.5:
        step = 2.5 * exp
    elif frac <= 5:
        step = 5 * exp
    else:
        step = 10 * exp
    top = math.ceil(max_val / step) * step
    count = max(1, round(top / step))
    return [i * step for i in range(count + 1)]


def _fmt_tick(val):
    if abs(val - round(val)) < 1e-6 and val >= 10:
        return f"{int(round(val)):,}"
    if abs(val - round(val)) < 1e-6:
        return f"{int(round(val))}"
    if val >= 10:
        return f"{val:.1f}"
    return f"{val:.2f}".rstrip("0").rstrip(".")


def _bucket_x(index, count, pad_left, plot_w):
    if count <= 1:
        return pad_left + plot_w / 2.0
    return pad_left + (index / (count - 1)) * plot_w


def _event_x(ev_date, buckets, is_weekly, pad_left, plot_w):
    n = len(buckets)
    if n == 0:
        return None
    if not is_weekly:
        for idx, b in enumerate(buckets):
            if b["start"] == ev_date:
                return _bucket_x(idx, n, pad_left, plot_w)
        return None
    for idx, b in enumerate(buckets):
        if b["start"] <= ev_date <= b["end"]:
            if n == 1:
                return pad_left + plot_w / 2.0
            dow = (date.fromisoformat(ev_date) - date.fromisoformat(b["start"])).days
            step = plot_w / (n - 1)
            x = pad_left + idx * step + (dow / 7.0) * min(step, plot_w)
            return min(pad_left + plot_w, max(pad_left, x))
    return None


def _resolve_label_ys(items, y_min, y_max, min_gap=14.0):
    if not items:
        return []
    ordered = sorted(items, key=lambda it: it[1])
    ys = [it[1] for it in ordered]
    for idx in range(1, len(ys)):
        if ys[idx] - ys[idx - 1] < min_gap:
            ys[idx] = ys[idx - 1] + min_gap
    if ys[-1] > y_max:
        shift = ys[-1] - y_max
        ys = [y - shift for y in ys]
        for idx in range(len(ys) - 2, -1, -1):
            if ys[idx + 1] - ys[idx] < min_gap:
                ys[idx] = ys[idx + 1] - min_gap
    if ys[0] < y_min:
        ys[0] = y_min
        for idx in range(1, len(ys)):
            if ys[idx] - ys[idx - 1] < min_gap:
                ys[idx] = min(y_max, ys[idx - 1] + min_gap)
    return [(ordered[i][0], ordered[i][1], ys[i], ordered[i][2]) for i in range(len(ordered))]


def _slugify(text):
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return slug or "chart"


def _event_anchor(event):
    return f"flow-event-{_slugify(event['kind'])}-{int(event['number'])}"


def _fmt_value(val, unit_suffix=""):
    if abs(val - round(val)) < 1e-6:
        core = f"{int(round(val))}"
    elif 0 < abs(val) < 1:
        core = f"{val:.3g}"
    elif abs(val) >= 100:
        core = f"{val:.0f}"
    else:
        core = f"{val:.1f}"
    return f"{core}{unit_suffix}"


def _render_legend_swatch(idx, color, dash, chart_kind="line"):
    if chart_kind == "bars":
        return (f'<svg width="20" height="12" viewBox="0 0 20 12" aria-hidden="true">'
                f'<rect x="5" y="1" width="10" height="10" fill="{color}"/></svg>')
    dash_attr = f' stroke-dasharray="{dash}"' if dash else ""
    sw = f'<line x1="0" y1="6" x2="20" y2="6" stroke="{color}" stroke-width="2.2"{dash_attr}/>'
    shape_idx = idx % 3
    if shape_idx == 0:
        marker = f'<circle cx="10" cy="6" r="2.8" fill="{color}"/>'
    elif shape_idx == 1:
        marker = f'<rect x="7.4" y="3.4" width="5.2" height="5.2" fill="{color}"/>'
    else:
        marker = f'<polygon points="10,2.5 13.5,6 10,9.5 6.5,6" fill="{color}"/>'
    return f'<svg width="20" height="12" viewBox="0 0 20 12" aria-hidden="true">{sw}{marker}</svg>'


def _render_point_marker(idx_s, x, y, color, tip_escaped):
    shape_idx = idx_s % 3
    if shape_idx == 0:
        return (
            f'<circle cx="{x:.1f}" cy="{y:.1f}" r="2.8" fill="{color}">'
            f"<title>{tip_escaped}</title></circle>"
        )
    if shape_idx == 1:
        return (
            f'<rect x="{x - 2.6:.1f}" y="{y - 2.6:.1f}" width="5.2" height="5.2" fill="{color}">'
            f"<title>{tip_escaped}</title></rect>"
        )
    return (
        f'<polygon points="{x:.1f},{y - 3.4:.1f} {x + 3.4:.1f},{y:.1f} '
        f'{x:.1f},{y + 3.4:.1f} {x - 3.4:.1f},{y:.1f}" fill="{color}">'
        f"<title>{tip_escaped}</title></polygon>"
    )


def _latest_summary_parts(buckets, series_list, unit_suffix=""):
    parts = []
    latest_date = None
    for s in series_list:
        for idx in range(len(buckets) - 1, -1, -1):
            pt = s["points"][idx] if idx < len(s["points"]) else None
            if pt is not None and pt.get("value") is not None:
                d_lbl = buckets[idx]["end"]
                if latest_date is None or d_lbl > latest_date:
                    latest_date = d_lbl
                parts.append((s["name"], pt["value"], d_lbl))
                break
    return latest_date, [
        f"{name} {_fmt_value(val, unit_suffix)}" + (f" ({day})" if day != latest_date else "")
        for name, val, day in parts
    ]


def render_svg(
    title,
    y_label,
    buckets,
    series_list,
    events=(),
    is_weekly=False,
    gap_note=None,
    chart_id=None,
    band_pair=None,
    unit_suffix="",
    interactive=False,
    chart_kind="line",
):
    """Render a Chartability/WAI-ARIA accessible, colorblind-safe inline SVG chart."""
    width = 660
    height = 255
    pad_left = 48
    pad_right = 24 if interactive else 158
    pad_top = 36
    pad_bottom = 34
    plot_w = width - pad_left - pad_right
    plot_h = height - pad_top - pad_bottom

    esc = html.escape
    cid = chart_id or f"flow-{_slugify(title)}-{'weekly' if is_weekly else 'daily'}"
    title_id = f"{cid}-title"
    desc_id = f"{cid}-desc"

    all_vals = [
        pt["value"]
        for s in series_list
        for pt in s["points"]
        if pt is not None and pt.get("value") is not None
    ]
    if chart_kind == "delta":
        positive_ticks = _nice_ticks(max((abs(v) for v in all_vals), default=0.0))
        ticks = [-v for v in reversed(positive_ticks[1:])] + positive_ticks
    else:
        ticks = _nice_ticks(max(all_vals) if all_vals else 0.0)
    y_top = ticks[-1] if ticks else 1.0
    y_bottom = ticks[0] if chart_kind == "delta" else 0.0

    def map_y(val):
        ratio = (val - y_bottom) / (y_top - y_bottom) if y_top > y_bottom else 0.0
        return pad_top + plot_h - ratio * plot_h

    n = len(buckets)
    in_range_events = []
    tick_marks = []
    if n > 0:
        range_start = buckets[0]["start"]
        range_end = buckets[-1]["end"]
        for ev in events:
            ld = ev["landing_date"]
            if range_start <= ld <= range_end:
                x_ev = _event_x(ld, buckets, is_weekly, pad_left, plot_w)
                if x_ev is not None:
                    in_range_events.append((x_ev, ev))

            tick_date = ev.get("issue_created_date") or ev.get("created_date")
            if tick_date and tick_date != ld and range_start <= tick_date <= range_end:
                x_tk = _event_x(tick_date, buckets, is_weekly, pad_left, plot_w)
                if x_tk is not None:
                    issue_ref = f"#{ev['issue_number']}" if ev.get("issue_number") else f"#{ev['number']}"
                    tk_tip = f"Issue {issue_ref} opened {tick_date} (landed {ld}): {ev['title']}"
                    tick_marks.append((x_tk, tk_tip))

    latest_date, latest_strs = _latest_summary_parts(buckets, series_list, unit_suffix=unit_suffix)
    desc_bits = [f"{title} ({y_label})."]
    if n > 0:
        mode = "weekly aggregation" if is_weekly else "daily"
        desc_bits.append(f"Window {buckets[0]['start']} to {buckets[-1]['end']} ({mode}).")
    if latest_strs:
        desc_bits.append(f"Latest ({latest_date}): {', '.join(latest_strs)}.")
    else:
        desc_bits.append("No data available in this window.")
    if in_range_events:
        ev_sum = ", ".join(f"#{ev['number']} ({ev['landing_date']})" for _, ev in in_range_events)
        desc_bits.append(f"Flow improvement events: {ev_sum}.")
    if gap_note:
        desc_bits.append(gap_note)
    desc_text = " ".join(desc_bits)

    svg = [
        f'<svg viewBox="0 0 {width} {height}" data-plot-left="{pad_left}" data-plot-width="{plot_w}" role="graphics-document" '
        f'aria-roledescription="{"grouped bar" if chart_kind == "bars" else "bar" if chart_kind == "delta" else "line"} chart" '
        f'aria-labelledby="{esc(title_id, quote=True)}" aria-describedby="{esc(desc_id, quote=True)}" '
        'xmlns="http://www.w3.org/2000/svg">',
        f'<title id="{esc(title_id, quote=True)}">{esc(title)}</title>',
        f'<desc id="{esc(desc_id, quote=True)}">{esc(desc_text)}</desc>',
        f'<rect x="0" y="0" width="{width}" height="{height}" rx="6" fill="var(--flow-bg)" stroke="var(--flow-border)"/>',
    ]

    # Gridlines and Y-axis tick labels.
    for tick in ticks:
        y = map_y(tick)
        svg.append(
            f'<line x1="{pad_left}" y1="{y:.1f}" x2="{pad_left + plot_w}" y2="{y:.1f}" '
            'stroke="var(--flow-grid)" stroke-width="1"/>'
        )
        svg.append(
            f'<text x="{pad_left - 6}" y="{y + 4:.1f}" text-anchor="end" '
            f'fill="var(--flow-muted)" font-size="12">{esc(_fmt_tick(tick))}</text>'
        )

    svg.append(
        f'<text x="{pad_left}" y="{pad_top - 22}" text-anchor="start" '
        f'fill="var(--flow-muted)" font-size="12">{esc(y_label)}</text>'
    )
    svg.append(
        f'<line x1="{pad_left}" y1="{pad_top + plot_h}" x2="{pad_left + plot_w}" '
        f'y2="{pad_top + plot_h}" stroke="var(--flow-axis)" stroke-width="1"/>'
    )
    if chart_kind == "delta":
        zero_y = map_y(0)
        svg.append(f'<line x1="{pad_left}" y1="{zero_y:.1f}" x2="{pad_left + plot_w}" '
                   f'y2="{zero_y:.1f}" stroke="var(--flow-axis)" stroke-width="1.5"/>')
    svg.append(
        f'<line x1="{pad_left}" y1="{pad_top}" x2="{pad_left}" '
        f'y2="{pad_top + plot_h}" stroke="var(--flow-axis)" stroke-width="1"/>'
    )

    if n > 0:
        if n <= 4:
            tick_indices = list(range(n))
        else:
            tick_indices = sorted({round(i * (n - 1) / 3) for i in range(4)})
        for idx in tick_indices:
            x = _bucket_x(idx, n, pad_left, plot_w)
            label = buckets[idx]["start"]
            anchor = "middle"
            if idx == tick_indices[0] and n > 1:
                anchor = "start"
            elif idx == tick_indices[-1] and n > 1:
                anchor = "end"
            svg.append(
                f'<line x1="{x:.1f}" y1="{pad_top + plot_h}" x2="{x:.1f}" '
                f'y2="{pad_top + plot_h + 4}" stroke="var(--flow-axis)" stroke-width="1"/>'
            )
            svg.append(
                f'<text x="{x:.1f}" y="{pad_top + plot_h + 18}" text-anchor="{anchor}" '
                f'fill="var(--flow-muted)" font-size="12">{esc(label)}</text>'
            )

    for x_tk, tk_tip in tick_marks:
        svg.append(
            f'<line x1="{x_tk:.1f}" y1="{pad_top + plot_h}" x2="{x_tk:.1f}" '
            f'y2="{pad_top + plot_h + 7}" stroke="var(--flow-event-tick)" stroke-width="1.5">'
            f"<title>{esc(tk_tip)}</title></line>"
        )

    in_range_events.sort(key=lambda pair: (pair[0], pair[1]["number"]))
    last_row_x = [-1e9, -1e9]
    for x_ev, ev in in_range_events:
        if x_ev - last_row_x[0] >= 36:
            row_idx = 0
        else:
            row_idx = 1 if (x_ev - last_row_x[1] >= 36 or last_row_x[0] >= last_row_x[1]) else 0
        last_row_x[row_idx] = x_ev
        label_y = pad_top - (16 if row_idx == 0 else 4)
        ev_tip = f"#{ev['number']} landed {ev['landing_date']}: {ev['title']}"
        svg.append(
            f'<line x1="{x_ev:.1f}" y1="{pad_top}" x2="{x_ev:.1f}" '
            f'y2="{pad_top + plot_h}" stroke="var(--flow-event)" stroke-width="1" stroke-dasharray="4 3"/>'
        )
        target = f"#{_event_anchor(ev)}" if interactive else ev["url"]
        svg.append(
            f'<a href="{esc(target, quote=True)}" class="flow-event-link">'
            f"<title>{esc(ev_tip)}</title>"
            f'<text x="{x_ev:.1f}" y="{label_y:.1f}" text-anchor="middle" '
            f'fill="var(--flow-event)" font-size="11" font-weight="600">#{ev["number"]}</text></a>'
        )

    if not all_vals:
        svg.append(
            f'<text x="{pad_left + plot_w / 2:.1f}" y="{pad_top + plot_h / 2:.1f}" '
            'text-anchor="middle" fill="var(--flow-muted)" font-size="13">No data available</text>'
        )
        if interactive:
            svg.append('<line class="flow-crosshair" x1="48" x2="48" y1="36" y2="221"/>')
        svg.append("</svg>")
        return "\n".join(svg), [ev for _, ev in in_range_events]

    # Mark leading unavailable region if all series begin after the chart start.
    if n > 1:
        first_valid = min(
            (
                idx
                for idx in range(n)
                if any(
                    s["points"][idx] is not None and s["points"][idx].get("value") is not None
                    for s in series_list
                )
            ),
            default=0,
        )
        if first_valid > 0:
            x_start = _bucket_x(first_valid, n, pad_left, plot_w)
            gap_w = x_start - pad_left
            if gap_w >= 8:
                svg.append(
                    f'<rect x="{pad_left}" y="{pad_top}" width="{gap_w:.1f}" height="{plot_h}" '
                    'fill="var(--flow-grid)" fill-opacity="0.35"/>'
                )
                svg.append(
                    f'<line x1="{x_start:.1f}" y1="{pad_top}" x2="{x_start:.1f}" '
                    f'y2="{pad_top + plot_h}" stroke="var(--flow-axis)" stroke-width="1" stroke-dasharray="2 2"/>'
                )
                if gap_w >= 85:
                    svg.append(
                        f'<text x="{pad_left + gap_w / 2:.1f}" y="{pad_top + plot_h / 2:.1f}" '
                        f'text-anchor="middle" fill="var(--flow-muted)" font-size="11">no data</text>'
                    )

    # Optional spread band between two series (e.g., Median to P90) on contiguous runs.
    if band_pair is not None and len(series_list) > max(band_pair):
        lo_pts = series_list[band_pair[0]]["points"]
        hi_pts = series_list[band_pair[1]]["points"]
        band_color, _ = SERIES_STYLES[band_pair[0] % len(SERIES_STYLES)]
        run_lo = []
        run_hi = []
        for idx in range(n):
            p_lo = lo_pts[idx]
            p_hi = hi_pts[idx]
            if (
                p_lo is not None
                and p_lo.get("value") is not None
                and p_hi is not None
                and p_hi.get("value") is not None
            ):
                x = _bucket_x(idx, n, pad_left, plot_w)
                run_lo.append((x, map_y(p_lo["value"])))
                run_hi.append((x, map_y(p_hi["value"])))
            else:
                if len(run_lo) >= 2:
                    poly = " ".join(f"{x:.1f},{y:.1f}" for x, y in [*run_hi, *reversed(run_lo)])
                    svg.append(f'<polygon class="flow-band" fill="{band_color}" points="{poly}"/>')
                run_lo = []
                run_hi = []
        if len(run_lo) >= 2:
            poly = " ".join(f"{x:.1f},{y:.1f}" for x, y in [*run_hi, *reversed(run_lo)])
            svg.append(f'<polygon class="flow-band" fill="{band_color}" points="{poly}"/>')

    end_labels = []
    for idx_s, series in enumerate(series_list):
        color, dash = SERIES_STYLES[idx_s % len(SERIES_STYLES)]
        dash_attr = f' stroke-dasharray="{dash}"' if dash else ""
        pts = series["points"]
        svg.append(
            f'<g role="graphics-object" aria-roledescription="data series" '
            f'aria-label="{esc(series["name"], quote=True)}">'
        )
        run = []
        last_pt = None
        last_val = None
        for idx, pt in enumerate(pts):
            if pt is None or pt.get("value") is None:
                if len(run) >= 2 and chart_kind not in ("bars", "delta"):
                    coord = " ".join(f"{x:.1f},{y:.1f}" for x, y in run)
                    svg.append(
                        f'<polyline fill="none" stroke="{color}" stroke-width="var(--flow-stroke-width, 2)"'
                        f'{dash_attr} points="{coord}"/>'
                    )
                run = []
                continue
            x = _bucket_x(idx, n, pad_left, plot_w)
            y = map_y(pt["value"])
            run.append((x, y))
            last_pt = (x, y)
            last_val = pt["value"]
        if len(run) >= 2 and chart_kind not in ("bars", "delta"):
            coord = " ".join(f"{x:.1f},{y:.1f}" for x, y in run)
            svg.append(
                f'<polyline fill="none" stroke="{color}" stroke-width="var(--flow-stroke-width, 2)"'
                f'{dash_attr} points="{coord}"/>'
            )

        for idx, pt in enumerate(pts):
            if pt is None or pt.get("value") is None:
                continue
            x = _bucket_x(idx, n, pad_left, plot_w)
            y = map_y(pt["value"])
            tip = (("+" if chart_kind == "delta" and pt["value"] > 0 else "") +
                   _fmt_value(pt["value"], unit_suffix) if interactive else
                   pt.get("title") or f"{series['name']} on {buckets[idx]['start']}: {pt['value']}")
            if chart_kind in ("bars", "delta"):
                bar_w = min(12, (plot_w / max(1, n - 1)) * 0.75 / max(1, len(series_list)))
                group_w = bar_w * len(series_list)
                left = min(pad_left + plot_w - group_w, max(pad_left, x - group_w / 2))
                bx = left + idx_s * bar_w
                base_y = map_y(0) if chart_kind == "delta" else pad_top + plot_h
                bar_color = ("var(--flow-series-1)" if pt["value"] >= 0 else "var(--flow-series-2)") if chart_kind == "delta" else color
                svg.append(
                    f'<rect x="{bx:.1f}" y="{min(y, base_y):.1f}" width="{bar_w:.1f}" '
                    f'height="{abs(base_y - y):.1f}" fill="{bar_color}">'
                    f'<title>{esc(tip)}</title></rect>'
                )
            else:
                svg.append(_render_point_marker(idx_s, x, y, color, esc(tip)))
        svg.append("</g>")

        if last_pt is not None and not interactive:
            label_text = f"{series['name']} · {_fmt_value(last_val, unit_suffix)}"
            end_labels.append((label_text, last_pt[1], color))

    for name, orig_y, adj_y, color in _resolve_label_ys(
        end_labels, pad_top + 6, pad_top + plot_h - 4
    ):
        if abs(adj_y - orig_y) > 2:
            svg.append(
                f'<line x1="{pad_left + plot_w + 2}" y1="{orig_y:.1f}" '
                f'x2="{pad_left + plot_w + 7}" y2="{adj_y:.1f}" stroke="{color}" stroke-width="1"/>'
            )
        svg.append(
            f'<text x="{pad_left + plot_w + 9}" y="{adj_y + 4:.1f}" '
            f'fill="{color}" font-size="12" font-weight="600">{esc(name)}</text>'
        )

    if interactive:
        svg.append('<line class="flow-crosshair" x1="48" x2="48" y1="36" y2="221"/>')
    svg.append("</svg>")
    return "\n".join(svg), [ev for _, ev in in_range_events]


def _chart_value(value, unit, signed=False):
    return ("+" if signed and value > 0 else "") + _fmt_value(value, (" " + unit.strip()) if unit.strip() else "")


def _chart_comparison(point):
    if not point or "comparison" not in point:
        return None
    before, after, before_n, after_n, unit = point["comparison"]
    return {"before": _chart_value(before, unit), "after": _chart_value(after, unit),
            "beforeN": before_n, "afterN": after_n}


def _chart_acceleration_comparison(point):
    if not point or "acceleration_comparison" not in point:
        return None
    previous, current, counts, unit = point["acceleration_comparison"]
    return {"previous": _chart_value(previous, unit, signed=True),
            "current": _chart_value(current, unit, signed=True), "counts": counts}


def _render_chart_figure(
    title,
    y_label,
    buckets,
    series_list,
    events,
    is_weekly=False,
    gap_note=None,
    chart_id=None,
    band_pair=None,
    unit_suffix="",
    interactive=False,
    chart_kind="line",
):
    esc = html.escape
    svg_html, in_range = render_svg(
        title=title,
        y_label=y_label,
        buckets=buckets,
        series_list=series_list,
        events=events,
        is_weekly=is_weekly,
        gap_note=gap_note,
        chart_id=chart_id,
        band_pair=band_pair,
        unit_suffix=unit_suffix,
        interactive=interactive,
        chart_kind=chart_kind,
    )
    latest = []
    for idx_s, series in enumerate(series_list):
        for idx in range(len(buckets) - 1, -1, -1):
            pt = series["points"][idx]
            if pt is not None and pt.get("value") is not None:
                latest.append((idx_s, series["name"], pt, buckets[idx]["end"]))
                break
    caption = []
    if latest:
        latest_date = max(day for _, _, _, day in latest)
        caption.append(f'<time datetime="{esc(latest_date)}">{esc(latest_date)}</time>')
        counts = [pt.get("sample_n") for _, _, pt, _ in latest]
        shared_n = counts[0] if counts[0] is not None and len(set(counts)) == 1 and all(
            day == latest_date for _, _, _, day in latest
        ) else None
        days = [pt.get("coverage_days") for _, _, pt, _ in latest]
        shared_days = days[0] if days[0] is not None and len(set(days)) == 1 else None
        for idx_s, name, pt, day in latest:
            value = _chart_value(pt["value"], unit_suffix, chart_kind == "delta")
            sample = f' (n={pt["sample_n"]})' if shared_n is None and pt.get("sample_n") is not None else ""
            if shared_days is None and pt.get("coverage_days") is not None:
                sample += f' ({pt["coverage_days"]}/7 d)'
            date = f" ({day})" if day != latest_date else ""
            caption.append(f'<span class="flow-inspect-series" data-series="{idx_s % 3 + 1}">'
                           f'{esc(name)} {esc(value)}{esc(sample + date)}</span>')
            comparison = _chart_comparison(pt)
            if comparison:
                caption.append(f'<span class="flow-delta-context">{esc(comparison["before"])} → '
                               f'{esc(comparison["after"])} · n={comparison["beforeN"]}→{comparison["afterN"]}</span>')
            acceleration = _chart_acceleration_comparison(pt)
            if acceleration:
                counts_text = "→".join(map(str, acceleration["counts"]))
                caption.append(f'<span class="flow-delta-context">Δ {esc(acceleration["previous"])} → '
                               f'{esc(acceleration["current"])} · n={counts_text}</span>')
        if shared_n is not None:
            caption.append(f'<span class="flow-inspect-n">n={shared_n}</span>')
        if shared_days is not None and shared_days < 7:
            caption.append(f'<span class="flow-inspect-n">{shared_days}/7 d</span>')
    else:
        caption.append("No observations")
    cap_html = "".join(caption)

    if interactive:
        points = [
            [bucket["start"], bucket["end"], [
                {"name": series["name"],
                 "value": _chart_value(pt["value"], unit_suffix, chart_kind == "delta")
                          if (pt := series["points"][idx]) is not None and pt.get("value") is not None else None,
                 "n": pt.get("sample_n") if pt else None,
                 "days": pt.get("coverage_days") if pt else None,
                 **({"comparison": _chart_comparison(pt)} if pt and "comparison" in pt else {}),
                 **({"accelerationComparison": _chart_acceleration_comparison(pt)}
                    if pt and "acceleration_comparison" in pt else {})}
                for series in series_list
            ]]
            for idx, bucket in enumerate(buckets)
        ]
        payload = esc(json.dumps(points, separators=(",", ":")), quote=True)
        figure = (
            f'<figure class="flow-chart" data-flow-chart="{esc(title, quote=True)}" '
            f'data-chart-kind="{esc(chart_kind, quote=True)}" '
            f'data-flow-points="{payload}">'
        )
    else:
        figure = '<figure class="flow-chart">'
    parts = [
        figure,
        f'<figcaption class="flow-caption"><span class="flow-caption-latest">{cap_html}</span>'
        '<span class="flow-inspect" aria-hidden="true"></span></figcaption>',
        svg_html,
    ]
    if len(series_list) >= 2:
        items = []
        for idx, s in enumerate(series_list):
            color, dash = SERIES_STYLES[idx % len(SERIES_STYLES)]
            swatch = _render_legend_swatch(idx, color, dash, chart_kind)
            items.append(f'<span class="flow-legend-item">{swatch} {esc(s["name"])}</span>')
        parts.append('<div class="flow-legend">' + "".join(items) + "</div>")
    if in_range:
        seen = set()
        links = []
        for ev in in_range:
            key = (ev["kind"], ev["number"])
            if key in seen:
                continue
            seen.add(key)
            target = f"#{_event_anchor(ev)}" if interactive else ev["url"]
            links.append(
                f'<a href="{esc(target, quote=True)}">#{ev["number"]}</a> '
                f"({esc(ev['landing_date'])})"
            )
        parts.append('<div class="flow-events-legend">Changes · ' + ", ".join(links) + "</div>")
    if gap_note:
        parts.append(f'<span class="flow-gap-key" title="{esc(gap_note, quote=True)}">Gaps</span>')
    parts.append("</figure>")
    return "\n".join(parts)


def _gap_note_for_series(buckets, series_list, reason):
    if not buckets:
        return None
    non_null_indices = [
        idx
        for idx in range(len(buckets))
        if any(s["points"][idx] is not None and s["points"][idx].get("value") is not None for s in series_list)
    ]
    if not non_null_indices:
        return f"No {reason} observations in this window."
    first_idx = non_null_indices[0]
    total_missing = len(buckets) - len(non_null_indices)
    if total_missing == 0:
        return None
    if first_idx > 0 and total_missing == first_idx:
        return f"Data starts {buckets[first_idx]['start']}; earlier dates are left as gaps ({reason})."
    return f"Gaps mark dates where {reason}; gaps are never interpolated."


def _emit_tabbed_chart(
    lines,
    heading,
    title,
    y_label,
    daily_buckets,
    daily_series,
    weekly_buckets,
    weekly_series,
    events,
    gap_reason,
    band_pair=None,
    unit_suffix="",
    show_events=False,
    chart_kind="line",
):
    lines.extend(['<section class="flow-chart-panel" markdown="1">', ""])
    lines.append(f"### {heading}")
    lines.append("")
    base_id = f"flow-{_slugify(heading)}"
    daily_gap = _gap_note_for_series(daily_buckets, daily_series, gap_reason)
    weekly_gap = _gap_note_for_series(weekly_buckets, weekly_series, gap_reason)
    fig90 = _render_chart_figure(
        title,
        y_label,
        daily_buckets,
        daily_series,
        events if show_events else (),
        is_weekly=False,
        gap_note=daily_gap,
        chart_id=f"{base_id}-90d",
        band_pair=band_pair,
        unit_suffix=unit_suffix,
        interactive=True,
        chart_kind=chart_kind,
    )
    lines.append('<div class="flow-range-daily">')
    lines.extend(fig90.splitlines())
    lines.append("</div>")
    lines.append("")
    fig_all = _render_chart_figure(
        title,
        y_label,
        weekly_buckets,
        weekly_series,
        events if show_events else (),
        is_weekly=True,
        gap_note=weekly_gap,
        chart_id=f"{base_id}-all",
        band_pair=band_pair,
        unit_suffix=unit_suffix,
        interactive=True,
        chart_kind=chart_kind,
    )
    lines.append('<div class="flow-range-history">')
    lines.extend(fig_all.splitlines())
    lines.append("</div>")
    lines.append("")
    lines.extend(["</section>", ""])


def _allocated_wait_samples(row):
    """Pool allocated build waits across runner labels, one sample per build."""
    runners = (row.get("native_wait") or {}).get("by_runner") or {}
    return [value for runner in runners.values() for value in (runner.get("allocated_hours") or [])]


def _daily_metric_for_event(row, metric_key):
    if metric_key == "core_hours_per_run":
        return _core_hours_per_run(row)
    if metric_key == "core_runs":
        return (row.get("ci_runs") or {}).get("core_runs")
    if metric_key == "core_job_hours":
        return (row.get("ci_jobs") or {}).get("core_job_hours")
    if metric_key == "open_to_merge":
        samples = (row.get("pr") or {}).get("open_to_merge_hours") or []
        return median(samples) if samples else None
    if metric_key == "wait":
        samples = _allocated_wait_samples(row)
        return median(samples) if samples else None
    if metric_key.startswith("wait:"):
        runner = metric_key.split(":", 1)[1]
        samples = ((((row.get("native_wait") or {}).get("by_runner") or {}).get(runner) or {}).get("allocated_hours")) or []
        return median(samples) if samples else None
    return None


def _before_after_cell(daily_by_date, landing_date_str, latest_date_str, metric_key, decimals=1):
    land_d = date.fromisoformat(landing_date_str)
    latest_d = date.fromisoformat(latest_date_str) if latest_date_str else None

    before_dates = [(land_d - timedelta(days=n)).isoformat() for n in range(14, 0, -1)]
    before_vals = [
        v for d in before_dates
        if d in daily_by_date and (v := _daily_metric_for_event(daily_by_date[d], metric_key)) is not None
    ]
    before_str = f"{median(before_vals):.{decimals}f} ({len(before_vals)}d)" if before_vals else "— (0d)"

    after_elapsed = 0 if latest_d is None else max(0, min(14, (latest_d - land_d).days))
    if after_elapsed < 14:
        return f"{before_str} → collecting ({after_elapsed}/14 days)"

    after_dates = [(land_d + timedelta(days=n)).isoformat() for n in range(1, 15)]
    after_vals = [
        v for d in after_dates
        if d in daily_by_date and (v := _daily_metric_for_event(daily_by_date[d], metric_key)) is not None
    ]
    after_str = f"{median(after_vals):.{decimals}f} ({len(after_vals)}d)" if after_vals else "— (0d)"
    return f"{before_str} → {after_str}"


def _event_comparisons(daily_by_date, events):
    """Render accessible before/after bars using the same daily medians as the table."""
    if not events:
        return []
    latest = date.fromisoformat(max(daily_by_date)) if daily_by_date else None
    metrics = [
        ("Open-to-merge", "open_to_merge", " h"),
        ("Core job-hours/run", "core_hours_per_run", " h/run"),
        ("Runner wait", "wait", " h"),
        ("Core runs/day · workload context", "core_runs", ""),
    ]
    ordered = sorted(events, key=lambda e: e["landing_date"], reverse=True)
    selected = next((e for e in ordered if latest and (latest - date.fromisoformat(e["landing_date"])).days >= 14), ordered[0])
    lines = ['<div class="flow-event-list">']
    for event in ordered:
        landed = date.fromisoformat(event["landing_date"])
        elapsed = max(0, min(14, (latest - landed).days)) if latest else 0
        before = [(landed - timedelta(days=n)).isoformat() for n in range(14, 0, -1)]
        after = [(landed + timedelta(days=n)).isoformat() for n in range(1, elapsed + 1)]
        overlaps = [
            other for other in events
            if (other["kind"], other["number"]) != (event["kind"], event["number"])
            and abs((date.fromisoformat(other["landing_date"]) - landed).days) <= 14
        ]
        expanded = " open" if event is selected else ""
        state = f" · collecting {elapsed}/14 days" if elapsed < 14 else ""
        lines.extend([
            f'<details class="flow-event" id="{_event_anchor(event)}" data-flow-event-date="{landed}"{expanded}>',
            f'<summary>#{int(event["number"])} · {html.escape(event["title"])} · {landed}{state}</summary>',
            f'<p><a href="{html.escape(event["url"], quote=True)}">Open original event</a> · '
            f'14 days on each side, excluding {landed}.</p>',
        ])
        if elapsed < 14:
            lines.append(f'<p class="flow-gap-note">After window is still collecting ({elapsed}/14 days).</p>')
        if overlaps:
            links = ", ".join(
                f'<a href="#{_event_anchor(e)}">#{int(e["number"])}</a>' for e in overlaps
            )
            lines.append(f'<p class="flow-gap-note">Overlapping events within 14 days · {links}</p>')
        lines.append('<div class="flow-comparisons">')
        for label, key, unit in metrics:
            samples = [
                [v for d in window if d in daily_by_date
                 and (v := _daily_metric_for_event(daily_by_date[d], key)) is not None]
                for window in (before, after)
            ]
            vals = [median(s) if s else None for s in samples]
            scale = max((v for v in vals if v is not None), default=0) or 1
            factor, display_unit = 1, unit
            if (key in ("open_to_merge", "wait") or key.startswith("wait:")) and 0 < scale < 1:
                factor, display_unit = (60, " min") if scale >= 1 / 60 else (3600, " s")
            if key == "core_hours_per_run" and 0 < scale < 1:
                factor, display_unit = (60, " min/run") if scale >= 1 / 60 else (3600, " s/run")
            lines.append(f'<div class="flow-comparison"><strong>{html.escape(label)}</strong>')
            for side, val, sample in zip(("Before", "After"), vals, samples):
                width = 100 * val / scale if val is not None else 0
                value = f"{val * factor:.1f}{display_unit} ({len(sample)}d)" if val is not None else "No data (0d)"
                lines.append(
                    f'<div class="flow-bar-row"><span>{side}</span>'
                    f'<span class="flow-bar-track" aria-hidden="true"><span class="flow-bar" '
                    f'style="width:{width:.2f}%"></span></span><span>{html.escape(value)}</span></div>'
                )
            if elapsed == 14 and all(v is not None for v in vals):
                delta = vals[1] - vals[0]
                percent = f" · {100 * delta / vals[0]:+.1f}%" if vals[0] else ""
                coverage = " · partial data coverage" if any(len(s) < 14 for s in samples) else ""
                lines.append(f'<p class="flow-change">Observed change {delta * factor:+.1f}{display_unit}{percent}{coverage}</p>')
            elif elapsed < 14:
                lines.append('<p class="flow-change">Change pending until the 14-day window ends.</p>')
            else:
                lines.append('<p class="flow-change">Change unavailable without data on both sides.</p>')
            lines.append('</div>')
        lines.extend(['</div>', '</details>'])
    return lines + ['</div>', '']


def _overview(daily_dates, weeks):
    """Render the overview's shared chart period and aggregation labels."""
    last_date = daily_dates[-1] if daily_dates else None
    daily_label = f"Latest complete UTC day · {last_date}" if last_date else "No daily observations"
    if weeks:
        last_week = weeks[-1]
        suffix = f" · partial through {last_date}" if last_date < last_week["end"] else ""
        weekly_label = f"Latest ISO week · {last_week['start']}{suffix}"
    else:
        weekly_label = "No weekly observations"
    lines = [
        '<div class="flow-overview-header" markdown="1">', "",
        "## Improvement impact", "",
        '<fieldset class="flow-range-control"><legend>Chart period</legend>',
        '<label><input type="radio" name="flow-range" id="flow-range-daily" checked> Last 90 days</label>',
        '<label><input type="radio" name="flow-range" id="flow-range-history"> All history</label>',
        '</fieldset>', '', '</div>', "",
        '<div class="flow-range-daily">',
        f'<p class="flow-period-label">{html.escape(daily_label)}</p>',
        '</div>',
        '<div class="flow-range-history">',
        f'<p class="flow-period-label">{html.escape(weekly_label)} · rates are daily averages; backlog is the last value; latency and waits use pooled samples.</p>',
        '</div>',
    ]
    return lines


def _metric_bars(items):
    """Render labelled bars with visible counts and no color-only meaning."""
    peak = max((count for _, count in items), default=0) or 1
    lines = ['<div class="flow-metric-breakdown">']
    for label, count in items:
        lines.append(
            f'<div class="flow-bar-row"><span>{html.escape(label)}</span>'
            f'<span class="flow-bar-track" aria-hidden="true"><span class="flow-bar" '
            f'style="width:{100 * count / peak:.2f}%"></span></span><span>{int(count)}</span></div>'
        )
    return lines + ["</div>"]


def _quality_value(rows, metric):
    """Pool observed samples or paired totals across complete UTC days."""
    samples, numerator, denominator, days = [], 0.0, 0, 0
    for row in rows:
        if metric == "merge":
            values = (row.get("pr") or {}).get("open_to_merge_hours") or []
        elif metric == "wait":
            values = _allocated_wait_samples(row)
        elif metric.startswith("wait:"):
            runner = metric.split(":", 1)[1]
            values = ((((row.get("native_wait") or {}).get("by_runner") or {}).get(runner) or {})
                      .get("allocated_hours") or [])
        else:
            values = []
        if metric in ("merge", "wait") or metric.startswith("wait:"):
            if values:
                samples.extend(values)
                days += 1
        elif metric == "ci":
            runs = row.get("ci_runs") or {}
            hours_value = (row.get("ci_jobs") or {}).get("core_job_hours")
            count = runs.get("core_runs")
            if hours_value is not None and count and not runs.get("pending_core_runs", 0):
                numerator += hours_value
                denominator += count
                days += 1
        elif metric == "failure":
            jobs = row.get("ci_jobs") or {}
            failed, completed = jobs.get("failed_by_group"), jobs.get("completed_by_group")
            if failed is not None and completed is not None and sum(completed.values()) > 0:
                numerator += sum(failed.values())
                denominator += sum(completed.values())
                days += 1
    if samples:
        return median(samples), len(samples), days
    if denominator:
        return numerator / denominator * (100 if metric == "failure" else 1), denominator, days
    return None


def _daily_improvement(daily_by_date, daily_dates, events):
    """Show signed day-to-day improvements with pooled seven-day context."""
    metrics = [
        ("Open-to-merge median", "merge", "h", "h"),
        ("CI effort per run", "ci", "h/run", "h/run"),
        ("CI failure rate", "failure", "pp", "%"),
        ("Runner wait median", "wait", "h", "h"),
    ]
    lines = [
        '<div class="flow-daily-improvement" markdown="1">', "",
        '<h3 id="daily-improvement">Daily improvement</h3>',
        '<p class="flow-period-label">Previous UTC day − current UTC day · positive means lower</p>',
        '<div class="flow-delta-grid" markdown="1">', "",
    ]
    buckets = [{"start": d, "end": d} for d in daily_dates]
    for label, metric, unit, value_unit in metrics:
        points = []
        for day in daily_dates:
            current_day = date.fromisoformat(day)
            prev = (current_day - timedelta(days=1)).isoformat()
            older = (current_day - timedelta(days=2)).isoformat()
            earlier = _quality_value([daily_by_date.get(older, {})], metric)
            before = _quality_value([daily_by_date.get(prev, {})], metric)
            after = _quality_value([daily_by_date.get(day, {})], metric)
            if before is None or after is None:
                points.append(None)
                continue
            change = before[0] - after[0]
            point = {
                "value": change,
                "comparison": [before[0], after[0], before[1], after[1], value_unit],
            }
            if earlier is not None:
                previous_change = earlier[0] - before[0]
                point["acceleration_comparison"] = [previous_change, change,
                    [earlier[1], before[1], after[1]], unit + "/day"]
            points.append(point)
        figure = _render_chart_figure(
            f"Daily change · {label}", f"Improvement / {unit}", buckets,
            [{"name": "Δ", "points": points}], events, interactive=True,
            chart_id=f"flow-daily-change-{_slugify(metric)}", unit_suffix=unit, chart_kind="delta",
            gap_note="A day needs observations on both it and the preceding UTC day."
                     if any(p is None for p in points) else None,
        )
        lines.extend(['<div class="flow-chart-panel" markdown="1">', "",
                      f'<h4>{html.escape(label)}</h4>',
                      '<p class="flow-chart-subtitle">Daily change</p>', figure])
        if daily_dates:
            last = date.fromisoformat(daily_dates[-1])
            windows = [
                [(last - timedelta(days=n)).isoformat() for n in range(13, 6, -1)],
                [(last - timedelta(days=n)).isoformat() for n in range(6, -1, -1)],
            ]
            values = [_quality_value([daily_by_date.get(d, {}) for d in window], metric) for window in windows]
            if all(v is not None for v in values):
                a, b = values
                a_text = _fmt_value(a[0], " " + value_unit)
                b_text = _fmt_value(b[0], " " + value_unit)
                delta = _chart_value(a[0] - b[0], unit, signed=True)
                lines.append(f'<p class="flow-week-context">7d · {a_text} → {b_text} · Δ {delta} · {a[2]}/7 → {b[2]}/7 d</p>')
            else:
                lines.append('<p class="flow-week-context">7d · —</p>')
        lines.extend(["</div>", ""])
    lines.extend([
        "</div>", "",
        '<details class="flow-definition"><summary>Daily metric definitions</summary>',
        '<p>Daily differences compare consecutive complete UTC days. Positive values mean a decrease. '
        'Seven-day values pool samples or paired totals over adjacent windows. Coverage is shown in days. '
        'A daily change can reflect normal variation. PR merge time is a local proxy for delivery lead time.</p>',
        '<p>Acceleration is the current daily improvement minus the previous daily improvement. '
        'Positive values mean improvement is speeding up or deterioration is slowing. '
        'It requires three consecutive observed days and can amplify noise.</p>',
        '<ul><li>Merge time uses PR creation to merge, grouped by merge day.</li>'
        '<li>CI effort divides observed core job-hours, including retries, by core runs created that day. '
        'Pending runs and days with missing job steps are excluded.</li>'
        '<li>CI failure rate divides failed eligible jobs by all eligible completed jobs. '
        'Observed retry attempts are included.</li>'
        '<li>Runner wait uses the median of allocated build waits pooled across all runner labels.</li></ul>',
        '<p><a href="https://dora.dev/guides/dora-metrics/">DORA delivery metrics</a> · '
        '<a href="https://itl.nist.gov/div898/handbook/pmc/section3/pmc322.htm">NIST process variation</a></p>',
        "</details>", "", "</div>", "",
    ])
    return lines


def _review_and_failure_summary(daily_by_date, observations, review_context=None):
    """Show the latest review queue and recent CI failures before historical charts."""
    latest = observations[-1] if observations else {}
    queue = latest.get("pr_review")
    lines = ["## Current review queue", ""]
    if queue is None:
        if latest.get("open_prs") is not None:
            lines.extend([f'{int(latest["open_prs"])} open PRs at the last observation.', ""])
        lines.extend([
            "First-review queue has not been collected yet. "
            "The next successful collection will populate this view.",
            "",
        ])
    else:
        observed = html.escape(latest["observed_at"])
        lines.extend([
            f'<p class="flow-period-label">Snapshot · {observed} · '
            f'{int(latest["open_prs"])} open PRs</p>',
            '<div class="flow-queue-panel">',
            '<div class="flow-queue-status">',
            '<dl class="flow-queue-stats">',
        ])
        for label, key in (
            ("No first review submitted", "awaiting_first_review"),
            ("Reviewed at least once", "reviewed"),
            ("Draft", "draft"),
            ("Unknown", "unknown"),
        ):
            lines.append(f'<div><dt>{label}</dt><dd>{int(queue[key])}</dd></div>')
        lines.extend(['</dl>', '</div>'])
        queue_view = flow_review_context.render_queue(queue, review_context, latest.get("observed_at"))
        if queue_view:
            lines.append(queue_view)
        elif queue.get("awaiting_first_review") == 0:
            lines.append('<p>No known PRs are awaiting a first review.</p>')
        lines.extend(['</div>', ''])
        if queue["unknown"]:
            lines.extend(["Some PRs could not be classified. The waiting count may be incomplete.", ""])
        lines.extend([
            '<details class="flow-definition"><summary>How the review queue is measured</summary>',
            '<p>A first review is a submitted review by a human other than the author. '
            'Age starts at PR creation and can include draft time. A reviewed PR may still '
            'need changes or another review. Creation age does not establish a delay. '
            'Version groups use explicit milestones, named trackers or title versions compared with '
            'the main workspace version. Unknown includes unavailable API results or the request limit.</p>',
            '</details>', '',
        ])

    last_day = max(daily_by_date) if daily_by_date else None
    days = _date_range((date.fromisoformat(last_day) - timedelta(days=6)).isoformat(), last_day) if last_day else []
    covered = []
    for day in days:
        jobs = (daily_by_date.get(day) or {}).get("ci_jobs") or {}
        if jobs.get("failed_by_group") is not None and jobs.get("completed_by_group") is not None:
            covered.append((day, jobs))
    lines.extend(["## Recent CI failures", ""])
    if not covered:
        lines.extend([
            "Failure rates have not been collected yet. Older counts without a matching "
            "completed-job denominator are excluded.",
            "",
        ])
    else:
        failed, completed = Counter(), Counter()
        runs = {}
        for day, jobs in reversed(covered):
            failed.update(jobs["failed_by_group"])
            completed.update(jobs["completed_by_group"])
            for group, ids in (jobs.get("failed_runs_by_group") or {}).items():
                if group not in FAILED_JOB_GROUPS and group != "Other":
                    continue
                dest = runs.setdefault(group, [])
                for run_id in ids:
                    if type(run_id) is int and run_id > 0 and run_id not in dest and len(dest) < 3:
                        dest.append(run_id)
        total_failed, total_completed = sum(failed.values()), sum(completed.values())
        rate = f"{100 * total_failed / total_completed:.1f}%" if total_completed else "—"
        lines.extend([
            f'<p class="flow-period-label">Last 7 complete UTC days through {last_day} · '
            f'{len(covered)}/7 days with job counts</p>',
            f'<p class="flow-ci-total"><strong>{total_failed} / {total_completed}</strong> '
            f'eligible jobs failed · {rate}</p>',
            '',
        ])
        groups = [(g, n) for g, n in failed.items()
                  if n and (g in FAILED_JOB_GROUPS or g == "Other")]
        if groups:
            lines.extend(["| Job group | Failed / eligible | Failure rate | Affected runs |",
                          "|---|---:|---:|---|"])
            for group, count in sorted(groups, key=lambda item: (-item[1], item[0])):
                denominator = completed[group]
                percent = f"{100 * count / denominator:.1f}%" if denominator else "—"
                bar = (
                    f'<span class="flow-rate-track" aria-hidden="true"><span class="flow-rate-bar" '
                    f'style="width:{min(100, 100 * count / denominator):.2f}%"></span></span>'
                    if denominator else ""
                )
                links = " · ".join(
                    f"[Run {run_id}]({REPO_WEB}/actions/runs/{run_id})"
                    for run_id in runs.get(group, [])
                ) or "—"
                lines.append(f"| {group} | {count} / {denominator} | {percent}{bar} | {links} |")
            lines.append("")
        else:
            lines.extend(["No failed jobs in the covered days.", ""])
        lines.extend([
            "Eligible jobs have a success, failure, timeout or startup-failure conclusion. "
            "Counts include observed retry attempts. Job groups identify where to investigate; "
            "the cause is recorded in the run logs.",
            "",
        ])
    lines.extend([f"[Open core CI runs]({REPO_WEB}/actions/workflows/ci.yml)", ""])

    reviews = [
        (day, daily_by_date[day]["pr_review"]) for day in days
        if (daily_by_date.get(day) or {}).get("pr_review") is not None
    ]
    if reviews:
        samples = [v for _, row in reviews for v in row["first_review_hours"]]
        med, tail = latency_stats(samples)
        value = f"{med:.1f} / {tail:.1f} h" if samples else "—"
        missing = sum(row["without_review"] for _, row in reviews)
        unknown = sum(row["unknown"] for _, row in reviews)
        lines.extend([
            '<details class="flow-definition"><summary>First-review time for merged PRs</summary>',
            f'<p>Median / P90 {value} · {len(samples)} measured · {missing} without a qualifying review · '
            f'{unknown} unknown · {len(reviews)}/7 days collected. Time starts at creation and can include draft time.</p>',
            '</details>', '',
        ])
    return lines


def render_from_store(daily_by_date, observations, events, now=None, outcomes=None, review_context=None, slices=None):
    """Render docs/development/flow.md purely from persisted JSON/JSONL records."""
    dates = sorted(daily_by_date)
    latest_obs = observations[-1] if observations else None
    if latest_obs:
        open_age_str = latency(latest_obs.get("open_age_hours") or [])
        open_7d = latest_obs["open_at_least_7d"]
    else:
        open_age_str = "—"
        open_7d = 0

    history_span = f"History from {dates[0]} to {dates[-1]} ({len(dates)} UTC days stored; tables show the last 7 complete UTC days)." if dates else "No daily history stored yet."

    lines = [
        "---",
        "template: flow-dashboard.html",
        "---",
        "",
    ]

    # Build daily (last 90 calendar days) and weekly (all history) buckets.
    if dates:
        last_d = date.fromisoformat(dates[-1])
        start_90 = max(date.fromisoformat(dates[0]), last_d - timedelta(days=89))
        daily_dates = _date_range(start_90.isoformat(), dates[-1])
    else:
        daily_dates = []
    daily_buckets = [{"start": d, "end": d} for d in daily_dates]
    weeks = _aggregate_weeks(daily_by_date)
    weekly_buckets = [{"start": w["start"], "end": min(w["end"], dates[-1])} for w in weeks]
    overview_header = _overview(daily_dates, weeks)
    overview_index = len(lines)
    overview_charts = []
    context_charts = []
    summary = _review_and_failure_summary(daily_by_date, observations, review_context)
    ci_start = summary.index("## Recent CI failures")
    lines.extend([
        '<div class="flow-status-grid" markdown="1">',
        '<section class="flow-status-panel" markdown="1">',
        "",
        *([flow_slices_view.work_queue(slices)] if slices else summary[:ci_start]),
    ])
    if latest_obs and not slices:
        lines.extend([
            '<details class="flow-definition"><summary>Open PR age at observation</summary>',
            f'<p>Median / P90 {open_age_str} hours · {open_7d} open at least 7 days.</p>',
            '</details>', '',
        ])
    lines.extend([
        '</section>', '',
        '<section class="flow-status-panel" markdown="1">',
        '',
        *summary[ci_start:],
        '</section>', '',
        '</div>', '',
    ])
    lines.extend([
        "## History and comparisons", "",
        f"{history_span} The charts use complete UTC days.",
        "",
        '<details class="flow-history" markdown="1">',
        '<summary>Historical charts and source tables</summary>',
        "",
    ])
    history_start = len(lines)

    def d_point(d, val, label, unit="", extra=""):
        if val is None:
            return None
        tip = f"{label} on {d}: {val:.2f}{unit}" if isinstance(val, float) else f"{label} on {d}: {val}{unit}"
        if extra:
            tip += f" ({extra})"
        return {"value": float(val), "title": tip}

    def w_count_point(w, val, meta, label, unit=""):
        if val is None or meta is None:
            return None
        total, n_days = meta
        tot_str = f"{total:.2f}" if isinstance(total, float) else f"{total}"
        return {
            "value": float(val),
            "coverage_days": n_days,
            "title": f"{label} ({w['start']}..{w['end']}): {val:.2f}{unit}/day avg (total {tot_str}, {n_days}/7 days)",
        }

    # --- Pull request flow ---
    lines.extend([
        "## Pull request details",
        "",
    ])
    _emit_tabbed_chart(
        context_charts,
        heading="Pull requests opened and merged per day",
        title="Pull requests opened and merged per day",
        y_label="PRs / day",
        daily_buckets=daily_buckets,
        daily_series=[
            {"name": "Opened", "points": [d_point(d, (daily_by_date.get(d, {}).get("pr") or {}).get("opened"), "Opened") for d in daily_dates]},
            {"name": "Merged", "points": [d_point(d, (daily_by_date.get(d, {}).get("pr") or {}).get("merged"), "Merged") for d in daily_dates]},
        ],
        weekly_buckets=weekly_buckets,
        weekly_series=[
            {"name": "Opened", "points": [w_count_point(w, w["opened"], w["opened_meta"], "Opened") for w in weeks]},
            {"name": "Merged", "points": [w_count_point(w, w["merged"], w["merged_meta"], "Merged") for w in weeks]},
        ],
        events=events,
        gap_reason="PR history is missing",
        show_events=True,
        chart_kind="bars",
    )
    _emit_tabbed_chart(
        lines,
        heading="Open pull requests at end of UTC day",
        title="Open pull requests at end of UTC day",
        y_label="Open PRs",
        daily_buckets=daily_buckets,
        daily_series=[
            {"name": "Open PRs", "points": [d_point(d, (daily_by_date.get(d, {}).get("pr") or {}).get("open_eod"), "Open PRs") for d in daily_dates]},
        ],
        weekly_buckets=weekly_buckets,
        weekly_series=[
            {
                "name": "Open PRs",
                "points": [
                    None if w["open_eod"] is None else {"value": float(w["open_eod"]), "title": f"Open PRs ({w['start']}..{w['end']} end): {w['open_eod']}"}
                    for w in weeks
                ],
            },
        ],
        events=events,
        gap_reason="PR history is missing",
    )

    def d_otm(d, idx_stat):
        pr = (daily_by_date.get(d) or {}).get("pr") or {}
        vals = pr.get("open_to_merge_hours") or []
        med, ninety = latency_stats(vals)
        val = med if idx_stat == "median" else ninety
        if val is None:
            return None
        label = "Median" if idx_stat == "median" else "P90"
        return {"value": float(val), "sample_n": len(vals), "title": f"{d} · {label} {val:.1f} h · n={len(vals)}"}

    _emit_tabbed_chart(
        overview_charts,
        heading="Open-to-merge latency",
        title="Open-to-merge latency (hours)",
        y_label="Hours",
        daily_buckets=daily_buckets,
        daily_series=[
            {"name": "Median", "points": [d_otm(d, "median") for d in daily_dates]},
            {"name": "P90", "points": [d_otm(d, "p90") for d in daily_dates]},
        ],
        weekly_buckets=weekly_buckets,
        weekly_series=[
            {
                "name": "Median",
                "points": [
                    None if w["otm_median"] is None else {"value": float(w["otm_median"]), "sample_n": w["otm_n"], "title": f"{w['start']}–{w['end']} · Median {w['otm_median']:.1f} h · n={w['otm_n']}"}
                    for w in weeks
                ],
            },
            {
                "name": "P90",
                "points": [
                    None if w["otm_p90"] is None else {"value": float(w["otm_p90"]), "sample_n": w["otm_n"], "title": f"{w['start']}–{w['end']} · P90 {w['otm_p90']:.1f} h · n={w['otm_n']}"}
                    for w in weeks
                ],
            },
        ],
        events=events,
        gap_reason="no PRs were merged",
        band_pair=(0, 1),
        unit_suffix="h",
        show_events=True,
    )

    last7_dates = dates[-7:]
    lines.extend([
        '??? "Last 7 days table"',
        "",
        "    | UTC date | Opened | Merged | Into main | Closed unmerged | Change in merges/day | Open to merge, median / P90 (h) |",
        "    |---|---:|---:|---:|---:|---:|---:|",
    ])
    previous = None
    for d in last7_dates:
        pr = (daily_by_date[d].get("pr") or {})
        opened = pr.get("opened", 0)
        merged = pr.get("merged", 0)
        into_main = pr.get("into_main", 0)
        closed = pr.get("closed_unmerged", 0)
        delta = "—" if previous is None else f"{merged - previous:+d}"
        otm_str = latency(pr.get("open_to_merge_hours") or [])
        lines.append(f"    | {d} | {opened} | {merged} | {into_main} | {closed} | {delta} | {otm_str} |")
        previous = merged
    lines.extend([
        "",
        "    Latency uses creation to merge, including draft time, grouped by merge date. "
        "P90 uses nearest rank. A dash means no observation. Merges include candidate and stacked branches; "
        "they measure integration activity, not accepted features.",
        "",
    ])

    # --- GitHub Actions usage ---
    lines.extend([
        "## GitHub Actions usage",
        "",
        f"[Core CI workflow and runs]({REPO_WEB}/actions/workflows/ci.yml)",
        "",
    ])
    _emit_tabbed_chart(
        lines,
        heading="Core CI runs, failures, and retries per day",
        title="Core CI runs, failures, and retries per day",
        y_label="Count / day",
        daily_buckets=daily_buckets,
        daily_series=[
            {"name": "Core runs", "points": [d_point(d, (daily_by_date.get(d, {}).get("ci_runs") or {}).get("core_runs"), "Core runs") for d in daily_dates]},
            {"name": "Failed", "points": [d_point(d, (daily_by_date.get(d, {}).get("ci_runs") or {}).get("failed_core_runs"), "Failed core runs") for d in daily_dates]},
            {"name": "Retries", "points": [d_point(d, (daily_by_date.get(d, {}).get("ci_runs") or {}).get("core_retries"), "Core retries") for d in daily_dates]},
        ],
        weekly_buckets=weekly_buckets,
        weekly_series=[
            {"name": "Core runs", "points": [w_count_point(w, w["core_runs"], w["core_runs_meta"], "Core runs") for w in weeks]},
            {"name": "Failed", "points": [w_count_point(w, w["failed_core_runs"], w["failed_core_runs_meta"], "Failed core runs") for w in weeks]},
            {"name": "Retries", "points": [w_count_point(w, w["core_retries"], w["core_retries_meta"], "Core retries") for w in weeks]},
        ],
        events=events,
        gap_reason="GitHub Actions run history is not available",
    )
    _emit_tabbed_chart(
        overview_charts,
        heading="Core CI job-hours per run",
        title="Core CI job-hours per run",
        y_label="Job-hours / run",
        daily_buckets=daily_buckets,
        daily_series=[
            {"name": "Job-hours", "points": [
                d_point(d, _core_hours_per_run(daily_by_date.get(d) or {}), "Job-hours per run", " h/run")
                for d in daily_dates
            ]},
        ],
        weekly_buckets=weekly_buckets,
        weekly_series=[
            {"name": "Job-hours", "points": [
                None if w["core_hours_per_run"] is None else {
                    "value": w["core_hours_per_run"],
                    "sample_n": w["core_hours_per_run_meta"][1],
                    "coverage_days": w["core_hours_per_run_meta"][2],
                    "title": f"Job-hours per run ({w['start']}..{w['end']}): {w['core_hours_per_run']:.2f} h/run "
                             f"({w['core_hours_per_run_meta'][1]} runs, {w['core_hours_per_run_meta'][2]} days)",
                } for w in weeks
            ]},
        ],
        events=events,
        gap_reason="job-hours or run counts were unavailable, or no core runs were created",
        unit_suffix="h/run",
        show_events=True,
    )
    _emit_tabbed_chart(
        lines,
        heading="Core CI job-hours per day",
        title="Core CI job-hours per day",
        y_label="Job-hours / day",
        daily_buckets=daily_buckets,
        daily_series=[
            {"name": "Core job-hours", "points": [d_point(d, (daily_by_date.get(d, {}).get("ci_jobs") or {}).get("core_job_hours"), "Core job-hours", " h") for d in daily_dates]},
        ],
        weekly_buckets=weekly_buckets,
        weekly_series=[
            {"name": "Core job-hours", "points": [w_count_point(w, w["core_job_hours"], w["core_job_hours_meta"], "Core job-hours", " h") for w in weeks]},
        ],
        events=events,
        gap_reason="step timestamps were unavailable or run history ended",
        unit_suffix="h",
        show_events=True,
    )
    _emit_tabbed_chart(
        lines,
        heading="Cancelled unallocated core jobs per day",
        title="Cancelled unallocated core jobs per day",
        y_label="Jobs / day",
        daily_buckets=daily_buckets,
        daily_series=[
            {"name": "Cancelled unallocated", "points": [d_point(d, (daily_by_date.get(d, {}).get("ci_jobs") or {}).get("cancelled_unallocated_core_jobs"), "Cancelled unallocated") for d in daily_dates]},
        ],
        weekly_buckets=weekly_buckets,
        weekly_series=[
            {"name": "Cancelled unallocated", "points": [w_count_point(w, w["unassigned"], w["unassigned_meta"], "Cancelled unallocated") for w in weeks]},
        ],
        events=events,
        gap_reason="GitHub Actions job history is not available",
    )

    lines.extend([
        '??? "Last 7 days table"',
        "",
        "    | UTC date | All runs | All retries | Core runs | Core retries | Failed core runs | Pending core runs | Cancelled unallocated core jobs | Core job-hours |",
        "    |---|---:|---:|---:|---:|---:|---:|---:|---:|",
    ])
    for d in last7_dates:
        cr = daily_by_date[d].get("ci_runs") or {}
        cj = daily_by_date[d].get("ci_jobs") or {}
        jh = cj.get("core_job_hours")
        jh_str = "—" if jh is None else f"{jh:.2f}"
        lines.append(
            f"    | {d} | {cr.get('all_runs', 0)} | {cr.get('all_retries', 0)} | "
            f"{cr.get('core_runs', 0)} | {cr.get('core_retries', 0)} | {cr.get('failed_core_runs', 0)} | "
            f"{cr.get('pending_core_runs', 0)} | {cj.get('cancelled_unallocated_core_jobs', 0)} | {jh_str} |"
        )
    lines.extend([
        "",
        '<details class="flow-definition"><summary>CI measurement definitions</summary>',
        '<p>Runs use their original UTC creation date. Job-hours sum the first-to-last completed step interval '
        'for assigned jobs, including observed retries and parallel jobs. CI job-hours per run use paired totals. '
        'Queue time and billing are excluded. Pending runs can add time.</p>',
        '</details>',
        "",
    ])

    # --- Native build runner wait ---
    lines.extend([
        "## Native build runner wait",
        "",
        '<details class="flow-definition"><summary>Runner wait definition</summary>',
        '<p>Wait starts at the later of job creation or Change scope success and ends at the first recorded step '
        'or cancellation. Setup can be included. Queued jobs are measured to observation time. '
        'Unknown samples are excluded. Parallel waits are summed in job-hours.</p>',
        '</details>',
        "",
    ])

    def d_runner_wait(d):
        samples = _allocated_wait_samples(daily_by_date.get(d) or {})
        med, ninety = latency_stats(samples)
        if med is None:
            return None
        return {
            "value": float(med),
            "sample_n": len(samples),
            "title": f"{d} · Median {med:.2f} h · n={len(samples)}",
        }

    def w_runner_wait(w):
        if w["wait_median"] is None:
            return None
        return {
            "value": float(w["wait_median"]),
            "sample_n": w["wait_n"],
            "title": f"{w['start']}–{w['end']} · Median {w['wait_median']:.2f} h · n={w['wait_n']}",
        }

    _emit_tabbed_chart(
        overview_charts,
        heading="Allocated build wait median",
        title="Allocated build wait median (hours)",
        y_label="Hours",
        daily_buckets=daily_buckets,
        daily_series=[{"name": "Median", "points": [d_runner_wait(d) for d in daily_dates]}],
        weekly_buckets=weekly_buckets,
        weekly_series=[{"name": "Median", "points": [w_runner_wait(w) for w in weeks]}],
        events=events,
        gap_reason="Change scope / step timestamps were unavailable or no builds allocated",
        unit_suffix="h",
        show_events=True,
    )

    lines.extend([
        '??? "Last 7 days table"',
        "",
        "    | Runner label | Allocated jobs | Wait median / P90 (h) | Cancelled unallocated | Wait lost to cancellation (job-h) | Waiting now | Oldest current wait (h) | Unknown samples |",
        "    |---|---:|---:|---:|---:|---:|---:|---:|",
    ])
    agg_runners = {}
    for d in last7_dates:
        nw = daily_by_date[d].get("native_wait") or {}
        for lbl, info in (nw.get("by_runner") or {}).items():
            slot = agg_runners.setdefault(lbl, {"alloc": [], "cancel": [], "unknown": 0})
            slot["alloc"].extend(info.get("allocated_hours") or [])
            slot["cancel"].extend(info.get("cancelled_hours") or [])
            slot["unknown"] += info.get("unknown_count", 0)
    obs_wait = (latest_obs or {}).get("waiting_now_by_runner") or {}
    table_labels = sorted(
        set(agg_runners)
        | {lbl for lbl, info in obs_wait.items() if info.get("count", 0) > 0}
    )
    for lbl in table_labels:
        slot = agg_runners.get(lbl, {"alloc": [], "cancel": [], "unknown": 0})
        w_info = obs_wait.get(lbl, {"count": 0, "oldest_hours": None})
        oldest = f"{w_info['oldest_hours']:.2f}" if w_info.get("oldest_hours") is not None else "—"
        lines.append(
            f"    | {lbl} | {len(slot['alloc'])} | {latency(slot['alloc'])} | "
            f"{len(slot['cancel'])} | {sum(slot['cancel']):.2f} | {w_info.get('count', 0)} | {oldest} | {slot['unknown']} |"
        )
    lines.append("")

    _emit_tabbed_chart(
        lines,
        heading="Finished native build wait job-hours per day",
        title="Finished native build wait job-hours per day",
        y_label="Job-hours / day",
        daily_buckets=daily_buckets,
        daily_series=[
            {"name": "Allocated wait", "points": [d_point(d, (daily_by_date.get(d, {}).get("native_wait") or {}).get("wait_allocated_hours"), "Allocated wait", " job-h") for d in daily_dates]},
            {"name": "Cancelled wait", "points": [d_point(d, (daily_by_date.get(d, {}).get("native_wait") or {}).get("wait_cancelled_hours"), "Cancelled wait", " job-h") for d in daily_dates]},
        ],
        weekly_buckets=weekly_buckets,
        weekly_series=[
            {"name": "Allocated wait", "points": [w_count_point(w, w["wait_allocated"], w["wait_allocated_meta"], "Allocated wait", " job-h") for w in weeks]},
            {"name": "Cancelled wait", "points": [w_count_point(w, w["wait_cancelled"], w["wait_cancelled_meta"], "Cancelled wait", " job-h") for w in weeks]},
        ],
        events=events,
        gap_reason="Change scope and step timestamps were not available together",
        unit_suffix="h",
    )

    lines.extend([
        '??? "Last 7 days table"',
        "",
        "    | UTC date | Wait before allocated builds (job-h) | Wait before cancelled builds (job-h) |",
        "    |---|---:|---:|",
    ])
    for d in last7_dates:
        nw = daily_by_date[d].get("native_wait") or {}
        wa = nw.get("wait_allocated_hours")
        wc = nw.get("wait_cancelled_hours")
        wa_s = "—" if wa is None else f"{wa:.2f}"
        wc_s = "—" if wc is None else f"{wc:.2f}"
        lines.append(f"    | {d} | {wa_s} | {wc_s} |")
    lines.append("")

    # --- Flow improvements ---
    lines.extend([
        "## Improvement comparison data",
        "",
        '<details class="flow-definition"><summary>Event definitions</summary>',
        '<p>Events use issues and PRs labeled development-process. Markers use the main landing date '
        'or issue close date. Bottom ticks mark issue creation. Comparisons exclude the landing day '
        'and cannot establish causality.</p>',
        '</details>',
        "",
    ])
    if not events:
        lines.append("No landed `development-process` events recorded yet.")
    else:
        latest_date_str = dates[-1] if dates else None
        lines.extend([
            "| Event | Landed (UTC) | Core runs/day | Core job-hours/day | Runner wait (h) | Open-to-merge (h) | Overlapping events |",
            "|---|---|---|---|---|---|---|",
        ])
        for ev in events:
            land_d = date.fromisoformat(ev["landing_date"])
            ev_link = f"[#{ev['number']}]({ev['url']}) {ev['title']}"
            if ev.get("issue_number") and ev["issue_number"] != ev["number"]:
                ev_link += f" ([issue #{ev['issue_number']}]({ev['issue_url']}))"
            overlaps = []
            for other in events:
                if (other["kind"], other["number"]) == (ev["kind"], ev["number"]):
                    continue
                if abs((date.fromisoformat(other["landing_date"]) - land_d).days) <= 14:
                    overlaps.append(f"[#{other['number']}]({other['url']}) ({other['landing_date']})")
            overlap_str = ", ".join(overlaps) if overlaps else "—"
            cells = [
                _before_after_cell(daily_by_date, ev["landing_date"], latest_date_str, "core_runs", 1),
                _before_after_cell(daily_by_date, ev["landing_date"], latest_date_str, "core_job_hours", 1),
                _before_after_cell(daily_by_date, ev["landing_date"], latest_date_str, "wait", 1),
                _before_after_cell(daily_by_date, ev["landing_date"], latest_date_str, "open_to_merge", 1),
            ]
            lines.append(
                f"| {ev_link} | {ev['landing_date']} | " + " | ".join(cells) + f" | {overlap_str} |"
            )
    lines.append("")
    # Keep generic daily differences and event comparisons in the history.
    impact_details = _event_comparisons(daily_by_date, events) if events else [
        "No landed `development-process` events recorded yet.", "",
    ]
    lines.extend(overview_header + _daily_improvement(daily_by_date, daily_dates, events) + overview_charts + context_charts + [
        '',
        '<button type="button" class="flow-clear" hidden>Clear date selection</button>',
        '<p class="flow-live" role="status" aria-live="polite"></p>', '',
        '## Changes by intervention', '',
        '<p class="flow-gap-note">14 UTC days before / after · Daily medians · Landing day excluded · '
        'Workload and overlapping changes can affect results.</p>', '',
    ] + impact_details)
    # Keep chart headings accessible inside the expandable history while keeping
    # the page navigation focused on the operational sections.
    for index in range(history_start, len(lines)):
        match = re.fullmatch(r"(#{2,3}) (.+)", lines[index])
        if match:
            level = "h3" if len(match[1]) == 2 else "h4"
            label = match[2]
            lines[index] = f'<{level} id="{_slugify(label)}">{html.escape(label)}</{level}>'
    lines[overview_index:overview_index] = flow_improvement.render(outcomes, daily_by_date, now, slices)
    # Place adjacent chart panels in a responsive grid. Other content keeps its
    # original order, including the event comparisons and source tables.
    panel_start = '<section class="flow-chart-panel" markdown="1">'
    grouped = []
    index = 0
    while index < len(lines):
        if lines[index] != panel_start:
            grouped.append(lines[index])
            index += 1
            continue
        grouped.extend(['<div class="flow-chart-grid" markdown="1">', ""])
        while index < len(lines) and lines[index] == panel_start:
            end = lines.index("</section>", index)
            grouped.extend(lines[index:end + 1])
            index = end + 1
            while index < len(lines) and lines[index] == "":
                index += 1
            grouped.append("")
        grouped.extend(["</div>", ""])
    lines = grouped
    lines.extend(["", "</details>", ""])
    return "\n".join(lines) + "\n"


def render(now=None, fetch=get, data_dir=None):
    """Render flow markdown from data_dir without API calls, or via in-memory collect."""
    if data_dir is not None:
        return render_from_store(
            load_daily(data_dir),
            load_observations(data_dir),
            load_events(data_dir),
            now=now,
            outcomes=load_improvement(data_dir),
            review_context=load_review_context(data_dir),
            slices=load_slices(data_dir),
        )
    if now is None:
        now = datetime.now(UTC)
    snap = collect_snapshot(now, fetch, include_review_metrics=True)
    return render_from_store(snap["daily_records"], [snap["observation"]], [], now=snap["now"],
                             outcomes=load_improvement())


def _build_parser():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command")

    p_collect = sub.add_parser("collect", help="Collect last 7 days + live observation into data-dir")
    p_collect.add_argument("--data-dir", type=Path, required=True)
    p_collect.add_argument("--output", type=Path)

    p_backfill = sub.add_parser("backfill", help="Resumable budgeted backfill of historical data")
    p_backfill.add_argument("--data-dir", type=Path, required=True)
    p_backfill.add_argument("--budget", type=int, default=500)
    p_backfill.add_argument("--start-date", default=DEFAULT_PR_START)
    p_backfill.add_argument("--ci-start-date", default=DEFAULT_CI_START)
    p_backfill.add_argument("--end-date")

    p_render = sub.add_parser("render", help="Render docs/development/flow.md from data-dir")
    p_render.add_argument("--data-dir", type=Path, required=True)
    p_render.add_argument("--output", type=Path, required=True)

    return parser


def main(argv=None):
    if argv is None:
        argv = sys.argv[1:]
    # Preserve positional-output invocation: `python scripts/development_flow.py OUTPUT`
    if argv and argv[0] not in ("collect", "backfill", "render", "-h", "--help"):
        Path(argv[0]).write_text(render(datetime.now(UTC)), encoding="utf-8")
        return 0

    args = _build_parser().parse_args(argv)
    if args.command == "collect":
        snap, daily_by_date, events = collect_to_store(args.data_dir)
        if args.output:
            args.output.parent.mkdir(parents=True, exist_ok=True)
            args.output.write_text(
                render_from_store(daily_by_date, load_observations(args.data_dir), events,
                                  outcomes=load_improvement(args.data_dir), slices=load_slices(args.data_dir)),
                encoding="utf-8",
            )
        print(f"Collected {len(snap['days'])} days through {snap['days'][-1]} ({len(events)} events).")
        return 0

    if args.command == "backfill":
        summary = backfill(
            args.data_dir,
            budget=args.budget,
            start_date=args.start_date,
            ci_start_date=args.ci_start_date,
            end_date=args.end_date,
        )
        print(
            f"Backfill: used={summary['requests_used']} requests, "
            f"pr_filled={summary['pr_filled']}, ci_filled={summary['ci_filled']}, "
            f"stopped_at={summary['stopped_at']}"
        )
        return 0

    if args.command == "render":
        md = render(data_dir=args.data_dir)
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(md, encoding="utf-8")
        return 0

    _build_parser().print_help()
    return 1


if __name__ == "__main__":
    raise SystemExit(main())

