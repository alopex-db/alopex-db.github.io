import base64
from datetime import datetime, timezone
import unittest

from scripts import flow_review_context as review


class ReviewContextTests(unittest.TestCase):
    def test_future_tracker_is_not_a_delay(self):
        def fetch(path):
            if path.startswith("contents/"):
                data = b'[workspace.package]\nversion = "0.8.17"\n'
                return {"content": base64.b64encode(data).decode()}
            if path == "pulls/547":
                return {"state": "open", "title": "ci(release): adopt immutable candidate flow for v0.9",
                        "body": "Release procedure ported and verified. Tracker: #546. No tags.",
                        "requested_reviewers": [], "requested_teams": []}
            if path == "issues/546":
                return {"milestone": {"title": "v0.9.0", "due_on": None}}
            raise AssertionError(path)

        observed = {"observed_at": "2026-12-16T12:00:00Z", "pr_review": {
            "awaiting_first_review": 1, "waiting": [{"number": 547, "age_hours": 1849}]}}
        context = review.collect_context(observed, fetch, datetime(2026, 12, 17, tzinfo=timezone.utc))
        item = context["items"]["547"]
        self.assertEqual((item["version"], item["relation"], item["tracker"]), ("0.9.0", "future", 546))
        rendered = review.render_queue(observed["pr_review"], context, observed["observed_at"])
        self.assertIn("Future version series", rendered)
        self.assertIn("issues/546", rendered)
        self.assertIn("Since creation", rendered)
        self.assertNotIn("Milestone date passed", rendered)

    def test_unknown_and_stale_context_never_imply_delay(self):
        self.assertIsNone(review.version("v0.8 and v0.9"))
        queue = {"awaiting_first_review": 2, "oldest": [{"number": 1, "age_hours": 9999}]}
        context = {"observed_at": "old", "workspace": "0.8.17",
                   "items": {"1": {"relation": "current", "version": "0.8.0"}}}
        rendered = review.render_queue(queue, context, "new")
        self.assertIn("Target version unknown", rendered)
        self.assertIn("1 of 2", rendered)
        self.assertNotIn("Workspace version series", rendered)

    def test_only_explicit_milestone_deadline_is_marked(self):
        queue = {"waiting": [{"number": 1, "age_hours": 1000}]}
        context = {"observed_at": "snapshot", "collected_at": "2026-12-17T00:00:00Z",
                   "workspace": "0.8.17", "items": {"1": {
                       "relation": "current", "version": "0.8.17", "due": "2026-12-16"}}}
        rendered = review.render_queue(queue, context, "snapshot")
        self.assertIn("Milestone date passed", rendered)
        self.assertNotIn("PR overdue", rendered)
        self.assertEqual(review.target({"title": "work", "milestone": {"title": "v0.8.17",
                                      "due_on": "2026-12-20T00:00:00Z"}}, None, {})["due"], "2026-12-20")

    def test_missing_api_context_stays_unknown(self):
        def fail(_):
            raise RuntimeError("unavailable")
        data = review.collect_context({"pr_review": {"waiting": [{"number": 1}]}}, fail)
        self.assertIsNone(data["workspace"])
        self.assertEqual(data["items"], {})


if __name__ == "__main__":
    unittest.main()
