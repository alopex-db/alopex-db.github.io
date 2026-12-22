import sys
from pathlib import Path
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from flow_live_collect import human_review_evidence, work_outcome


class WorkOutcomeTests(unittest.TestCase):
    def test_human_review_evidence_excludes_author_and_bots(self):
        def review(login, kind, state, sha):
            return {"user": {"login": login, "type": kind}, "state": state, "commit_id": sha}
        reviews = [review("Author", "User", "CHANGES_REQUESTED", "a"),
                   review("bot", "Bot", "CHANGES_REQUESTED", "a"),
                   review("reviewer", "User", "CHANGES_REQUESTED", "a"),
                   review("other", "User", "CHANGES_REQUESTED", "a"),
                   review("reviewer", "User", "APPROVED", "b")]
        evidence = human_review_evidence(reviews, True, "author")
        self.assertEqual(evidence, {"human_review_submissions": 3, "observed_change_requests": 2,
                                    "returned_revisions": 1})
        self.assertIsNone(human_review_evidence(reviews, False, "author")["observed_change_requests"])
        self.assertIsNone(human_review_evidence(reviews, True, None)["human_review_submissions"])
        self.assertIsNone(human_review_evidence([review("r", "User", "CHANGES_REQUESTED", None)],
                                                True, "author")["returned_revisions"])

    def test_requires_independent_head_approval_and_checks(self):
        pr = {"head": {"sha": "abc"}, "user": {"login": "author"}, "merged_at": "time"}
        review = {"user": {"login": "reviewer"}, "commit_id": "abc", "state": "APPROVED"}
        check = {"head_sha": "abc", "status": "completed", "conclusion": "success"}
        self.assertEqual(work_outcome(pr, [review], [check]), "accepted")
        self.assertEqual(work_outcome(pr, [review], []), "pending")
        self.assertEqual(work_outcome(pr, [dict(review, commit_id="old")], [check]), "pending")
        self.assertEqual(work_outcome({"state": "closed"}, [], []), "rejected")
