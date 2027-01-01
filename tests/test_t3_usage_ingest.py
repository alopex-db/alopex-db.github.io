import json
import sys
import tempfile
import unittest
from pathlib import Path
from datetime import datetime, timezone
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from t3_usage_ingest import build_public_snapshot, find_usage_scan_cache, refresh_snapshot, collect_turns, _scan_codex_jsonl_tail, _parse_iso_ms


class T3UsageIngestTests(unittest.TestCase):
    def test_repeated_cumulative_usage_is_counted_once_across_cache_watermark(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "rollout.jsonl"
            events = [{"type": "turn_context", "payload": {"model": "model"}}]
            for stamp in ("2027-01-01T00:00:10Z", "2027-01-01T00:00:11Z"):
                events.append({"type": "event_msg", "timestamp": stamp, "payload": {
                    "type": "token_count", "info": {
                        "last_token_usage": {"input_tokens": 1000, "cached_input_tokens": 800, "output_tokens": 10},
                        "total_token_usage": {"input_tokens": 1000, "output_tokens": 10}}}})
            source.write_text("\n".join(json.dumps(row) for row in events), encoding="utf-8")
            with self.subTest(scope="whole file"):
                turns = _scan_codex_jsonl_tail(source, 0, set())
                self.assertEqual(len(turns), 1)
                self.assertEqual(sum(row["input"] + row["output"] for row in turns), 210)
            with self.subTest(scope="cached first event"):
                self.assertEqual(_scan_codex_jsonl_tail(source, _parse_iso_ms("2027-01-01T00:00:10Z"), set()), [])
            # An equal-sized later turn is real usage when the cumulative counter advances.
            events.append({"type": "event_msg", "timestamp": "2027-01-01T00:00:12Z", "payload": {
                "type": "token_count", "info": {
                    "last_token_usage": {"input_tokens": 1000, "cached_input_tokens": 800, "output_tokens": 10},
                    "total_token_usage": {"input_tokens": 2000, "output_tokens": 20}}}})
            source.write_text("\n".join(json.dumps(row) for row in events), encoding="utf-8")
            with self.subTest(scope="equal usage with advanced counter"):
                self.assertEqual(len(_scan_codex_jsonl_tail(source, 0, set())), 2)
                self.assertEqual(len(_scan_codex_jsonl_tail(source, _parse_iso_ms("2027-01-01T00:00:10Z"), set())), 1)

    def test_failed_empty_and_older_refresh_preserve_last_good_bytes(self):
        old = {"schema": "flow-t3-usage-v1", "source_updated_at": "2026-12-31T00:00:00Z", "daily": [{"date": "2026-12-31"}]}
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "snapshot.json"
            output.write_text(json.dumps(old), encoding="utf-8")
            before = output.read_bytes()
            for new in ({"daily": []}, {**old, "source_updated_at": "2026-12-30T00:00:00Z"}):
                with patch("t3_usage_ingest.build_public_snapshot", return_value=new), self.assertRaises(ValueError):
                    refresh_snapshot(output, Path(tmp))
                self.assertEqual(output.read_bytes(), before)
            with patch("t3_usage_ingest.build_public_snapshot", side_effect=ValueError), self.assertRaises(ValueError):
                refresh_snapshot(output, Path(tmp))
            self.assertEqual(output.read_bytes(), before)

    def test_refresh_is_atomic_and_idempotent(self):
        new = {"schema": "flow-t3-usage-v1", "source_updated_at": "2026-12-31T00:00:00Z", "daily": [{"date": "2026-12-31"}]}
        with tempfile.TemporaryDirectory() as tmp, patch("t3_usage_ingest.build_public_snapshot", side_effect=lambda *a, **k: dict(new)):
            output = Path(tmp) / "snapshot.json"
            first = refresh_snapshot(output, Path(tmp), now=datetime(2027, 1, 1, tzinfo=timezone.utc))
            before = output.read_bytes()
            second = refresh_snapshot(output, Path(tmp), now=datetime(2027, 1, 2, tzinfo=timezone.utc))
            self.assertEqual(first, second)
            self.assertEqual(output.read_bytes(), before)
            self.assertEqual(list(Path(tmp).glob(".t3-usage-*")), [])

    def test_missing_cache_rate_is_unpriced_and_distinct_sessions_remain_distinct(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "usage-model-rates.json").write_text(json.dumps({"document": {"model": {
                "input_cost_per_token": 1e-6, "output_cost_per_token": 2e-6}}}), encoding="utf-8")
            row = [1797818720000, 0, 0, 100, 200, 0, 10, 0]
            cache = {"models": ["model"], "files": {name: {"p": "codex", "r": [row]} for name in ("one.jsonl", "two.jsonl")}}
            (root / "usage-scan-cache-v17.json").write_text(json.dumps(cache), encoding="utf-8")
            self.assertEqual(len(collect_turns(root, False)), 2)
            day = build_public_snapshot(root, include_live_logs=False)["daily"][0]
            self.assertEqual(day["unpriced_turns"], 2)
            self.assertEqual(day["unpriced_tokens"], 620)
            self.assertEqual(day["api_estimate_usd"], 0)

    def test_provider_session_counts_are_distinct_and_private_ids_stay_local(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "usage-model-rates.json").write_text(json.dumps({"document": {}}), encoding="utf-8")
            cache = {
                "models": ["gpt-6-luna", "grok-4.7-build", "muse-wonder-1.0"],
                "sessions": ["private-codex-s1", "private-codex-s2", "private-grok-s1", "private-muse-s1"],
                "files": {
                    "codex.jsonl": {"p": "codex", "r": [
                        [1796256000000, 0, 0, 10, 0, 0, 1, 0, "codex-a"],
                        [1796342400000, 0, 0, 20, 0, 0, 2, 0, "codex-b"],
                        [1798761600000, 0, 1, 30, 0, 0, 3, 0, "codex-c"],
                    ]},
                    "grok.jsonl": {"p": "grok", "r": [
                        [1798761600000, 1, 2, 40, 0, 0, 4, 0, "grok-a"],
                    ]},
                    "muse.jsonl": {"p": "muse", "r": [
                        [1798761600000, 2, 3, 50, 0, 0, 5, 0, "muse-a"],
                    ]},
                },
            }
            (root / "usage-scan-cache-v17.json").write_text(json.dumps(cache), encoding="utf-8")
            snapshot = build_public_snapshot(root, include_live_logs=False)
            self.assertEqual(snapshot["provider_session_counts"]["1"], {"codex": 1, "grok": 1, "muse": 1})
            self.assertEqual(snapshot["provider_session_counts"]["30"], {"codex": 2, "grok": 1, "muse": 1})
            raw = json.dumps(snapshot)
            for private_id in cache["sessions"]:
                self.assertNotIn(private_id, raw)

    def test_ingests_cache_computes_api_estimate_and_excludes_unpriced(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            rates = {
                "fetchedAtMs": 1797938907309,
                "document": {
                    "gpt-6-luna": {
                        "input_cost_per_token": 1e-7,
                        "output_cost_per_token": 5e-7,
                        "cache_read_input_token_cost": 1e-8,
                        "cache_creation_input_token_cost": 1.25e-7,
                    }
                },
            }
            (root / "usage-model-rates.json").write_text(json.dumps(rates), encoding="utf-8")
            cache = {
                "version": 17,
                "models": ["gpt-6-luna", "grok-4.7-build-fast"],
                "sessions": ["private-session-id"],
                "files": {
                    r"C:\Users\private\rollout.jsonl": {
                        "p": "codex",
                        "s": 100,
                        "r": [
                            [1797818720000, 0, 0, 1000000, 2000000, 0, 100000, 0, "k1", None, 0, None],
                        ],
                    },
                    r"C:\Users\private\grok.jsonl": {
                        "p": "grok",
                        "s": 100,
                        "r": [
                            [1797818730000, 1, 0, 500000, 500000, 0, 0, 0, "k2", None, 0, None],
                        ],
                    },
                },
            }
            (root / "usage-scan-cache-v17.json").write_text(json.dumps(cache), encoding="utf-8")
            self.assertEqual(find_usage_scan_cache(root).name, "usage-scan-cache-v17.json")
            snap = build_public_snapshot(root, include_live_logs=False)
            self.assertEqual(snap["schema"], "flow-t3-usage-v1")
            self.assertEqual(snap["cost_basis"], "api_estimate")
            self.assertEqual(snap["currency"], "USD")
            self.assertEqual(len(snap["daily"]), 1)
            day = snap["daily"][0]
            self.assertAlmostEqual(day["api_estimate_usd"], 0.17, places=4)
            self.assertEqual(day["priced_tokens"], 3_100_000)
            self.assertEqual(day["unpriced_tokens"], 1_000_000)
            self.assertEqual(day["unpriced_models"], {"grok-4.7-build-fast": 1_000_000})
            raw = json.dumps(snap)
            self.assertNotIn("private-session-id", raw)
            self.assertNotIn("Users", raw)

    def test_custom_rates_override_unpriced_models(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "usage-model-rates.json").write_text(json.dumps({"fetchedAtMs": 1797938907309, "document": {}}), encoding="utf-8")
            cache = {
                "version": 17,
                "models": ["custom-model"],
                "sessions": ["s1"],
                "files": {
                    "f.jsonl": {
                        "p": "grok",
                        "s": 10,
                        "r": [[1797818720000, 0, 0, 1000000, 0, 0, 1000000, 0, "k1", None, 0, None]],
                    }
                },
            }
            (root / "usage-scan-cache-v17.json").write_text(json.dumps(cache), encoding="utf-8")
            custom = root / "custom.json"
            custom.write_text(json.dumps({"custom-model": {"input_per_1m": 1.0, "output_per_1m": 3.0}}), encoding="utf-8")
            snap = build_public_snapshot(root, custom_rates_path=custom, include_live_logs=False)
            self.assertTrue(snap["custom_rates_applied"])
            self.assertAlmostEqual(snap["daily"][0]["api_estimate_usd"], 4.0, places=4)
            self.assertEqual(snap["daily"][0]["unpriced_tokens"], 0)


if __name__ == "__main__":
    unittest.main()


