from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from scripts import flow_live_plan as plan, flow_local_runner as local, flow_macos_install as mac
from scripts import flow_stream_contracts as contracts

NOW = datetime(2026, 12, 17, 6, tzinfo=timezone.utc)


def envelope(stream="ci", at=NOW, status="ok", owner="local"):
    return {"schema": contracts.SCHEMA, "stream": stream, "definition": contracts.definition(stream),
            "collector": owner, "status": status,
            "attempted_at": at.isoformat(), "data": {}}


class LocalRunnerTests(unittest.TestCase):
    def test_intervals_and_fallback(self):
        self.assertEqual(set(plan.INTERVAL_MINUTES), set(local.collect.STREAMS))
        self.assertTrue(plan.local_is_fresh(envelope(), "ci", NOW))
        self.assertTrue(plan.local_is_fresh(envelope(at=NOW - timedelta(minutes=35), status="partial"), "ci", NOW))
        self.assertFalse(plan.local_is_fresh(envelope(at=NOW - timedelta(minutes=36)), "ci", NOW))
        self.assertFalse(plan.local_is_fresh(envelope(at=NOW + timedelta(minutes=3)), "ci", NOW))
        self.assertFalse(plan.local_is_fresh(envelope(status="error"), "ci", NOW))
        self.assertFalse(plan.local_is_fresh(envelope(owner="actions"), "ci", NOW))
        self.assertFalse(plan.local_is_fresh(envelope(stream="prs"), "ci", NOW))
        self.assertFalse(plan.local_is_fresh({"attempted_at": "bad"}, "ci", NOW))
        self.assertFalse(plan.local_is_fresh({**envelope(), "schema": "flow-live-v1"}, "ci", NOW))
        self.assertFalse(plan.local_is_fresh({**envelope(), "definition": "old"}, "ci", NOW))
        self.assertFalse(plan.local_is_fresh({**envelope(), "retained": True}, "ci", NOW))
        with patch.object(plan, "urlopen", side_effect=OSError):
            self.assertFalse(plan.local_owner_active("ci", NOW))

    def test_macos_agent_and_ownership(self):
        base = Path("/Users/example/Library/Application Support/AlopexFlow")
        runner = base / "releases" / ("a" * 40) / "scripts/flow_local_runner.py"
        agent = mac.agent(mac.LABEL, ["/usr/bin/python3", runner, "--publish"],
                          "/Users/example", "/usr/bin:/bin", "/tmp/out", "/tmp/err")
        self.assertTrue(mac.owned(agent, base))
        self.assertFalse(mac.owned({**agent, "Label": "other"}, base))
        self.assertFalse(mac.owned({**agent, "ProgramArguments": ["/usr/bin/python3", "/tmp/other"]}, base))

    def test_access_backoff_and_recovery(self):
        client = Mock()
        client.json.side_effect = local.ApiError(401)
        with tempfile.TemporaryDirectory() as directory:
            result = local.access_gate(client, directory, NOW)
            self.assertEqual(result["check"]["http"], 401)
            self.assertEqual(result["runner"], "access-unavailable")
            client.json.reset_mock()
            result = local.access_gate(client, directory, NOW + timedelta(minutes=5))
            self.assertEqual(result["runner"], "access-backoff")
            client.json.assert_not_called()
            result = local.access_gate(client, directory, NOW + timedelta(minutes=30))
            self.assertEqual(result["retry_at"], local.collect.stamp(NOW + timedelta(minutes=90)))
            client.json.side_effect = [{"login": "example"}, {"permissions": {"push": True}}]
            self.assertIsNone(local.access_gate(client, directory, NOW + timedelta(minutes=90)))
            state = json.loads((Path(directory) / "access.json").read_text())
            self.assertEqual(state["failures"], 0)

    def test_due_and_error_retry(self):
        state = {"ci": {"at": NOW.isoformat(), "status": "published"}}
        self.assertFalse(local.due("ci", state, NOW + timedelta(minutes=14)))
        self.assertTrue(local.due("ci", state, NOW + timedelta(minutes=15)))
        self.assertTrue(local.due("prs", state, NOW))
        state["ci"]["status"] = "error"
        self.assertTrue(local.due("ci", state, NOW + timedelta(minutes=5)))
        self.assertTrue(local.due("ci", state, NOW, force=True))

    def test_newer_data_is_never_overwritten(self):
        client = local.Gh()
        client.document = Mock(return_value=("a" * 40, envelope(at=NOW)))
        client.json = Mock()
        self.assertEqual(client.publish("ci", envelope(), NOW), "superseded")
        client.json.assert_not_called()

    def test_concurrent_snapshot_change_does_not_publish_stale_collection(self):
        client = local.Gh()
        client.document = Mock(return_value=("b" * 40, envelope(at=NOW - timedelta(minutes=1))))
        client.json = Mock()
        self.assertEqual(client.publish("ci", envelope(), NOW, "a" * 40), "superseded")
        client.json.assert_not_called()

    def test_conflict_retries_and_limits_destination(self):
        client = local.Gh()
        client.document = Mock(return_value=("a" * 40, envelope(at=NOW - timedelta(minutes=1))))
        client.json = Mock(side_effect=[local.ApiError(409), {}])
        self.assertEqual(client.publish("ci", envelope(), NOW), "published")
        self.assertEqual(client.json.call_count, 2)
        path, method, payload = client.json.call_args.args
        self.assertEqual(path, "repos/alopex-db/alopex-db.github.io/contents/live/v2/" + contracts.filename("ci"))
        self.assertEqual(method, "PUT")
        self.assertEqual(payload["branch"], "development-flow-data")
        self.assertEqual(payload["sha"], "a" * 40)
        with self.assertRaises(ValueError):
            client.api("https://example.org")
        with self.assertRaises(ValueError):
            local.Gh().document("../private")
        with self.assertRaises(ValueError):
            client.api("repos/example/%2e%2e/private")
        with patch.object(local.subprocess, "run") as execute:
            execute.return_value.returncode = 0
            execute.return_value.stdout = b"{}"
            client.api("repos/example/project/compare/abc...def")
            client.api("repos/example/project/actions/runs?created=2026-12-01..2026-12-17")
            self.assertEqual(execute.call_count, 2)

    def test_uncertain_write_is_read_back(self):
        client = local.Gh()
        doc = envelope()
        client.document = Mock(side_effect=[("a" * 40, envelope(at=NOW - timedelta(minutes=1))),
                                            ("b" * 40, doc)])
        client.json = Mock(side_effect=local.ApiError())
        self.assertEqual(client.publish("ci", doc, NOW), "published")

    def test_legacy_initialization_creates_a_separate_file(self):
        client = local.Gh()
        legacy = {"schema": "flow-live-v1", "stream": "routing", "data": {"runs": {}}}
        client.json = Mock(side_effect=[local.ApiError(404), {
            "sha": "a" * 40, "encoding": "base64",
            "content": __import__("base64").b64encode(json.dumps(legacy).encode()).decode()
        }])
        sha, data = client.document("routing")
        self.assertIsNone(sha)
        self.assertEqual(data, legacy)
        client.document = Mock(return_value=(None, legacy))
        client.json = Mock(return_value={})
        self.assertEqual(client.publish("routing", envelope("routing"), NOW), "published")
        path, _, payload = client.json.call_args.args
        self.assertTrue(path.endswith("/live/v2/" + contracts.filename("routing")))
        self.assertNotIn("sha", payload)
        with self.assertRaises(ValueError):
            client.publish("routing", legacy, NOW)

    def test_streams_run_independently_and_failure_retains_data(self):
        client = Mock()
        client.document.side_effect = lambda stream: ("a" * 40, envelope(stream=stream))
        client.download_artifact = Mock()
        client.publish.return_value = "published"
        def update(stream, previous, fetch, now, download, ci, prs):
            if stream == "ci":
                raise local.ApiError(403)
            return envelope(stream=stream, at=now)
        with tempfile.TemporaryDirectory() as directory, patch.object(local.collect, "update", side_effect=update):
            results, ok = local.run(client, directory, ("ci", "prs"), publish=True, clock=lambda: NOW)
            self.assertFalse(ok)
            self.assertEqual(results["ci"]["outcome"], "retained")
            self.assertEqual(results["prs"]["outcome"], "published")
            state = json.loads((Path(directory) / "state.json").read_text())
            self.assertEqual(state["ci"]["status"], "error")
            self.assertEqual(state["prs"]["status"], "published")
            results, ok = local.run(client, directory, ("prs",), publish=True, clock=lambda: NOW)
            self.assertTrue(ok)
            self.assertEqual(results, {})

    def test_dry_run_never_publishes_or_advances_state(self):
        client = Mock()
        client.document.return_value = ("a" * 40, envelope())
        with tempfile.TemporaryDirectory() as directory, patch.object(local.collect, "update", return_value=envelope()):
            result, ok = local.run(client, directory, ("ci",), clock=lambda: NOW)
            self.assertTrue(ok)
            self.assertEqual(result["ci"]["outcome"], "dry-run")
            self.assertFalse((Path(directory) / "state.json").exists())
            client.publish.assert_not_called()

    def test_local_runner_refreshes_usage_before_publication(self):
        client = Mock()
        old = envelope("local")
        client.document.return_value = ("a" * 40, old)
        client.publish.return_value = "published"
        enriched = {"work_evidence": {"records": []}, "cost_estimate": {"schema": "flow-t3-usage-v1"},
                    "usage_ingestion": {"cost": {"status": "ok"}}}
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(local.collect, "update", return_value=envelope("local")), \
                patch.object(local, "refresh_local_data", return_value=enriched) as enrich:
            result, ok = local.run(client, directory, ("local",), publish=True, clock=lambda: NOW,
                                   t3_userdata_dir=Path("configured"), work_usage=Path("public-usage.json"))
        self.assertTrue(ok)
        self.assertEqual(client.publish.call_args.args[1]["data"], enriched)
        self.assertEqual(enrich.call_args.args[-2:], (Path("configured"), Path("public-usage.json")))
        self.assertEqual(result["local"]["usage_ingestion"]["cost"]["status"], "ok")


if __name__ == "__main__":
    unittest.main()

