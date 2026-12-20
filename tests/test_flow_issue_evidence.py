import base64
import json
import unittest
from pathlib import Path

from scripts import flow_issue_evidence as evidence


class IssueEvidenceTests(unittest.TestCase):
    def test_every_plan_has_a_goal_and_bounded_charts(self):
        config = json.loads((Path(__file__).resolve().parents[1] / "scripts/flow-issue-measures.json").read_text(encoding="utf-8-sig"))
        self.assertEqual(set(config["issues"]), {"76", "105", "965", "1014"})
        for plan in config["issues"].values():
            self.assertTrue(plan["goal"] and plan["source"])
            self.assertTrue(1 <= len(plan["charts"]) <= 2)

    def test_qualification_requires_exact_source_and_unique_jobs(self):
        jobs = [{"name": "A", "head_sha": "sha", "conclusion": "success"}]
        self.assertEqual(evidence.qualification({"A", "B"}, jobs, "sha"), (1, 2))
        self.assertIsNone(evidence.qualification({"A"}, jobs, "other"))
        self.assertIsNone(evidence.qualification({"A"}, jobs * 2, "sha"))

    def test_contract_is_read_without_executing_source(self):
        source = b"REQUIRED = frozenset(('A', 'B'))\nraise Exception()"
        fetch = lambda path: {"content": base64.b64encode(source).decode()}
        self.assertEqual(evidence.required_jobs(fetch, "a" * 40), {"A", "B"})

    def test_candidate_uses_source_bound_ci_success(self):
        sha = "a" * 40
        run = {"id": 1, "head_sha": sha, "head_branch": "integration/v1-candidate",
               "status": "completed", "run_attempt": 1, "created_at": "2026-12-01"}
        def inventory(fetch, path, key, **kwargs):
            if key == "workflow_runs":
                return [run], True
            return [{"name": "CI Success", "head_sha": sha, "conclusion": "success"}], True
        result = evidence.workflow_evidence(None, "ci.yml", __import__("datetime").datetime.now(), {}, inventory, "qualification")
        self.assertEqual(result["runs"]["1"]["measure"], "ci-success")
        self.assertEqual(result["runs"]["1"]["success"], 1)

    def test_direct_gate_count_excludes_contract_checks(self):
        source = """
      - run: bash scripts/release/v07_gate.sh --workflow-contract-only
      - run: bash scripts/release/v08_gate.sh
          bash scripts/release/v06_gate.sh
          echo scripts/release/v07_gate.sh
"""
        self.assertEqual(evidence.direct_implementation_gates(source), 2)

    def test_public_record_rejects_bad_values_and_wrong_source(self):
        metrics = dict.fromkeys(evidence.METRICS, -0.5)
        row = {"schema_version": 1, "commit": "a" * 40, "measured_at": "2026-12-01T00:00:00Z", "metrics": metrics}
        self.assertEqual(evidence.public_record(row, "a" * 40, "1-1")["metrics"], metrics)
        self.assertIsNone(evidence.public_record(row, "b" * 40, "1-1"))
        metrics[evidence.METRICS[0]] = float("nan")
        self.assertIsNone(evidence.public_record(row, "a" * 40, "1-1"))


if __name__ == "__main__":
    unittest.main()
