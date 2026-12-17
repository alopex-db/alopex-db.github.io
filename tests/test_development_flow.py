import html
import json
import math
import re
import tempfile
import unittest
from unittest.mock import patch
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from scripts.development_flow import (
    _aggregate_weeks,
    _collect_day_ci,
    _core_hours_per_run,
    _daily_improvement,
    _daily_metric_for_event,
    _quality_value,
    _render_chart_figure,
    backfill,
    build_wait,
    collect,
    collect_events,
    collect_to_store,
    latency,
    load_daily,
    load_observations,
    render,
    render_svg,
    save_daily,
    save_events,
    save_observations,
    upsert_daily_records,
)

ROOT = Path(__file__).resolve().parents[1]
NOW = datetime(2026, 12, 16, 1, tzinfo=timezone.utc)
READY = NOW.replace(hour=0)


def _hex_to_rgb(hex_color):
    value = hex_color.lstrip("#")
    return tuple(int(value[i : i + 2], 16) / 255.0 for i in (0, 2, 4))


def _srgb_to_lin(channel):
    return channel / 12.92 if channel <= 0.04045 else ((channel + 0.055) / 1.055) ** 2.4


def _lin_to_srgb(channel):
    c = max(0.0, min(1.0, channel))
    return 12.92 * c if c <= 0.0031308 else 1.055 * (c ** (1.0 / 2.4)) - 0.055


def _contrast_ratio(hex1, hex2):
    def rel_lum(h):
        r, g, b = (_srgb_to_lin(c) for c in _hex_to_rgb(h))
        return 0.2126 * r + 0.7152 * g + 0.0722 * b

    l1, l2 = rel_lum(hex1), rel_lum(hex2)
    return (max(l1, l2) + 0.05) / (min(l1, l2) + 0.05)


_CVD_MATRICES = {
    "normal": [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
    "protanopia": [
        [0.152286, 1.052583, -0.204868],
        [0.114503, 0.786281, 0.099216],
        [-0.003882, -0.048116, 1.051998],
    ],
    "deuteranopia": [
        [0.367322, 0.860646, -0.227968],
        [0.280085, 0.672501, 0.047413],
        [-0.011820, 0.042940, 0.968881],
    ],
    "tritanopia": [
        [1.255528, -0.076749, -0.178779],
        [-0.078411, 0.930809, 0.147602],
        [0.004733, 0.691367, 0.303900],
    ],
}


def _delta_e_cvd(hex1, hex2, kind):
    def sim(h):
        lin = [_srgb_to_lin(c) for c in _hex_to_rgb(h)]
        m = _CVD_MATRICES[kind]
        return tuple(_lin_to_srgb(sum(m[i][j] * lin[j] for j in range(3))) for i in range(3))

    def lab(rgb):
        r, g, b = (_srgb_to_lin(c) for c in rgb)
        x = (r * 0.4124564 + g * 0.3575761 + b * 0.1804375) / 0.95047
        y = (r * 0.2126729 + g * 0.7151522 + b * 0.0721750) / 1.00000
        z = (r * 0.0193339 + g * 0.1191920 + b * 0.9503041) / 1.08883
        f = lambda t: t ** (1 / 3) if t > 0.008856 else 7.787 * t + 16 / 116
        fx, fy, fz = f(x), f(y), f(z)
        return (116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz))

    l1, a1, b1 = lab(sim(hex1))
    l2, a2, b2 = lab(sim(hex2))
    return math.sqrt((l1 - l2) ** 2 + (a1 - a2) ** 2 + (b1 - b2) ** 2)


class FlowTests(unittest.TestCase):
    def setUp(self):
        self.job = dict(
            name="Build (macos-latest)",
            status="queued",
            conclusion=None,
            runner_id=0,
            created_at="2026-12-15T23:00:00Z",
            completed_at=None,
            steps=[],
        )

    def test_dependency_wait_excluded_and_pending_is_censored(self):
        self.assertEqual(build_wait(self.job, READY, NOW), ("waiting", 1))
        self.assertIsNone(build_wait(self.job, None, NOW))

    def test_cancelled_without_allocation(self):
        self.job.update(
            status="completed",
            conclusion="cancelled",
            completed_at="2026-12-16T00:30:00Z",
        )
        self.assertEqual(build_wait(self.job, READY, NOW), ("cancelled", 0.5))

    def test_assigned_wait_uses_first_real_step(self):
        self.job.update(
            runner_id=1,
            steps=[dict(started_at="2026-12-16T00:15:00Z", conclusion="success")],
        )
        self.assertEqual(build_wait(self.job, READY, NOW), ("allocated", 0.25))

    def test_empty_window(self):
        def fetch(path):
            return {"workflow_runs": []} if path.startswith("actions/") else []

        rendered = render(NOW, fetch)
        self.assertIn("0 open PRs", rendered)
        self.assertIn("No known PRs are awaiting a first review", rendered)
        self.assertEqual(latency([]), "—")
        self.assertEqual(latency([0, 1, 5, 10]), "3.0 / 10.0")

    def test_retried_run_counts_actual_work_once(self):
        run = dict(
            id=1,
            path=".github/workflows/ci.yml",
            run_attempt=2,
            status="completed",
            conclusion="success",
        )
        scope = dict(
            name="Change scope",
            steps=[],
            run_attempt=1,
            runner_id=1,
            status="completed",
            conclusion="success",
            created_at="2026-12-15T14:00:00Z",
            started_at="2026-12-15T14:10:00Z",
            completed_at="2026-12-15T14:12:00Z",
        )
        cancelled = dict(
            self.job,
            run_attempt=1,
            status="completed",
            conclusion="cancelled",
            created_at="2026-12-15T14:00:00Z",
            started_at="2026-12-15T14:00:00Z",
            completed_at="2026-12-15T15:12:00Z",
        )
        allocated = dict(
            cancelled,
            run_attempt=2,
            runner_id=10,
            conclusion="success",
            created_at="2026-12-15T16:00:00Z",
            started_at="2026-12-15T16:30:00Z",
            completed_at="2026-12-15T17:00:00Z",
            steps=[
                dict(
                    started_at="2026-12-15T16:30:00Z",
                    completed_at="2026-12-15T17:00:00Z",
                    conclusion="success",
                )
            ],
        )

        def fetch(url):
            path = urlsplit(url)
            if path.path == "pulls":
                return []
            if path.path == "actions/runs":
                d = parse_qs(path.query)["created"][0]
                return {"workflow_runs": [run] if d == "2026-12-15" else []}
            return {"jobs": [scope, cancelled, dict(scope, run_attempt=2), allocated]}

        counts, _, _, waits = collect(NOW, fetch)
        c = counts["2026-12-15"]
        self.assertEqual((c["runs"], c["retries"], c["unassigned"], c["hours"]), (1, 1, 1, 0.5))
        self.assertEqual(waits["macos-latest", "allocated"], [0.5])
        self.assertEqual(waits["macos-latest", "cancelled"], [1.0])

    def test_incomplete_fetch_does_not_generate_zero_activity(self):
        def fail(_):
            raise OSError("unavailable")

        with self.assertRaises(OSError):
            render(NOW, fail)

    def test_upsert_and_freeze_older_than_7_days(self):
        frozen_old = {
            "date": "2026-12-01",
            "pr": {"definition": 1, "source": "reconstructed", "opened": 99, "merged": 12, "into_main": 5, "closed_unmerged": 0, "open_eod": 10, "open_to_merge_hours": [4.2]},
        }
        frozen_boundary = {
            "date": "2026-12-08",
            "pr": {"definition": 1, "source": "observed", "opened": 7, "merged": 3, "into_main": 2, "closed_unmerged": 1, "open_eod": 4, "open_to_merge_hours": [1.5]},
        }
        stale_window = {
            "date": "2026-12-10",
            "pr": {"definition": 1, "source": "reconstructed", "opened": 999, "merged": 0, "into_main": 0, "closed_unmerged": 0, "open_eod": 0, "open_to_merge_hours": []},
        }
        merged = upsert_daily_records(
            {"2026-12-01": frozen_old, "2026-12-08": frozen_boundary, "2026-12-10": stale_window},
            {
                "2026-12-08": {"date": "2026-12-08", "pr": {"opened": 0}},
                "2026-12-10": {"date": "2026-12-10", "pr": {"opened": 2}},
            },
            mutable_start="2026-12-09",
        )
        self.assertEqual(merged["2026-12-08"], frozen_boundary)
        self.assertEqual(merged["2026-12-10"]["pr"]["opened"], 2)

        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            save_daily(data_dir, {"2026-12-01": frozen_old, "2026-12-08": frozen_boundary, "2026-12-10": stale_window})
            save_observations(data_dir, [])

            def fetch(url):
                path = urlsplit(url).path
                if path == "pulls":
                    return []
                if path == "pulls/1020":
                    return {"head": {"sha": "a" * 40}}
                if path == "issues":
                    return []
                if path == "actions/runs":
                    return {"workflow_runs": []}
                if path == "actions/workflows/ci.yml/runs":
                    return {"workflow_runs": []}
                raise AssertionError(url)

            with patch("scripts.development_flow.flow_measurements.collect", return_value={"schema": 2}):
                collect_to_store(data_dir, now=NOW, fetch=fetch)
            stored = load_daily(data_dir)
            self.assertEqual(stored["2026-12-01"], frozen_old)
            self.assertEqual(stored["2026-12-08"], frozen_boundary)
            self.assertEqual(stored["2026-12-10"]["pr"]["source"], "observed")
            self.assertEqual(stored["2026-12-10"]["pr"]["opened"], 0)
            self.assertEqual(len(load_observations(data_dir)), 1)

            def failing_fetch(_):
                raise OSError("network down")

            with self.assertRaises(OSError):
                collect_to_store(data_dir, now=NOW, fetch=failing_fetch)
            self.assertEqual(load_daily(data_dir)["2026-12-08"], frozen_boundary)

    def test_backfill_resume_and_budget_stop(self):
        pr_list = [
            {
                "number": 1,
                "created_at": "2025-12-30T10:00:00Z",
                "merged_at": "2025-12-31T10:00:00Z",
                "closed_at": "2025-12-31T10:00:00Z",
                "base": {"ref": "main"},
            },
            {
                "number": 2,
                "created_at": "2025-12-30T12:00:00Z",
                "merged_at": None,
                "closed_at": None,
                "base": {"ref": "main"},
            },
        ]
        # Three CI days:
        # 2026-06-28: steps present, no Change scope -> core_job_hours computed, native_wait=None
        # 2026-06-29: steps=[] (purged), no Change scope -> core_job_hours=None, native_wait=None
        # 2026-06-30: Change scope + steps present -> both computed
        runs_by_day = {
            "2026-06-28": [dict(id=101, path=".github/workflows/ci.yml", run_attempt=1, status="completed", conclusion="success")],
            "2026-06-29": [dict(id=102, path=".github/workflows/ci.yml", run_attempt=1, status="completed", conclusion="success")],
            "2026-06-30": [dict(id=103, path=".github/workflows/ci.yml", run_attempt=1, status="completed", conclusion="success")],
        }
        jobs_by_run = {
            "101": [
                dict(
                    name="Check",
                    run_attempt=1,
                    runner_id=1,
                    status="completed",
                    conclusion="success",
                    created_at="2026-06-28T01:00:00Z",
                    started_at="2026-06-28T01:00:00Z",
                    completed_at="2026-06-28T02:00:00Z",
                    steps=[dict(started_at="2026-06-28T01:00:00Z", completed_at="2026-06-28T02:00:00Z", conclusion="success")],
                )
            ],
            "102": [
                dict(
                    name="Check",
                    run_attempt=1,
                    runner_id=2,
                    status="completed",
                    conclusion="success",
                    created_at="2026-06-29T01:00:00Z",
                    started_at="2026-06-29T01:00:00Z",
                    completed_at="2026-06-29T02:00:00Z",
                    steps=[],
                )
            ],
            "103": [
                dict(
                    name="Change scope",
                    run_attempt=1,
                    runner_id=3,
                    status="completed",
                    conclusion="success",
                    created_at="2026-06-30T01:00:00Z",
                    started_at="2026-06-30T01:00:00Z",
                    completed_at="2026-06-30T01:05:00Z",
                    steps=[dict(started_at="2026-06-30T01:00:00Z", completed_at="2026-06-30T01:05:00Z", conclusion="success")],
                ),
                dict(
                    name="Build (ubuntu-latest)",
                    run_attempt=1,
                    runner_id=4,
                    status="completed",
                    conclusion="success",
                    created_at="2026-06-30T01:05:00Z",
                    started_at="2026-06-30T01:35:00Z",
                    completed_at="2026-06-30T02:35:00Z",
                    steps=[dict(started_at="2026-06-30T01:35:00Z", completed_at="2026-06-30T02:35:00Z", conclusion="success")],
                ),
            ],
        }
        calls = []

        def fetch(url):
            calls.append(url)
            u = urlsplit(url)
            if u.path == "pulls":
                return pr_list
            if u.path == "actions/runs":
                d = parse_qs(u.query)["created"][0]
                return {"workflow_runs": runs_by_day.get(d, [])}
            if u.path.startswith("actions/runs/") and u.path.endswith("/jobs"):
                run_id = u.path.split("/")[2]
                return {"jobs": jobs_by_run[run_id]}
            if u.path == "issues":
                return []
            raise AssertionError(url)

        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            observed_july1 = {
                "date": "2026-07-01",
                "pr": {"definition": 1, "source": "observed", "opened": 99, "merged": 1, "into_main": 1, "closed_unmerged": 0, "open_eod": 5, "open_to_merge_hours": [1.0]},
                "ci_runs": {"definition": 1, "source": "observed", "all_runs": 1, "all_retries": 0, "core_runs": 1, "core_retries": 0, "failed_core_runs": 0, "pending_core_runs": 0},
                "ci_jobs": {"definition": 1, "source": "observed", "cancelled_unallocated_core_jobs": 0, "core_job_hours": 1.0},
                "native_wait": {"definition": 1, "source": "observed", "wait_allocated_hours": 0.1, "wait_cancelled_hours": 0.0, "by_runner": {}},
            }
            save_daily(data_dir, {"2026-07-01": observed_july1})

            # Budget=4: 1 call for pulls + 2 calls for 2026-06-28 + 1 call for 2026-06-29 runs -> budget hit before 2026-06-29 jobs!
            first = backfill(
                data_dir,
                budget=4,
                start_date="2025-12-30",
                ci_start_date="2026-06-28",
                end_date="2026-07-01",
                now=NOW,
                fetch=fetch,
            )
            self.assertEqual(first["stopped_at"], "2026-06-29")
            self.assertEqual(first["ci_filled"], 1)
            mid = load_daily(data_dir)
            self.assertEqual(mid["2025-12-30"]["pr"]["opened"], 2)
            self.assertEqual(mid["2025-12-30"]["pr"]["open_eod"], 2)
            self.assertEqual(mid["2025-12-31"]["pr"]["open_eod"], 1)
            self.assertEqual(mid["2025-12-31"]["pr"]["open_to_merge_hours"], [24.0])
            self.assertIsNotNone(mid["2026-06-28"]["ci_runs"])
            self.assertIsNone(mid["2026-06-29"].get("ci_runs"))

            calls.clear()
            second = backfill(
                data_dir,
                budget=20,
                start_date="2025-12-30",
                ci_start_date="2026-06-28",
                end_date="2026-07-01",
                now=NOW,
                fetch=fetch,
            )
            self.assertIsNone(second["stopped_at"])
            # Must not re-fetch pulls or 2026-06-28 when resuming.
            self.assertFalse(any("pulls" in c or "2026-06-28" in c for c in calls))

            done = load_daily(data_dir)
            self.assertEqual(done["2026-06-28"]["ci_jobs"]["core_job_hours"], 1.0)
            self.assertIsNone(done["2026-06-28"]["native_wait"])
            self.assertIsNone(done["2026-06-29"]["ci_jobs"]["core_job_hours"])
            self.assertIsNone(done["2026-06-29"]["native_wait"])
            self.assertAlmostEqual(done["2026-06-30"]["ci_jobs"]["core_job_hours"], 1.0833, places=3)
            self.assertAlmostEqual(done["2026-06-30"]["native_wait"]["wait_allocated_hours"], 0.5, places=3)
            self.assertEqual(done["2026-06-30"]["native_wait"]["by_runner"]["ubuntu-latest"]["allocated_hours"], [0.5])
            # Observed entry on 2026-07-01 is preserved untouched.
            self.assertEqual(done["2026-07-01"], observed_july1)

    def test_event_date_resolution(self):
        labeled_items = [
            # 1) Labeled PR merged to main
            {"number": 203, "title": "ci: split build owners", "pull_request": {"merged_at": "2026-08-24T21:41:26Z"}, "created_at": "2026-08-24T16:00:00Z"},
            # 2) Labeled PR merged to non-main branch -> ignored
            {"number": 999, "title": "candidate tweak", "pull_request": {"merged_at": "2026-12-01T10:00:00Z"}, "created_at": "2026-12-01T08:00:00Z"},
            # 3) Labeled open issue with linked merged PR #966 + foreign repo cross-ref
            {"number": 965, "state": "open", "title": "Make development own local verification", "created_at": "2026-12-14T05:19:21Z", "closed_at": None, "html_url": "https://github.com/alopex-db/alopex/issues/965"},
            # 4) Labeled closed issue with closing PR #104 and post-close release PR #413
            {"number": 105, "state": "closed", "title": "Separate verification from release", "created_at": "2026-08-15T00:26:33Z", "closed_at": "2026-08-15T00:40:10Z", "html_url": "https://github.com/alopex-db/alopex/issues/105"},
            # 5) Labeled closed issue with no merged PR -> close date
            {"number": 500, "state": "closed", "title": "Process policy adjustment", "created_at": "2026-09-01T01:00:00Z", "closed_at": "2026-09-03T12:00:00Z", "html_url": "https://github.com/alopex-db/alopex/issues/500"},
            # 6) Labeled open issue with no merged PR -> ignored
            {"number": 1014, "state": "open", "title": "Route process-only main pushes", "created_at": "2026-12-16T02:16:45Z", "closed_at": None, "html_url": "https://github.com/alopex-db/alopex/issues/1014"},
        ]
        prs = {
            "203": {"number": 203, "title": "ci: split build owners", "created_at": "2026-08-24T16:00:00Z", "merged_at": "2026-08-24T21:41:26Z", "base": {"ref": "main"}, "body": "", "html_url": "https://github.com/alopex-db/alopex/pull/203"},
            "999": {"number": 999, "title": "candidate tweak", "created_at": "2026-12-01T08:00:00Z", "merged_at": "2026-12-01T10:00:00Z", "base": {"ref": "integration/candidate"}, "body": "", "html_url": "https://github.com/alopex-db/alopex/pull/999"},
            "966": {"number": 966, "title": "Move heavy PR verification", "created_at": "2026-12-14T05:22:51Z", "merged_at": "2026-12-14T15:54:23Z", "base": {"ref": "main"}, "body": "Closes #965", "html_url": "https://github.com/alopex-db/alopex/pull/966"},
            "104": {"number": 104, "title": "fix(release): separate delivery verdict", "created_at": "2026-08-15T00:00:00Z", "merged_at": "2026-08-15T00:40:08Z", "base": {"ref": "main"}, "body": "Closes #105", "html_url": "https://github.com/alopex-db/alopex/pull/104"},
            "413": {"number": 413, "title": "release: prepare v0.8.12", "created_at": "2026-09-12T00:00:00Z", "merged_at": "2026-09-12T02:44:49Z", "base": {"ref": "main"}, "body": "Mentions #105", "html_url": "https://github.com/alopex-db/alopex/pull/413"},
        }
        timelines = {
            "965": [
                {
                    "event": "cross-referenced",
                    "source": {
                        "issue": {
                            "number": 966,
                            "html_url": "https://github.com/alopex-db/alopex/pull/966",
                            "repository": {"full_name": "alopex-db/alopex"},
                            "pull_request": {"merged_at": "2026-12-14T15:54:23Z"},
                        }
                    },
                },
                {
                    "event": "cross-referenced",
                    "source": {
                        "issue": {
                            "number": 12,
                            "html_url": "https://github.com/alopex-db/alopex-db.github.io/pull/12",
                            "repository": {"full_name": "alopex-db/alopex-db.github.io"},
                            "pull_request": {"merged_at": "2026-12-16T00:00:00Z"},
                        }
                    },
                },
            ],
            "105": [
                {"event": "closed", "created_at": "2026-08-15T00:40:10Z"},
                {
                    "event": "cross-referenced",
                    "source": {
                        "issue": {
                            "number": 104,
                            "html_url": "https://github.com/alopex-db/alopex/pull/104",
                            "repository": {"full_name": "alopex-db/alopex"},
                            "pull_request": {"merged_at": "2026-08-15T00:40:08Z"},
                        }
                    },
                },
                {
                    "event": "cross-referenced",
                    "source": {
                        "issue": {
                            "number": 413,
                            "html_url": "https://github.com/alopex-db/alopex/pull/413",
                            "repository": {"full_name": "alopex-db/alopex"},
                            "pull_request": {"merged_at": "2026-09-12T02:44:49Z"},
                        }
                    },
                },
            ],
            "500": [],
            "1014": [],
        }

        def fetch(url):
            path = urlsplit(url).path
            if path == "issues":
                return labeled_items
            if path.startswith("pulls/"):
                return prs[path.split("/")[1]]
            if path.startswith("issues/") and path.endswith("/timeline"):
                return timelines[path.split("/")[1]]
            raise AssertionError(url)

        events = collect_events(fetch)
        by_num = {e["number"]: e for e in events}
        self.assertEqual(set(by_num), {104, 203, 500, 966})
        self.assertEqual(by_num[104]["landing_date"], "2026-08-15")
        self.assertEqual(by_num[203]["landing_date"], "2026-08-24")
        self.assertEqual(by_num[500]["landing_date"], "2026-09-03")
        self.assertEqual(by_num[500]["kind"], "issue")
        self.assertEqual(by_num[966]["landing_date"], "2026-12-14")
        self.assertEqual(by_num[966]["issue_number"], 965)
        self.assertEqual(by_num[966]["issue_created_date"], "2026-12-14")

    def test_weekly_medians_from_samples(self):
        daily = {
            "2026-12-07": {
                "date": "2026-12-07",
                "pr": {"opened": 1, "merged": 5, "open_eod": 2, "open_to_merge_hours": [1.0, 1.0, 1.0, 1.0, 1.0]},
                "native_wait": {"by_runner": {"macos-latest": {"allocated_hours": [2.0, 2.0, 2.0, 2.0, 2.0]}}},
            },
            "2026-12-08": {
                "date": "2026-12-08",
                "pr": {"opened": 1, "merged": 1, "open_eod": 3, "open_to_merge_hours": [100.0]},
                "native_wait": {"by_runner": {"macos-latest": {"allocated_hours": [50.0]}}},
            },
            "2026-12-09": {
                "date": "2026-12-09",
                "pr": {"opened": 0, "merged": 1, "open_eod": 4, "open_to_merge_hours": [100.0]},
                "native_wait": {"by_runner": {"macos-latest": {"allocated_hours": [50.0]}}},
            },
        }
        weeks = _aggregate_weeks(daily)
        self.assertEqual(len(weeks), 1)
        w = weeks[0]
        # Pooled median must be 1.0 (not median-of-medians 100.0); P90 of 7 values = 100.0.
        self.assertEqual(w["otm_median"], 1.0)
        self.assertEqual(w["otm_p90"], 100.0)
        self.assertEqual(w["runners"]["macos-latest"]["median"], 2.0)
        self.assertEqual(w["runners"]["macos-latest"]["p90"], 50.0)
        self.assertEqual(w["wait_median"], 2.0)
        self.assertEqual(w["wait_n"], 7)
        self.assertEqual(w["open_eod"], 4)

    def test_core_hours_per_run_uses_paired_counts(self):
        daily = {
            "2026-12-07": {"ci_jobs": {"core_job_hours": 10}, "ci_runs": {"core_runs": 2}},
            "2026-12-08": {"ci_jobs": {"core_job_hours": 9}, "ci_runs": {"core_runs": 9}},
            "2026-12-09": {"ci_jobs": {"core_job_hours": None}, "ci_runs": {"core_runs": 100}},
            "2026-12-10": {"ci_jobs": {"core_job_hours": 7}, "ci_runs": {"core_runs": 0}},
        }
        self.assertEqual(_core_hours_per_run(daily["2026-12-07"]), 5)
        self.assertIsNone(_core_hours_per_run(daily["2026-12-10"]))
        week = _aggregate_weeks(daily)[0]
        self.assertAlmostEqual(week["core_hours_per_run"], 19 / 11)
        self.assertEqual(week["core_hours_per_run_meta"], (19, 11, 2))

    def test_svg_empty_and_gapped_series(self):
        buckets = [{"start": f"2026-12-0{i}", "end": f"2026-12-0{i}"} for i in range(1, 8)]
        events = [
            {
                "number": 966,
                "kind": "pr",
                "title": "Fix <CI> & queue",
                "url": "https://github.com/alopex-db/alopex/pull/966",
                "landing_date": "2026-12-05",
                "created_date": "2026-12-05",
                "issue_number": 965,
                "issue_created_date": "2026-12-02",
            }
        ]
        empty_svg, _ = render_svg(
            "Empty Chart",
            "Count",
            buckets,
            [{"name": "Series A", "points": [None] * 7}],
            events=events,
        )
        self.assertIn("<svg ", empty_svg)
        self.assertIn("No data available", empty_svg)
        self.assertIn("#966", empty_svg)
        self.assertIn("Fix &lt;CI&gt; &amp; queue", empty_svg)

        pts = [
            None,
            {"value": 2.0, "title": "d2"},
            {"value": 4.0, "title": "d3"},
            None,
            {"value": 9.0, "title": "isolated"},
            None,
            {"value": 3.0, "title": "d7"},
        ]
        gapped_svg, in_range = render_svg(
            "Gapped Chart",
            "Hours",
            buckets,
            [
                {"name": "A", "points": pts},
                {"name": "B", "points": [None, {"value": 1.0, "title": "b2"}, {"value": 2.0, "title": "b3"}, None, None, None, None]},
                {"name": "C", "points": [None, {"value": 0.5, "title": "c2"}, None, None, None, None, None]},
            ],
            events=events,
            gap_note="Gaps mark missing days.",
            band_pair=(1, 0),
        )
        # Series A has 1 contiguous run ([2,4]); Series B has 1 contiguous run ([1,2]) -> 2 polylines.
        # Band between B and A covers only indices 1..2 where both are non-null -> 1 flow-band polygon.
        # Distinct marker shapes: A=circle (4), B=rect (2 data rects), C=polygon (1 data diamond + 1 band polygon).
        self.assertEqual(gapped_svg.count("<polyline "), 2)
        self.assertEqual(gapped_svg.count("<circle "), 4)
        self.assertEqual(gapped_svg.count('class="flow-band"'), 1)
        self.assertIn('role="graphics-document"', gapped_svg)
        self.assertIn('aria-roledescription="line chart"', gapped_svg)
        self.assertIn('role="graphics-object"', gapped_svg)
        self.assertIn("<desc id=", gapped_svg)
        self.assertIn("b2</title></rect>", gapped_svg)
        self.assertIn("c2</title></polygon>", gapped_svg)
        self.assertIn("var(--flow-series-1)", gapped_svg)
        self.assertIn("var(--flow-series-2)", gapped_svg)
        self.assertIn("var(--flow-series-3)", gapped_svg)
        self.assertIn("var(--flow-event-tick)", gapped_svg)
        self.assertEqual(len(in_range), 1)

    def test_flow_improvements_before_after_and_collecting(self):
        daily = {}
        start = datetime(2026, 11, 1, tzinfo=timezone.utc).date()
        for offset in range(45):
            d = (start + __import__("datetime").timedelta(days=offset)).isoformat()
            after_20 = d > "2026-11-20"
            daily[d] = {
                "date": d,
                "pr": {"opened": 2, "merged": 2, "into_main": 2, "closed_unmerged": 0, "open_eod": 5, "open_to_merge_hours": [4.0 if not after_20 else 2.0]},
                "ci_runs": {"all_runs": 20, "all_retries": 0, "core_runs": 20 if not after_20 else 10, "core_retries": 1, "failed_core_runs": 0, "pending_core_runs": 0},
                "ci_jobs": {"cancelled_unallocated_core_jobs": 0, "core_job_hours": 30.0 if not after_20 else 15.0},
                "native_wait": {
                    "wait_allocated_hours": 5.0,
                    "wait_cancelled_hours": 0.0,
                    "by_runner": {"macos-latest": {"allocated_hours": [3.0 if not after_20 else 1.0], "cancelled_hours": [], "unknown_count": 0}},
                },
            }
        events = [
            {"number": 200, "kind": "pr", "title": "First improvement", "url": "https://github.com/alopex-db/alopex/pull/200", "landing_date": "2026-11-20", "created_date": "2026-11-19", "issue_number": None, "issue_url": None, "issue_created_date": None},
            {"number": 201, "kind": "pr", "title": "Overlapping improvement", "url": "https://github.com/alopex-db/alopex/pull/201", "landing_date": "2026-11-25", "created_date": "2026-11-24", "issue_number": None, "issue_url": None, "issue_created_date": None},
            {"number": 966, "kind": "pr", "title": "Recent improvement", "url": "https://github.com/alopex-db/alopex/pull/966", "landing_date": "2026-12-14", "created_date": "2026-12-14", "issue_number": 965, "issue_url": "https://github.com/alopex-db/alopex/issues/965", "issue_created_date": "2026-12-14"},
        ]
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            save_daily(data_dir, daily)
            save_observations(data_dir, [{"observed_at": "2026-12-16T02:00:00Z", "definition": 1, "open_prs": 5, "open_age_hours": [3.0], "open_age_median_hours": 3.0, "open_age_p90_hours": 3.0, "open_at_least_7d": 0, "waiting_now_by_runner": {}}])
            save_events(data_dir, events)
            md = render(data_dir=data_dir)
            self.assertTrue(md.startswith("---\ntemplate: flow-dashboard.html\n---\n"))
            self.assertIn('<div class="flow-status-grid" markdown="1">', md)
            self.assertIn('<div class="flow-chart-grid" markdown="1">', md)
            outcomes = md.index('id="process-outcomes"')
            impact = md.index("Improvement impact")
            overview = md.index('id="changes-by-intervention"')
            self.assertLess(outcomes, md.index('<div class="flow-status-grid" markdown="1">'))
            self.assertLess(impact, md.index('id="open-to-merge-latency"'))
            self.assertLess(md.index('id="open-to-merge-latency"'), overview)
            self.assertLess(overview, md.index('id="flow-event-pr-201"'))
            self.assertIn('id="flow-event-pr-201" data-flow-event-date="2026-11-25" open', md)
            self.assertIn("Observed change -10.0 · -50.0%", md)
            queue = md.index('<div class="flow-status-grid" markdown="1">')
            for heading in ("Pull requests opened and merged per day", "Core CI job-hours per run",
                            "Open-to-merge latency", "Allocated build wait median"):
                chart = md.index(heading)
                self.assertLess(chart, overview)
            self.assertLess(queue, impact)
            self.assertIn('<details class="flow-history" markdown="1">', md)
            self.assertIn("cannot establish causality", md)
            self.assertNotIn("Track changes in merge time", md)
            self.assertNotIn("Point to the chart or use the arrow keys", md)
            self.assertIn("20.0 (14d) → 10.0 (14d)", md)
            self.assertIn("collecting (1/14 days)", md)
            self.assertIn("[#201](https://github.com/alopex-db/alopex/pull/201) (2026-11-25)", md)

    def test_series_colors_pass_colorblind_safety_both_schemes(self):
        css = (ROOT / "docs" / "assets" / "stylesheets" / "extra.css").read_text(encoding="utf-8")
        section = css.split("/* ===== Development Flow Charts ===== */", 1)[1]
        light_block = re.search(r'\[data-md-color-scheme="default"\]\s*\{([^}]+)\}', section).group(1)
        dark_block = re.search(r'\[data-md-color-scheme="slate"\]\s*\{([^}]+)\}', section).group(1)
        for scheme_name, block in (("light", light_block), ("dark", dark_block)):
            vars_map = dict(re.findall(r"(--flow-[\w-]+):\s*(#[0-9A-Fa-f]{6})", block))
            bg = vars_map["--flow-bg"]
            colors = [vars_map[f"--flow-series-{i}"] for i in (1, 2, 3)]
            for c in colors:
                self.assertGreaterEqual(_contrast_ratio(c, bg), 4.5, f"{scheme_name} {c} vs {bg}")
            for kind in _CVD_MATRICES:
                for i in range(len(colors)):
                    for j in range(i + 1, len(colors)):
                        de = _delta_e_cvd(colors[i], colors[j], kind)
                        self.assertGreaterEqual(de, 20.0, f"{scheme_name} {kind} {colors[i]} vs {colors[j]} dE={de:.1f}")

    def test_render_from_store_uses_no_network_and_emits_tabs_and_collapsed_tables(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            save_daily(
                data_dir,
                {
                    "2026-12-14": {
                        "date": "2026-12-14",
                        "pr": {"definition": 1, "source": "observed", "opened": 3, "merged": 2, "into_main": 1, "closed_unmerged": 0, "open_eod": 5, "open_to_merge_hours": [4.0, 8.0]},
                        "ci_runs": {"definition": 1, "source": "observed", "all_runs": 10, "all_retries": 1, "core_runs": 4, "core_retries": 1, "failed_core_runs": 1, "pending_core_runs": 0},
                        "ci_jobs": {"definition": 1, "source": "observed", "cancelled_unallocated_core_jobs": 2, "core_job_hours": 12.5},
                        "native_wait": {"definition": 1, "source": "observed", "wait_allocated_hours": 1.5, "wait_cancelled_hours": 0.5, "by_runner": {"macos-latest": {"allocated_hours": [0.75], "cancelled_hours": [0.5], "unknown_count": 0}}},
                    }
                },
            )
            save_observations(
                data_dir,
                [{"observed_at": "2026-12-16T02:23:00Z", "definition": 1, "open_prs": 5, "open_age_hours": [10.0], "open_age_median_hours": 10.0, "open_age_p90_hours": 10.0, "open_at_least_7d": 0, "waiting_now_by_runner": {"macos-latest": {"count": 1, "oldest_hours": 0.4}}}],
            )
            save_events(data_dir, [])
            md = render(data_dir=data_dir)
            self.assertEqual(md.count('id="flow-range-daily"'), 1)
            self.assertEqual(md.count('id="flow-range-history"'), 1)
            self.assertEqual(md.count('class="flow-range-daily"'), 10)
            self.assertEqual(md.count('class="flow-range-history"'), 10)
            self.assertEqual(md.count('??? "Last 7 days table"'), 4)
            self.assertEqual(md.count('<div class="flow-legend">'), 8)
            self.assertEqual(md.count('<figcaption class="flow-caption">'), 22)
            self.assertEqual(md.count('role="graphics-document"'), 22)
            payloads_removed = re.sub(r'<script type="application/json" class="flow-slice-data">.*?</script>',
                                      "", md, flags=re.DOTALL | re.IGNORECASE)
            self.assertNotIn("<script", payloads_removed.lower())
            self.assertEqual(md.count('data-flow-chart='), 22)
            self.assertEqual(md.count('class="flow-crosshair"'), 22)
            self.assertIn('aria-roledescription="grouped bar chart"', md)
            for fig in re.findall(r'<figure class="flow-chart".*?</figure>', md, re.DOTALL):
                self.assertNotIn("\n\n", fig)

    def test_daily_improvement_uses_paired_days_and_pooled_denominators(self):
        a = {"pr": {"open_to_merge_hours": [2, 4, 8]},
             "ci_runs": {"core_runs": 2, "pending_core_runs": 0},
             "ci_jobs": {"core_job_hours": 8, "failed_by_group": {"Build": 1},
                         "completed_by_group": {"Build": 4}}}
        b = {"pr": {"open_to_merge_hours": [1]},
             "ci_runs": {"core_runs": 8, "pending_core_runs": 0},
             "ci_jobs": {"core_job_hours": 8, "failed_by_group": {"Build": 0},
                         "completed_by_group": {"Build": 6}}}
        self.assertEqual(_quality_value([a, b], "ci"), (1.6, 10, 2))
        self.assertEqual(_quality_value([a, b], "failure"), (10.0, 10, 2))
        self.assertEqual(_quality_value([a, b], "merge"), (3.0, 4, 2))
        self.assertIsNone(_quality_value([{}], "merge"))
        b["ci_runs"]["pending_core_runs"] = 1
        self.assertEqual(_quality_value([a, b], "ci"), (4.0, 2, 1))
        md = "\n".join(_daily_improvement({"2026-12-14": a, "2026-12-15": b},
                                        ["2026-12-14", "2026-12-15", "2026-12-16"], []))
        payloads = re.findall(r'data-flow-points="([^"]+)"', md)
        points = json.loads(html.unescape(payloads[0]))
        self.assertIsNone(points[0][2][0]["value"])
        self.assertEqual(points[1][2][0]["value"], "+3 h")
        self.assertEqual(points[1][2][0]["comparison"],
                         {"before": "4 h", "after": "1 h", "beforeN": 3, "afterN": 1})
        self.assertIsNone(points[2][2][0]["value"])

    def test_runner_wait_pools_build_samples_across_labels(self):
        a = {"native_wait": {"by_runner": {
            "macos-latest": {"allocated_hours": [1, 1, 1]},
            "ubuntu-latest": {"allocated_hours": [100]},
            "windows-latest": {"allocated_hours": [10]},
        }}}
        b = {"native_wait": {"by_runner": {"ubuntu-latest": {"allocated_hours": [20]}}}}
        self.assertEqual(_daily_metric_for_event(a, "wait"), 1)
        self.assertEqual(_quality_value([a, b, {}], "wait"), (5.5, 6, 2))
        self.assertIsNone(_daily_metric_for_event({}, "wait"))
        self.assertIsNone(_quality_value([{}], "wait"))

    def test_acceleration_is_change_in_improvement_and_never_bridges_gaps(self):
        dates = [f"2026-12-{day:02}" for day in range(10, 18)]
        daily = {day: {"pr": {"open_to_merge_hours": [value]}}
                 for day, value in zip(dates, [10, 7, 2, None, 1, 0, 0, 2]) if value is not None}
        md = "\n".join(_daily_improvement(daily, dates, []))
        payloads = re.findall(r'data-flow-points="([^"]+)"', md)
        delta = json.loads(html.unescape(payloads[0]))
        self.assertEqual(delta[2][2][0]["value"], "+5 h")
        self.assertEqual(delta[2][2][0]["accelerationComparison"]["counts"], [1, 1, 1])
        self.assertNotIn("accelerationComparison", delta[4][2][0] or {})
        self.assertNotIn("accelerationComparison", delta[5][2][0])
        self.assertEqual(delta[6][2][0]["accelerationComparison"]["previous"], "+1 h/day")
        self.assertEqual(delta[7][2][0]["accelerationComparison"]["current"], "-2 h/day")
        self.assertNotIn("flow-acceleration-", md)

    def test_delta_chart_has_zero_baseline_and_signed_bars(self):
        buckets = [{"start": d, "end": d} for d in ("2026-12-14", "2026-12-15")]
        svg, _ = render_svg("Delta", "h", buckets, [{"name": "Δ", "points": [
            {"value": -2}, {"value": 3}]}], interactive=True, chart_kind="delta")
        self.assertIn('aria-roledescription="bar chart"', svg)
        self.assertIn("<title>-2</title>", svg)
        self.assertIn("<title>+3</title>", svg)
        self.assertNotIn("<polyline", svg)
        self.assertIn('fill="var(--flow-series-2)"', svg)

    def test_interactive_chart_uses_compact_structured_values(self):
        buckets = [{"start": "2026-12-01", "end": "2026-12-01"}]
        series = [
            {"name": "Median", "points": [{"value": 13.1, "sample_n": 3,
             "title": "Open to merge Median on 2026-12-01: 13.1 h (n=3)"}]},
            {"name": "P90", "points": [{"value": 21.5, "sample_n": 3,
             "title": "Open to merge P90 on 2026-12-01: 21.5 h (n=3)"}]},
        ]
        figure = _render_chart_figure("Open to merge", "Hours", buckets, series, [],
                                      unit_suffix="h", interactive=True)
        payload = re.search(r'data-flow-points="([^"]+)"', figure).group(1)
        self.assertEqual(json.loads(html.unescape(payload)), [
            ["2026-12-01", "2026-12-01", [
                {"name": "Median", "value": "13.1 h", "n": 3, "days": None},
                {"name": "P90", "value": "21.5 h", "n": 3, "days": None},
            ]]
        ])
        self.assertNotIn("Open to merge Median on", figure)
        self.assertIn("<title>13.1h</title>", figure)
        self.assertIn('data-plot-width="588"', figure)
        self.assertNotIn(">Median ·", figure)

    def test_ci_hours_are_unknown_when_job_steps_are_missing_or_run_is_pending(self):
        run = {"id": 1, "path": ".github/workflows/ci.yml", "status": "completed"}
        job = {"name": "Check", "runner_id": 1, "status": "completed",
               "conclusion": "success", "steps": []}

        def fetch(url):
            path = urlsplit(url).path
            if path == "actions/runs":
                return {"workflow_runs": [run]}
            return {"jobs": [job]}

        def collect():
            return _collect_day_ci(fetch, "2026-12-01", NOW, require_computability=True)

        self.assertFalse(collect()["steps_computable"])
        job["steps"] = [{"started_at": "2026-12-01T01:00:00Z",
                         "completed_at": "2026-12-01T02:00:00Z", "conclusion": "success"}]
        self.assertTrue(collect()["steps_computable"])
        run["status"] = "in_progress"
        self.assertFalse(collect()["steps_computable"])

    def test_event_comparisons_preserve_missing_days_and_link_targets(self):
        daily = {
            "2026-12-13": {"ci_runs": {"core_runs": 8}},
            "2026-12-15": {"ci_runs": {"core_runs": 4}},
        }
        events = [
            {"kind": "pr", "number": 42, "title": "Change <scope>",
             "url": "https://github.com/alopex-db/alopex/pull/42", "landing_date": "2026-12-14"},
            {"kind": "issue", "number": 43, "title": "Other change",
             "url": "https://github.com/alopex-db/alopex/issues/43", "landing_date": "2026-12-12"},
        ]
        md = __import__("scripts.development_flow", fromlist=["_event_comparisons"])._event_comparisons(daily, events)
        markup = "\n".join(md)
        self.assertIn('id="flow-event-pr-42"', markup)
        self.assertIn('href="#flow-event-issue-43"', markup)
        self.assertIn("Change &lt;scope&gt;", markup)
        self.assertIn("collecting (1/14 days)", markup)
        self.assertIn("8.0 (1d)", markup)
        self.assertIn("4.0 (1d)", markup)
        self.assertIn("No data (0d)", markup)

    def test_bar_chart_gaps_and_event_links(self):
        buckets = [{"start": d, "end": d} for d in ("2026-12-13", "2026-12-14")]
        series = [{"name": "Opened", "points": [{"value": 3, "title": "Opened: 3"}, None]}]
        event = {"kind": "pr", "number": 42, "title": "Change",
                 "url": "https://github.com/alopex-db/alopex/pull/42", "landing_date": "2026-12-14"}
        svg, _ = render_svg("PRs", "PRs/day", buckets, series, [event],
                            interactive=True, chart_kind="bars")
        self.assertIn('href="#flow-event-pr-42"', svg)
        self.assertIn('aria-roledescription="grouped bar chart"', svg)
        self.assertIn("<title>3</title></rect>", svg)
        static_svg, _ = render_svg("PRs", "PRs/day", buckets, series, [], chart_kind="bars")
        self.assertIn("<title>Opened: 3</title></rect>", static_svg)
        self.assertNotIn("<polyline", svg)

    def test_workflow_splits_collect_and_drops_report_cache(self):
        wf = (ROOT / ".github" / "workflows" / "deploy.yml").read_text(encoding="utf-8")
        self.assertNotIn("development-flow-v1", wf)
        self.assertIn("development-flow-data", wf)
        collector = (ROOT / ".github" / "workflows" / "flow-live-data.yml").read_text(encoding="utf-8")
        self.assertNotIn("schedule:", wf)
        self.assertNotIn("scripts/flow_live_collect.py", wf)
        self.assertIn("contents: write", collector)
        self.assertIn("development-flow-data", collector)
        self.assertIn("contents: read", wf)
        self.assertIn("render --data-dir .flow-data", wf)
        self.assertIn("if: always() && !cancelled() && needs.build.result == 'success'", wf)
