import sys
from pathlib import Path
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from flow_live_collect import execution_scope
from flow_work_evidence import validate_work_record


class ExecutionScopeTests(unittest.TestCase):
    def test_started_jobs_only(self):
        jobs = [{"name": "Process contract", "started_at": "t", "conclusion": "success"},
                {"name": "Build (ubuntu-latest)", "started_at": "t", "conclusion": "skipped"}]
        self.assertEqual(execution_scope(jobs)["kind"], "process_jobs")
        jobs[1]["conclusion"] = "cancelled"
        self.assertEqual(execution_scope(jobs)["kind"], "product_jobs")
        self.assertEqual(execution_scope([])["kind"], "unknown")

    def test_work_projection_and_nonfinite_cost(self):
        row = dict(work_id="w", attempt_id="a", agent_id="agent", kind="fix",
                   difficulty="medium", risk="low", started_at="2026-12-22T00:00:00Z",
                   acceptance_conditions=["test"], acceptance_result="accepted", private="omit")
        self.assertNotIn("private", validate_work_record(row))
        with self.assertRaises(ValueError):
            validate_work_record({**row, "cost": float("nan")})
