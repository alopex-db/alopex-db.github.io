import sys
from pathlib import Path
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from flow_live_collect import work_outcome


class WorkOutcomeTests(unittest.TestCase):
    def test_requires_independent_head_approval_and_checks(self):
        pr = {"head": {"sha": "abc"}, "user": {"login": "author"}, "merged_at": "time"}
        review = {"user": {"login": "reviewer"}, "commit_id": "abc", "state": "APPROVED"}
        check = {"head_sha": "abc", "status": "completed", "conclusion": "success"}
        self.assertEqual(work_outcome(pr, [review], [check]), "accepted")
        self.assertEqual(work_outcome(pr, [review], []), "pending")
        self.assertEqual(work_outcome(pr, [dict(review, commit_id="old")], [check]), "pending")
        self.assertEqual(work_outcome({"state": "closed"}, [], []), "rejected")
