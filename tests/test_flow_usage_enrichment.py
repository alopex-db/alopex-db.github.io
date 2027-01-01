from copy import deepcopy
from datetime import datetime, timezone
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from scripts import flow_usage_enrichment as usage

NOW = datetime(2027, 1, 1, tzinfo=timezone.utc)
SHA = "a" * 40


def record():
    return {"work_id": "work-1", "attempt_id": "attempt-1", "agent_id": "explicit-agent",
            "repository": usage.PRODUCT, "pr": 17, "commit_shas": [SHA],
            "started_at": "2026-12-31T12:00:00Z", "ended_at": "2026-12-31T12:10:00Z",
            "elapsed_seconds": 600, "tokens": 12345, "cost": 0.0123, "currency": "USD",
            "cost_basis": "api_estimate", "unpriced_ratio": 0.2, "unpriced_tokens": 3000,
            "priced_turns": 2, "unpriced_turns": 1, "usage_source": "t3_session"}


def work():
    row = record()
    for field in (*usage.MEASUREMENTS, "usage_source"):
        row.pop(field, None)
    row.update(kind="implementation", difficulty="medium", risk="low", acceptance_result="accepted")
    return row


def document(rows=None):
    return {"schema": "flow-work-usage-v1", "repository": usage.PRODUCT,
            "generated_at": NOW.isoformat(), "records": rows if rows is not None else [record()]}


class WorkUsageTests(unittest.TestCase):
    def test_exact_join_and_repeat_do_not_multiply_usage(self):
        validated = usage.validate_usage(document())
        merged, counts = usage.merge_usage([work()], validated)
        self.assertEqual(counts, {"linked": 1})
        self.assertEqual(merged[0]["tokens"], 12345)
        again, _ = usage.merge_usage(merged, validated)
        self.assertEqual(again, merged)
        self.assertNotIn("tokens", work())

    def test_allowlist_omits_private_source_binding(self):
        row = record()
        row.update(session_id="secret", path="private", prompt="private", provider="codex")
        result = usage.validate_usage(document([row]))
        self.assertFalse({"session_id", "path", "prompt", "provider"}.intersection(result[0]))

    def test_identity_pr_sha_and_scope_are_all_required(self):
        for field, value, reason in [("agent_id", "different", "no_work_record"),
                                     ("repository", "foreign/project", "no_work_record"),
                                     ("pr", 18, "pr_or_sha_mismatch"),
                                     ("commit_shas", ["b" * 40], "pr_or_sha_mismatch"),
                                     ("ended_at", "2026-12-31T12:11:00Z", "scope_mismatch")]:
            with self.subTest(field=field):
                measured = record()
                measured[field] = value
                merged, counts = usage.merge_usage([work()], [measured])
                self.assertNotIn("tokens", merged[0])
                self.assertEqual(counts, {reason: 1})

    def test_ambiguous_attempt_is_not_assigned(self):
        merged, counts = usage.merge_usage([work(), work()], [record()])
        self.assertEqual(counts, {"ambiguous": 1})
        self.assertTrue(all("tokens" not in r for r in merged))

    def test_conflicting_measurement_never_overwrites(self):
        current = work()
        current["tokens"] = 999
        merged, counts = usage.merge_usage([current], [record()])
        self.assertEqual(counts, {"conflict": 1})
        self.assertEqual(merged[0]["tokens"], 999)
        self.assertNotIn("cost", merged[0])

    def test_duplicate_and_short_sha_exports_are_rejected(self):
        for payload in (document([record(), record()]), document([{**record(), "commit_shas": ["a" * 7]}])):
            with self.assertRaises(ValueError):
                usage.validate_usage(payload)

    def test_invalid_cost_and_interval_are_rejected(self):
        for field, value in (("cost_basis", "reported"), ("priced_turns", 0),
                             ("elapsed_seconds", 1), ("tokens", float("nan")),
                             ("unpriced_ratio", 2), ("pr", True)):
            with self.subTest(field=field), self.assertRaises(ValueError):
                usage.validate_usage(document([{**record(), field: value}]))

    def test_missing_observation_is_not_zero(self):
        measured = record()
        for key in ("tokens", "cost", "currency", "priced_turns", "unpriced_turns", "unpriced_tokens", "unpriced_ratio"):
            measured.pop(key, None)
        merged, counts = usage.merge_usage([work()], usage.validate_usage(document([measured])))
        self.assertEqual(counts, {"unmeasured": 1})
        self.assertNotIn("tokens", merged[0])

    def test_failed_import_preserves_previous_usage_and_cost(self):
        previous = {"cost_estimate": {"source_updated_at": "2026-12-30T00:00:00Z"},
                    "work_evidence": {"records": [record()]}}
        fresh = {"work_evidence": {"records": [work()]}}
        with patch.object(usage.t3, "build_public_snapshot", side_effect=ValueError), tempfile.TemporaryDirectory() as tmp:
            result = usage.refresh_local_data(fresh, previous, NOW, userdata_dir=Path(tmp), usage_file=Path(tmp) / "absent.json")
        self.assertEqual(result["cost_estimate"], previous["cost_estimate"])
        self.assertEqual(result["work_evidence"]["records"][0]["tokens"], 12345)
        self.assertEqual(result["usage_ingestion"]["cost"]["status"], "retained")
        self.assertEqual(result["usage_ingestion"]["work"]["status"], "retained")

    def test_conflicting_refresh_preserves_previous_identity_checked_measurement(self):
        previous = {"work_evidence": {"records": [record()]}}
        fresh = {"work_evidence": {"records": [work()]}}
        changed = {**record(), "tokens": 99999}
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "usage.json"
            source.write_text(json.dumps(document([changed])), encoding="utf-8")
            result = usage.refresh_local_data(fresh, previous, NOW, usage_file=source, scan_t3=False)
        self.assertEqual(result["work_evidence"]["records"][0]["tokens"], 12345)
        self.assertEqual(result["usage_ingestion"]["work"]["counts"], {"conflict": 1})
        self.assertNotIn("tokens", fresh["work_evidence"]["records"][0])
        self.assertEqual(previous["work_evidence"]["records"][0], record())

    def test_merge_updates_period_coverage_from_same_records(self):
        history = {"17": {"created_at": "2026-12-31T10:00:00Z", "recorded": True}}
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "usage.json"
            source.write_text(json.dumps(document()), encoding="utf-8")
            result = usage.refresh_local_data({"work_evidence": {"records": [work()], "history": history}}, {}, NOW,
                                             usage_file=source, scan_t3=False)
        period = result["work_evidence"]["periods"]["30"]
        self.assertEqual(period["token_records"], 1)
        self.assertEqual(period["cost_records"], 1)
        self.assertEqual(period["api_estimated_cost_records"], 1)


if __name__ == "__main__":
    unittest.main()

