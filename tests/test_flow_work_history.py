import unittest
from datetime import datetime, timezone
from scripts.flow_work_history import work_history


class WorkHistoryTests(unittest.TestCase):
    def test_retains_cohorts_and_replaces_observations_without_counting_missing_as_zero(self):
        now = datetime(2026, 12, 22, tzinfo=timezone.utc)
        prs = [{"number": 1, "created_at": "2026-12-20T12:00:00Z"},
               {"number": 2, "created_at": "2026-12-22T00:00:00Z"}]
        records = [{"pr": 1, "acceptance_result": "accepted", "attempt_index": 1, "tokens": 0}]
        history, periods = work_history({}, prs, records, now)
        self.assertEqual(periods["7"]["observed_prs"], 2)
        self.assertEqual(periods["7"]["first_attempt_accepted"], 1)
        self.assertEqual(periods["7"]["token_records"], 1)
        self.assertEqual(periods["7"]["intervention_records"], 0)
        self.assertEqual(periods["7"]["pending"], 0)
        self.assertEqual(periods["7"]["review_observed"], 0)
        self.assertEqual(periods["7"]["acceptance_basis_counts"]["unknown"], 1)
        history, periods = work_history(history, prs[1:], [], now)
        self.assertEqual(periods["7"]["recorded"], 1)
        self.assertEqual(periods["1"]["recorded"], 0)
        self.assertEqual(periods["1"]["observed_prs"], 1)

    def test_old_and_future_cohorts_are_excluded(self):
        now = datetime(2026, 12, 22, tzinfo=timezone.utc)
        _, periods = work_history({}, [{"number": 1, "created_at": "2026-01-01T00:00:00Z"},
                                      {"number": 2, "created_at": "2027-01-01T00:00:00Z"}], [], now)
        self.assertEqual(periods["90"]["observed_prs"], 0)
