import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from t3_usage_ingest import build_public_snapshot, find_usage_scan_cache


class T3UsageIngestTests(unittest.TestCase):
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
