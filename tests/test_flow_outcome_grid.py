from datetime import date, timedelta
import unittest

from scripts import flow_outcome_grid as grid


class OutcomeGridTests(unittest.TestCase):
    def setUp(self):
        self.days = [(date(2026, 12, 1) + timedelta(days=i)).isoformat() for i in range(15)]
        self.daily = {d: {
            "pr": {"definition": 1, "merged": 2, "open_to_merge_hours": [10, 30]},
            "native_wait": {"definition": 1, "by_runner": {"linux": {"allocated_hours": [1, 2]}}},
            "ci_runs": {"definition": 1, "core_runs": 2, "pending_core_runs": 0, "failed_core_runs": 1},
            "ci_jobs": {"definition": 1, "core_job_hours": 4},
        } for d in self.days}

    def test_pooled_values_and_units(self):
        for kind, expected, upper, n in (("merge", 20, 30, 14), ("wait", 90, 120, 14),
                                          ("effort", 2, None, 14), ("failure", 50, None, 14)):
            row = grid.observations(self.daily, self.days, kind)[-1]
            self.assertEqual((row["value"], row["upper"], row["n"], row["change"]),
                             (expected, upper, n, 0))
        self.assertEqual(grid.render(self.daily, self.days).count('class="flow-outcome-card"'), 4)

    def test_missing_day_and_pending_runs_do_not_become_zero(self):
        del self.daily[self.days[8]]
        self.daily[self.days[10]]["ci_runs"]["pending_core_runs"] = 1
        self.assertIsNone(grid.observations(self.daily, self.days, "merge")[10]["value"])
        self.assertIsNone(grid.observations(self.daily, self.days, "effort")[-1]["value"])
        self.assertIsNone(grid.observations(self.daily, self.days, "failure")[-1]["value"])

    def test_weighted_ci_and_zero_baseline(self):
        for i, d in enumerate(self.days):
            self.daily[d]["ci_runs"].update(core_runs=1 if i < 7 else 9, failed_core_runs=0)
            self.daily[d]["ci_jobs"]["core_job_hours"] = 1 if i < 7 else 9
        self.assertEqual(grid.observations(self.daily, self.days, "effort")[-1]["value"], 1)
        row = grid.observations(self.daily, self.days, "failure")[-1]
        self.assertEqual(row["change"], 0)
        self.assertEqual(row["value"], 0)


if __name__ == "__main__":
    unittest.main()
