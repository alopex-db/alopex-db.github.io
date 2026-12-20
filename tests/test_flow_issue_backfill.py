import unittest
import json
import math
from pathlib import Path
from datetime import date
from unittest.mock import patch

from scripts import flow_issue_backfill as backfill


class BackfillTests(unittest.TestCase):
    def test_windows_cover_inclusive_dates(self):
        tasks = backfill.windows(date(2026, 1, 1), date(2026, 1, 9))
        self.assertEqual(len(tasks), 8)
        self.assertEqual((tasks[0]["start"], tasks[0]["end"]), ("2026-01-03", "2026-01-09"))
        self.assertEqual((tasks[4]["start"], tasks[4]["end"]), ("2026-01-01", "2026-01-02"))

    def test_inventory_splits_at_github_limit(self):
        task = {"kind": "pr", "start": "2026-01-01", "end": "2026-01-07", "page": 1}
        state = {"tasks": [task], "queue": [], "inventory_limited": 0}
        backfill.discover(lambda _: {"total_count": 1000, "workflow_runs": []}, task, state)
        self.assertEqual([(t["start"], t["end"]) for t in state["tasks"]],
                         [("2026-01-05", "2026-01-07"), ("2026-01-01", "2026-01-04")])

    def test_inventory_projection_drops_private_fields(self):
        run = {"id": 42, "run_attempt": 1, "head_sha": "a" * 40, "status": "completed",
               "head_branch": "main", "created_at": "2026-01-01T00:00:00Z",
               "actor": {"login": "private"}, "html_url": "private"}
        projected = backfill.compact_run(run, "push")
        self.assertNotIn("actor", projected)
        self.assertNotIn("html_url", projected)
        self.assertIsNone(backfill.compact_run(dict(run, head_branch="private"), "push"))
        self.assertEqual(backfill.compact_run(run, "release-dispatch")["kind"], "release")

    def test_product_duration_and_missing_evidence(self):
        run = {"kind": "pr", "id": 42, "head_sha": "a" * 40, "run_attempt": 1,
               "head_branch": "feature", "created_at": "2026-01-01T00:00:00Z"}
        job = {"run_id": 42, "head_sha": "a" * 40, "name": "build",
               "started_at": "2026-01-01T00:00:00Z", "completed_at": "2026-01-01T00:02:00Z"}
        with patch.object(backfill.slices, "run_scope_evidence", return_value=("product", None)), \
             patch.object(backfill.live, "inventory", return_value=([job], True)):
            rows, outcome = backfill.project(None, run, {})
        self.assertEqual(outcome, "recorded")
        self.assertEqual(rows[0]["value"], 2)
        with patch.object(backfill.slices, "run_scope_evidence", return_value=("unknown", None)):
            self.assertEqual(backfill.project(None, run, {}), ([], "unverified"))

    def test_published_archive_contains_only_public_fields(self):
        path = Path(__file__).resolve().parents[1] / "docs/assets/data/flow-issue-history.json"
        archive = json.loads(path.read_text(encoding="utf-8"))
        self.assertEqual(archive["schema"], backfill.SCHEMA)
        self.assertTrue(archive["records"])
        seen = set()
        for row in archive["records"]:
            self.assertLessEqual(set(row), {"kind", "run", "attempt", "sha", "date", "method",
                                            "value", "heavy", "required", "before"})
            self.assertEqual(row["method"], "github-actions-v1")
            self.assertRegex(row["sha"], r"^[0-9a-f]{40}$")
            key = (row["kind"], row["run"], row["attempt"])
            self.assertNotIn(key, seen)
            seen.add(key)
        for row in archive.get("performance", []):
            self.assertEqual(set(row), {"sha", "run", "date", "metrics"})
            self.assertTrue(all(math.isfinite(v) for v in row["metrics"].values()))

    def test_budget_is_enforced(self):
        fetch = backfill.Fetch(None, 1, None)
        fetch.spend()
        with self.assertRaises(backfill.BudgetReached):
            fetch.spend()


if __name__ == "__main__":
    unittest.main()
