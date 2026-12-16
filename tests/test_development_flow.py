import unittest
from urllib.parse import parse_qs, urlsplit
from datetime import datetime, timezone
from scripts.development_flow import build_wait, collect, latency, render

NOW = datetime(2026, 12, 16, 1, tzinfo=timezone.utc)
READY = NOW.replace(hour=0)


class FlowTests(unittest.TestCase):
    def setUp(self):
        self.job = dict(name="Build (macos-latest)", status="queued", conclusion=None,
                        runner_id=0, created_at="2026-12-15T23:00:00Z",
                        completed_at=None, steps=[])

    def test_dependency_wait_excluded_and_pending_is_censored(self):
        self.assertEqual(build_wait(self.job, READY, NOW), ("waiting", 1))
        self.assertIsNone(build_wait(self.job, None, NOW))

    def test_cancelled_without_allocation(self):
        self.job.update(status="completed", conclusion="cancelled",
                        completed_at="2026-12-16T00:30:00Z")
        self.assertEqual(build_wait(self.job, READY, NOW), ("cancelled", .5))

    def test_assigned_wait_uses_first_real_step(self):
        self.job.update(runner_id=1, steps=[dict(started_at="2026-12-16T00:15:00Z",
                                                 conclusion="success")])
        self.assertEqual(build_wait(self.job, READY, NOW), ("allocated", .25))

    def test_empty_window(self):
        def fetch(path):
            return {"workflow_runs": []} if path.startswith("actions/") else []
        self.assertIn("Open pull requests at observation: 0", render(NOW, fetch))
        self.assertEqual(latency([]), "—")
        self.assertEqual(latency([0, 1, 5, 10]), "3.0 / 10.0")

    def test_retried_run_counts_actual_work_once(self):
        run = dict(id=1, path=".github/workflows/ci.yml", run_attempt=2,
                   status="completed", conclusion="success")
        scope = dict(name="Change scope", steps=[], run_attempt=1, runner_id=1, status="completed",
                     conclusion="success", created_at="2026-12-15T14:00:00Z",
                     started_at="2026-12-15T14:10:00Z", completed_at="2026-12-15T14:12:00Z")
        cancelled = dict(self.job, run_attempt=1, status="completed", conclusion="cancelled",
                         created_at="2026-12-15T14:00:00Z", started_at="2026-12-15T14:00:00Z",
                         completed_at="2026-12-15T15:12:00Z")
        allocated = dict(cancelled, run_attempt=2, runner_id=10, conclusion="success",
                         created_at="2026-12-15T16:00:00Z", started_at="2026-12-15T16:30:00Z",
                         completed_at="2026-12-15T17:00:00Z",
                         steps=[dict(started_at="2026-12-15T16:30:00Z",
                                     completed_at="2026-12-15T17:00:00Z", conclusion="success")])
        def fetch(url):
            path = urlsplit(url)
            if path.path == "pulls":
                return []
            if path.path == "actions/runs":
                date = parse_qs(path.query)["created"][0]
                return {"workflow_runs": [run] if date == "2026-12-15" else []}
            return {"jobs": [scope, cancelled, dict(scope, run_attempt=2), allocated]}
        counts, _, _, waits = collect(NOW, fetch)
        c = counts["2026-12-15"]
        self.assertEqual((c["runs"], c["retries"], c["unassigned"], c["hours"]), (1, 1, 1, .5))
        self.assertEqual(waits["macos-latest", "allocated"], [.5])
        self.assertEqual(waits["macos-latest", "cancelled"], [1.0])

    def test_incomplete_fetch_does_not_generate_zero_activity(self):
        def fail(_):
            raise OSError("unavailable")
        with self.assertRaises(OSError):
            render(NOW, fail)
