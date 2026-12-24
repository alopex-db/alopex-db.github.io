import sys
import unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from flow_work_evidence import validate_work_record

class WorkEvidenceTest(unittest.TestCase):
    def test_missing_identity_is_rejected(self):
        with self.assertRaises(ValueError):
            validate_work_record({"agent_id": "unknown"})

    def test_pending_is_not_accepted(self):
        row = dict(work_id="w", attempt_id="a", agent_id="agent", kind="fix",
                   difficulty="medium", risk="low", started_at="2026-12-22T00:00:00Z",
                   acceptance_conditions=["test"], acceptance_result="pending")
        self.assertEqual(validate_work_record(row)["acceptance_result"], "pending")

    def test_derives_elapsed_seconds_and_validates_api_estimate_fields(self):
        row = dict(work_id="w", attempt_id="a", agent_id="agent", kind="fix",
                   difficulty="medium", risk="low", started_at="2026-12-22T00:00:00Z",
                   ended_at="2026-12-22T00:02:30Z", acceptance_conditions=["test"],
                   acceptance_result="pending", cost=1.25, currency="USD",
                   cost_basis="api_estimate", unpriced_ratio=0.12, commit_shas=["abcdef1234567"])
        out = validate_work_record(row)
        self.assertEqual(out["elapsed_seconds"], 150.0)
        self.assertEqual(out["cost_basis"], "api_estimate")
        self.assertAlmostEqual(out["unpriced_ratio"], 0.12)
        self.assertEqual(out["commit_shas"], ["abcdef1234567"])
