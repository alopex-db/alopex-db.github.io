import unittest
from datetime import datetime, timezone
from urllib.parse import urlsplit

from scripts.development_flow import (
    _collect_day_ci,
    _review_and_failure_summary,
    collect_review_metrics,
    collect_snapshot,
    failed_job_group,
    first_external_review,
)


NOW = datetime(2026, 12, 16, 12, tzinfo=timezone.utc)
DAY = "2026-12-15"


def pr(number, **extra):
    return {
        "number": number, "created_at": "2026-12-15T00:00:00Z",
        "user": {"login": "author", "type": "User"}, **extra,
    }


def review(login, kind="User", time="2026-12-15T06:00:00Z", state="COMMENTED"):
    return {"user": {"login": login, "type": kind}, "submitted_at": time, "state": state}


class ReviewMetricsTests(unittest.TestCase):
    def test_first_review_excludes_bots_author_and_pending(self):
        reviews = [
            review("author"), review("bot", "Bot"),
            review("reviewer", state="PENDING"), review("reviewer", time=None),
            review("second", time="2026-12-15T09:00:00Z"),
            review("first", time="2026-12-15T04:00:00Z"),
        ]
        self.assertEqual(first_external_review(reviews, pr(1)).hour, 4)
        self.assertIsNone(first_external_review(reviews, pr(1, merged_at="2026-12-15T03:00:00Z")))
        with self.assertRaises(ValueError):
            first_external_review([{"submitted_at": "2026-12-15T04:00:00Z"}], pr(1))

    def test_queue_and_merged_samples_are_separate(self):
        def fetch(path):
            number = int(urlsplit(path).path.split("/")[1])
            return {1: [], 2: [review("other")], 4: [review("other")], 5: []}[number]

        result = collect_review_metrics(
            fetch, {1: pr(1), 2: pr(2), 3: pr(3, draft=True)},
            [pr(4, merged_at="2026-12-15T08:00:00Z"), pr(5, merged_at="2026-12-15T10:00:00Z")],
            NOW, [DAY],
        )
        self.assertEqual(result["queue"]["awaiting_first_review"], 1)
        self.assertEqual(result["queue"]["reviewed"], 1)
        self.assertEqual(result["queue"]["draft"], 1)
        self.assertEqual(result["queue"]["waiting"], [{"number": 1, "age_hours": 36.0}])
        self.assertEqual(result["daily"][DAY], {"hours": [6.0], "without_review": 1, "unknown": 0})

    def test_budget_and_api_failure_are_unknown(self):
        def fetch(_):
            return []

        result = collect_review_metrics(fetch, {1: pr(1), 2: pr(2)}, [], NOW, [DAY], request_limit=1)
        self.assertEqual(result["queue"]["awaiting_first_review"], 1)
        self.assertEqual(result["queue"]["unknown"], 1)
        self.assertEqual(result["requests_used"], 1)

        def fail(_):
            raise RuntimeError("unavailable")

        result = collect_review_metrics(fail, {1: pr(1)}, [pr(2, merged_at="2026-12-15T08:00:00Z")], NOW, [DAY])
        self.assertEqual(result["queue"]["unknown"], 1)
        self.assertEqual(result["daily"][DAY]["unknown"], 1)
        self.assertEqual(result["daily"][DAY]["without_review"], 0)

    def test_incomplete_pagination_does_not_become_no_review(self):
        def fetch(_):
            return [review("author")] * 100

        result = collect_review_metrics(fetch, {1: pr(1)}, [], NOW, [DAY], request_limit=1)
        self.assertEqual(result["queue"]["unknown"], 1)
        self.assertEqual(result["queue"]["awaiting_first_review"], 0)

    def test_ci_failure_groups_are_allowlisted(self):
        self.assertEqual(failed_job_group("Build (ubuntu-latest)"), "Build")
        self.assertEqual(failed_job_group("unrecognized private name"), "Other")

        def fetch(path):
            if path.startswith("actions/runs?"):
                return {"workflow_runs": [{"id": 1, "path": ".github/workflows/ci.yml"}]}
            return {"jobs": [
                {"name": "Build (ubuntu-latest)", "conclusion": "failure"},
                {"name": "Clippy", "conclusion": "timed_out"},
                {"name": "Rustfmt", "conclusion": "cancelled"},
                {"name": "unrecognized private name", "conclusion": "failure"},
            ]}

        result = _collect_day_ci(fetch, DAY, NOW)
        self.assertEqual(result["failed_jobs_by_group"], {"Build": 1, "Clippy": 1, "Other": 1})
        self.assertEqual(result["completed_jobs_by_group"], {"Build": 1, "Clippy": 1, "Other": 1})
        self.assertEqual(result["failed_runs_by_group"], {"Build": [1], "Clippy": [1], "Other": [1]})

    def test_ci_denominator_excludes_skipped_and_cancelled_jobs(self):
        def fetch(path):
            if path.startswith("actions/runs?"):
                return {"workflow_runs": [{"id": 7, "path": ".github/workflows/ci.yml"}]}
            return {"jobs": [
                {"name": "Build (ubuntu-latest)", "conclusion": "success"},
                {"name": "Build (macos-latest)", "conclusion": "failure"},
                {"name": "Build (windows-latest)", "conclusion": "cancelled"},
                {"name": "Clippy", "conclusion": "skipped"},
            ]}

        result = _collect_day_ci(fetch, DAY, NOW)
        self.assertEqual(result["completed_jobs_by_group"], {"Build": 2})
        self.assertEqual(result["failed_jobs_by_group"], {"Build": 1})
        self.assertEqual(result["failed_runs_by_group"], {"Build": [7]})

    def test_missing_job_response_does_not_become_zero_failures(self):
        def fetch(path):
            if path.startswith("actions/runs?"):
                return {"workflow_runs": [{"id": 7, "path": ".github/workflows/ci.yml"}]}
            return {"jobs": []}

        result = _collect_day_ci(fetch, DAY, NOW)
        self.assertIsNone(result["failed_jobs_by_group"])
        self.assertIsNone(result["completed_jobs_by_group"])
        self.assertIsNone(result["failed_runs_by_group"])

    def test_snapshot_persists_new_metrics_without_reviewer_identity(self):
        opened = pr(1, updated_at="2026-12-15T08:00:00Z", base={"ref": "main"})
        merged = pr(2, updated_at="2026-12-15T10:00:00Z",
                    merged_at="2026-12-15T10:00:00Z", base={"ref": "main"})

        def fetch(path):
            url = urlsplit(path)
            if url.path == "pulls":
                return [opened] if "state=open" in url.query else [merged, opened]
            if url.path == "pulls/1/reviews":
                return []
            if url.path == "pulls/2/reviews":
                return [review("reviewer")]
            if url.path == "actions/runs":
                return {"workflow_runs": []}
            raise AssertionError(path)

        snapshot = collect_snapshot(NOW, fetch, include_review_metrics=True)
        self.assertEqual(snapshot["observation"]["pr_review"]["awaiting_first_review"], 1)
        self.assertEqual(snapshot["daily_records"][DAY]["pr_review"]["first_review_hours"], [6.0])
        self.assertEqual(snapshot["daily_records"][DAY]["ci_jobs"]["failed_by_group"], {})
        self.assertNotIn("reviewer", str(snapshot["observation"]))

    def test_render_distinguishes_missing_and_measured_zero(self):
        missing = "\n".join(_review_and_failure_summary({}, []))
        self.assertIn("has not been collected", missing)
        self.assertIn("Failure rates have not been collected", missing)
        daily = {DAY: {
            "pr_review": {"first_review_hours": [6], "without_review": 1, "unknown": 2},
            "ci_jobs": {"failed_by_group": {"Build": 3}, "completed_by_group": {"Build": 12},
                        "failed_runs_by_group": {"Build": [7, 7, -2]}},
        }}
        observations = [{"observed_at": "2026-12-16T12:00:00Z", "open_prs": 4, "pr_review": {
            "draft": 0, "awaiting_first_review": 1, "reviewed": 2, "unknown": 1,
            "oldest": [{"number": 42, "age_hours": 36}],
        }}]
        rendered = "\n".join(_review_and_failure_summary(daily, observations))
        self.assertIn("pull/42", rendered)
        self.assertIn("6.0 / 6.0 h", rendered)
        self.assertIn("2 unknown", rendered)
        self.assertIn("Build", rendered)
        self.assertIn("3 / 12", rendered)
        self.assertIn("25.0%", rendered)
        self.assertIn("Target version unknown", rendered)
        self.assertIn("Since creation", rendered)
        self.assertNotIn("flow-age-bar", rendered)
        self.assertIn('class="flow-rate-bar" style="width:25.00%"', rendered)
        self.assertIn("actions/runs/7", rendered)
        self.assertNotIn("actions/runs/-2", rendered)
        self.assertIn("1/7 days with job counts", rendered)

    def test_legacy_failure_counts_are_not_used_as_a_rate(self):
        daily = {DAY: {"ci_jobs": {"failed_by_group": {"Build": 3}}}}
        rendered = "\n".join(_review_and_failure_summary(daily, []))
        self.assertIn("Failure rates have not been collected", rendered)
        self.assertNotIn("3 /", rendered)


if __name__ == "__main__":
    unittest.main()
