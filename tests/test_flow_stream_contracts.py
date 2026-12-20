from datetime import datetime, timezone
from pathlib import Path
import re
import unittest
from unittest.mock import patch

from scripts import flow_live_collect as collect, flow_stream_contracts as contracts


class StreamContractTests(unittest.TestCase):
    def test_browser_and_collector_use_identical_namespaces(self):
        js = (Path(__file__).resolve().parents[1] / "docs/assets/javascripts/flow-live-core.js").read_text(encoding="utf-8")
        block = re.search(r"const definitions = \{(.*?)\};", js, re.S).group(1)
        definitions = dict(re.findall(r'(\w+):\s*"([^"]+)"', block))
        self.assertEqual(set(definitions), set(collect.STREAMS) | {"tokens"})
        self.assertEqual(definitions, {name: contracts.definition(name) for name in definitions})
        self.assertEqual(contracts.filename("tokens"), "tokens-1.json")

    def test_legacy_history_is_imported_but_new_output_is_versioned(self):
        now = datetime(2026, 12, 18, tzinfo=timezone.utc)
        legacy = {"schema": "flow-live-v1", "stream": "routing", "data": {"runs": {"1": {"contract": "old"}}}}
        def collect_route(fetch, old, at):
            self.assertEqual(old, legacy["data"])
            return {"runs": {}, "complete": True}
        with patch.dict(collect.COLLECTORS, {"routing": collect_route}):
            result = collect.update("routing", legacy, None, now)
        self.assertTrue(contracts.compatible(result, "routing"))
        self.assertFalse(contracts.compatible(legacy, "routing"))
        self.assertNotEqual(contracts.filename("routing"), "routing.json")

    def test_incompatible_v2_is_not_reused(self):
        now = datetime(2026, 12, 18, tzinfo=timezone.utc)
        stale = {"schema": contracts.SCHEMA, "stream": "routing", "definition": "old", "data": {"runs": {"1": {}}}}
        def collect_route(fetch, old, at):
            self.assertEqual(old, {})
            return {"runs": {}, "complete": True}
        with patch.dict(collect.COLLECTORS, {"routing": collect_route}):
            self.assertTrue(contracts.compatible(collect.update("routing", stale, None, now), "routing"))

    def test_failed_migration_never_relabels_legacy_data_as_current(self):
        legacy = {"schema": "flow-live-v1", "stream": "routing", "last_success_at": "old",
                  "data": {"runs": {"1": {"scope": "process"}}}}
        def unavailable(*args):
            raise OSError("unavailable")
        with patch.dict(collect.COLLECTORS, {"routing": unavailable}):
            result = collect.update("routing", legacy, None, datetime(2026, 12, 18, tzinfo=timezone.utc))
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["data"], {})
        self.assertIsNone(result["last_success_at"])

    def test_incomplete_inventory_retains_compatible_snapshot_and_time(self):
        now = datetime(2026, 12, 18, tzinfo=timezone.utc)
        previous = {"schema": contracts.SCHEMA, "stream": "routing",
                    "definition": contracts.definition("routing"), "last_success_at": "2026-12-17T00:00:00Z",
                    "data": {"complete": True, "through": "2026-12-17T00:00:00Z", "runs": {"1": {}}}}
        with patch.dict(collect.COLLECTORS, {"routing": lambda *args: {"complete": False, "runs": {}}}):
            result = collect.update("routing", previous, None, now)
        self.assertTrue(result["retained"])
        self.assertEqual(result["data"], previous["data"])
        self.assertEqual(result["last_success_at"], previous["last_success_at"])


if __name__ == "__main__":
    unittest.main()
