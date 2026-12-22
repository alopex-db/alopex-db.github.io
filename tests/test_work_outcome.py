import sys
from pathlib import Path
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from flow_live_collect import human_review_evidence, work_outcome, pr_cycle_seconds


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

    def test_merge_and_head_checks_with_review_veto(self):
        pr = {"head": {"sha": "abc"}, "user": {"login": "author"}, "merged_at": "time"}
        review = {"user": {"login": "reviewer"}, "commit_id": "abc", "state": "APPROVED"}
        check = {"head_sha": "abc", "status": "completed", "conclusion": "success"}
        self.assertEqual(work_outcome(pr, [review], [check]), "accepted")
        self.assertEqual(work_outcome(pr, [review], []), "pending")
        self.assertEqual(work_outcome(pr, [dict(review, commit_id="old")], [check]), "accepted")
        self.assertEqual(work_outcome(pr, [], [check, dict(check, conclusion="skipped")]), "accepted")
        self.assertEqual(work_outcome(pr, [], [dict(check, conclusion="skipped")]), "pending")
        self.assertEqual(work_outcome(pr, [dict(review, state="CHANGES_REQUESTED")], [check]), "pending")
        self.assertEqual(work_outcome({"state": "closed"}, [], []), "rejected")

    def test_rerun_supersedes_failure_without_claiming_first_pass(self):
        pr = {"head": {"sha": "abc"}, "merged_at": "time"}
        checks = [dict(head_sha="abc", name="verify", id=1, status="completed", conclusion="failure"),
                  dict(head_sha="abc", name="verify", id=2, status="completed", conclusion="success")]
        self.assertEqual(work_outcome(pr, [], checks), "accepted")
        self.assertEqual(work_outcome(pr, [], checks[:1]), "pending")

    def test_pr_cycle_is_not_active_work_time(self):
        self.assertEqual(pr_cycle_seconds({"created_at": "2026-12-22T00:00:00Z",
                                           "merged_at": "2026-12-22T00:10:00Z"}), 600)
        self.assertIsNone(pr_cycle_seconds({"created_at": "2026-12-22T00:00:00Z"}))
