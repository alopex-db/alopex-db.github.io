import base64
from datetime import date, datetime, timezone
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import zipfile

from scripts import flow_improvement as view
from scripts import flow_outcome_grid as grid
from scripts import flow_measurements as measure
from scripts import flow_local_probe as probe

SHA = "a" * 40
BASE = "b" * 40
NOW = datetime(2026, 12, 16, 12, tzinfo=timezone.utc)


def job(name, start="2026-12-16T00:02:00Z", end="2026-12-16T00:12:00Z"):
    return {"name": name, "run_id": 1, "run_attempt": 1, "head_sha": SHA,
            "created_at": "2026-12-16T00:00:00Z", "started_at": start,
            "completed_at": end, "conclusion": "success"}


def sample_run(index, scope="product", conclusion="success"):
    return {"id": index, "scope": scope, "created": f"2026-12-{index:02d}T00:00:00Z",
            "wall": float(index), "job_minutes": float(index * 2),
            "conclusion": conclusion, "attempts": 1}


class MeasurementTests(unittest.TestCase):
    def test_scope_uses_complete_diff_and_rejects_unknown(self):
        def diff(*paths):
            return {"files": [{"filename": p, "status": "modified"} for p in paths]}
        self.assertEqual(measure.pr_scope(diff("docs/a.md", "crates/core/src/lib.rs")), "product")
        self.assertEqual(measure.pr_scope(diff(".github/workflows/ci.yml", ".githooks/pre-push")), "process")
        self.assertEqual(measure.pr_scope(diff("unknown.bin")), "unknown")
        self.assertEqual(measure.pr_scope({"files": [{"filename": "docs/a.md", "status": "renamed"}]}), "unknown")
        self.assertEqual(measure.pr_scope(diff(*(["docs/a.md"] * 300))), "unknown")

    def test_job_identity_time_and_missing_data(self):
        end, execution, delay = measure.job_totals([job("CI Success"), job("build")], 1, 1, SHA)
        self.assertEqual((end, execution, delay), ("2026-12-16T00:12:00Z", 20, 4))
        broken = job("build", end=None)
        self.assertIsNone(measure.job_totals([broken], 1, 1, SHA)[1])
        with self.assertRaises(ValueError):
            measure.job_totals([dict(job("build"), head_sha=BASE)], 1, 1, SHA)
        self.assertIsNone(measure.job_totals([job("other")], 1, 1, SHA)[0])
        self.assertEqual(measure.job_totals([], 1, 1, SHA), (None, None, None))
        self.assertEqual(measure.job_totals([dict(job("CI Success"), conclusion="skipped")],
                                            1, 1, SHA), (None, None, None))

    def test_pr_run_uses_run_sha_for_synthetic_merge_and_all_attempts(self):
        run = {"id": 1, "head_sha": SHA, "created_at": "2026-12-16T00:00:00Z",
               "run_attempt": 2, "pull_requests": [{"number": 42, "head": {"sha": "c" * 40},
                                                     "base": {"sha": BASE}}]}
        def fetch(path):
            if path.startswith("compare/"):
                self.assertIn(SHA, path)
                return {"files": [{"filename": "crates/core/src/lib.rs", "status": "modified"}]}
            if "/jobs?" in path:
                attempt = int(path.split("/")[4])
                return {"total_count": 1, "jobs": [dict(job("CI Success"), run_attempt=attempt)]}
            if "/artifacts?" in path:
                return {"total_count": 0, "artifacts": []}
            attempt = int(path.split("/")[-1])
            return {"id": 1, "run_attempt": attempt, "head_sha": SHA,
                    "event": "pull_request", "status": "completed", "conclusion": "success"}
        result = measure.read_pr_run(fetch, run)
        self.assertEqual(result["wall"], 12)
        self.assertEqual(result["job_minutes"], 20)
        self.assertEqual(result["attempts"], 2)
        self.assertEqual(result["sha"], SHA)

    def test_missing_jobs_and_pagination_fail_closed(self):
        with self.assertRaises(ValueError):
            measure._pages(lambda _: {"total_count": 2, "jobs": [{}]}, "jobs", "jobs")
        limited = measure.LimitedFetch(lambda _: 1, 1)
        self.assertEqual(limited("a"), 1)
        with self.assertRaises(RuntimeError):
            limited("b")

    def test_dependency_families_and_exceptions(self):
        lock = '[[package]]\nname="a"\nversion="1"\n[[package]]\nname="a"\nversion="2"\n'
        deny = '[bans]\nskip=[{name="a",version="1"}]\n'
        self.assertEqual(measure.dependency_counts(lock, deny),
                         {"packages": 2, "duplicate_families": 1, "exceptions": 1})
        self.assertEqual(measure.duplicate_family_names(lock), ["a"])

    def test_owner_archive_is_bound_and_redacted(self):
        output = io.BytesIO()
        with zipfile.ZipFile(output, "w") as archive:
            archive.writestr("result.json", json.dumps({"schema": "alopex-ci-build-owner-result-v1",
                "owner": "linux-current", "elapsed_seconds": 12.5, "target_bytes": 42,
                "returncode": 0, "command": ["secret"], "target_dir": "/private"}))
        data = output.getvalue()
        artifact = {"id": 9, "workflow_run": {"id": 1, "head_sha": SHA}}
        rows = measure.owner_measurements(artifact, data, 1, SHA)
        self.assertEqual(rows[0]["target_bytes"], 42)
        self.assertNotIn("secret", json.dumps(rows))
        with self.assertRaises(ValueError):
            measure.owner_measurements(artifact, data, 1, BASE)
        with self.assertRaises(ValueError):
            measure.owner_measurements(dict(artifact, digest="sha256:wrong"), data, 1, SHA)

    def test_local_receipts_require_complete_trials_and_hide_private_fields(self):
        runs = [{"variant": variant, "mode": mode, "trial": trial, "wall_ms": 10,
                 "target_bytes": 20, "binary_bytes": 3, "incremental_bytes": 4,
                 "debug_ok": True, "success": True} for variant in ("baseline", "candidate")
                for mode in ("cold", "warm") for trial in (1, 2, 3)]
        record = {"schema": measure.LOCAL_SCHEMA, "kind": "profile", "source_sha": SHA,
                  "recorded_at": NOW.isoformat(), "experiment": "d" * 64,
                  "runs": runs, "private_path": "/private"}
        self.assertNotIn("private", json.dumps(measure.public_local_record(record)))
        with self.assertRaises(ValueError):
            measure.public_local_record(dict(record, runs=runs[:-1]))
        with self.assertRaises(ValueError):
            measure.public_local_record(dict(record, runs=runs[:-1] + [runs[0]]))

    def test_inventory_and_ci_pairs_reject_mismatched_evidence(self):
        receipt = {"schema": measure.LOCAL_SCHEMA, "kind": "inventory", "source_sha": SHA,
                   "recorded_at": NOW.isoformat(), "scope": "a" * 64, "cycle": "b" * 64,
                   "phase": "after", "managed_bytes": 100, "active_bytes": 20,
                   "unknown_bytes": 5, "entries": 2, "unknown_entries": 1}
        self.assertEqual(measure.public_local_record(receipt)["active_bytes"], 20)
        with self.assertRaises(ValueError):
            measure.public_local_record(dict(receipt, active_bytes=101))
        pair = {"schema": measure.LOCAL_SCHEMA, "kind": "ci-pair", "source_sha": SHA,
                "recorded_at": NOW.isoformat(), "baseline": [{"run_id": 1, "attempt": 1, "checkout_artifact_id": 101}],
                "candidate": [{"run_id": 2, "attempt": 1, "checkout_artifact_id": 102}]}
        def fetch(path):
            if path.startswith("actions/artifacts/"):
                aid = int(path.split("/")[-1])
                return {"id": aid, "name": "flow-checkout-test", "workflow_run": {"id": aid - 100}}
            if path.startswith("contents/"):
                return {"sha": BASE}
            rid = int(path.split("/")[2])
            if "/jobs?" in path:
                return {"total_count": 1, "jobs": [dict(job("CI Success"), run_id=rid)]}
            return {"id": rid, "run_attempt": 1, "head_sha": SHA, "status": "completed",
                    "conclusion": "success", "path": ".github/workflows/ci.yml"}
        def download(aid):
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w") as archive:
                archive.writestr("checkout.json", json.dumps({"schema": "flow-checkout-v1", "run_id": aid - 100,
                    "attempt": 1, "checkout_sha": SHA, "workflow_sha": BASE,
                    "workflow": ".github/workflows/ci.yml", "validation_scope": "c" * 64}))
            return buf.getvalue()
        self.assertEqual(measure.verify_ci_pair(fetch, pair, download)["baseline"][".github/workflows/ci.yml"]["job_minutes"], 10)
        with self.assertRaises(ValueError):
            measure.verify_ci_pair(fetch, pair)
        with self.assertRaises(ValueError):
            measure.verify_ci_pair(fetch, dict(pair, candidate=pair["baseline"]))

    def test_collection_retains_previous_on_failures(self):
        previous = {"schema": measure.SCHEMA, "runs": [sample_run(1)], "dependencies": [],
                    "local": [], "interventions": [], "cache": {"bytes": 2}}
        def fetch(path):
            if path == "branches/main":
                return {"commit": {"sha": SHA}}
            raise OSError("offline")
        result = measure.collect(fetch, previous, NOW)
        self.assertEqual(result["runs"], previous["runs"])
        self.assertFalse(result["selection_complete"])
        self.assertEqual(result["cache"], previous["cache"])
        self.assertIn("runs", result["errors"])

    def test_probe_path_and_signature_canonicalization(self):
        self.assertEqual(probe.digest({"a": 1, "b": 2}), probe.digest({"b": 2, "a": 1}))
        with self.assertRaises(ValueError):
            probe.safe_path(Path.cwd(), "../outside")


class VisualizationTests(unittest.TestCase):
    def test_grid_uses_pooled_complete_days(self):
        days = [(date(2026, 12, 1) + measure.timedelta(days=i)).isoformat() for i in range(14)]
        daily = {d: {"pr": {"definition": 1, "open_to_merge_hours": [20 if i < 7 else 10],
                            "merged": 1}} for i, d in enumerate(days)}
        measured = grid.observations(daily, days, "merge")
        self.assertEqual(measured[6]["value"], 20)
        self.assertEqual(measured[6]["change"], 0)
        self.assertEqual(measured[-1]["change"], 50)
        self.assertEqual(measured[-1]["delta"], 0)
        self.assertEqual(measured[-1]["acceleration"], 0)
        lead = grid.render(daily, days)
        self.assertIn("flow-outcome-line", lead)
        self.assertIn("flow-outcome-band", lead)
        self.assertEqual(lead.count('class="flow-outcome-card"'), 4)
        del daily[days[-2]]
        self.assertIsNone(grid.observations(daily, days, "merge")[-1]["value"])

    def test_rate_differences_and_invalid_baseline(self):
        days = [(date(2026, 12, 1) + measure.timedelta(days=i)).isoformat() for i in range(16)]
        daily = {d: {"pr": {"definition": 1, "open_to_merge_hours": [20 if i < 7 else 10]}}
                 for i, d in enumerate(days)}
        rows = grid.observations(daily, days, "merge")
        self.assertEqual(rows[10]["acceleration"], 50)
        self.assertEqual(rows[11]["acceleration"], -50)
        self.assertEqual(rows[13]["acceleration"], 0)
        self.assertIsNone(rows[7]["acceleration"])
        daily[days[0]]["pr"]["merged"] = 2
        self.assertIsNone(grid.observations(daily, days, "merge")[6]["value"])
        for row in daily.values():
            row["pr"] = {"definition": 1, "open_to_merge_hours": [0]}
        self.assertIsNone(grid.observations(daily, days, "merge")[-1]["change"])

    def test_differences_require_consecutive_observations(self):
        delta, acceleration = view.change_series([10, 8, 5, None, 1, 0])
        self.assertEqual(delta, [None, 2, 3, None, None, 1])
        self.assertEqual(acceleration, [None, None, 1, None, None, None])

    def test_rolling_preserves_failures_unknown_and_disjoint_windows(self):
        runs = [sample_run(i) for i in range(1, 26)]
        rolling = view.rolling(runs, date(2026, 12, 25), 20)
        self.assertTrue(rolling["complete"])
        self.assertEqual(rolling["median"], 15.5)
        runs[-1]["conclusion"] = "failure"
        self.assertFalse(view.rolling(runs, date(2026, 12, 25))["complete"])
        runs.append(dict(sample_run(26, "unknown")))
        self.assertFalse(view.rolling(runs, date(2026, 12, 26))["complete"])
        self.assertIsNone(view.previous_window(runs, date(2026, 12, 26)))

    def test_chart_has_gaps_targets_and_escaped_labels(self):
        chart = view.chart(["2026-12-01", "2026-12-02", "2026-12-03"],
                           [("<script>", [2, None, 3])], "min", (25,))
        self.assertIn("flow-target-line", chart)
        self.assertNotIn("<polyline", chart)
        self.assertNotIn("<script>", chart)

    def test_real_seed_is_safe_and_exposes_unverified_goals(self):
        seed = Path(__file__).resolve().parents[1] / "scripts" / "flow-improvement-seed.json"
        data = json.loads(seed.read_text(encoding="utf-8"))
        self.assertEqual(data["schema"], measure.SCHEMA)
        self.assertGreaterEqual(sum(r["scope"] == "product" for r in data["runs"]), 20)
        self.assertTrue(data["dependencies"])
        days = [(NOW.date() - measure.timedelta(days=i)).isoformat() for i in range(1, 31)]
        daily = {d: {"pr": {"definition": 1, "open_to_merge_hours": [10]}} for d in days}
        rendered = "".join(view.render(data, daily, NOW))
        for label in ("開発プロセスの改善度", "PR マージ時間", "CI 実行あたりのジョブ時間",
                      "ランナー待機時間", "CI 失敗率", "#233", "#234", "#235", "#236", "判定保留"):
            self.assertIn(label, rendered)
        self.assertEqual(rendered.count('class="flow-outcome-card"'), 4)
        self.assertNotIn("−54.3%", rendered)
        self.assertIn("flow-impact-chart", rendered)


class LocalProbeIntegrationTests(unittest.TestCase):
    def test_real_local_measurements(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            repo = root / "repo"
            repo.mkdir()
            def git(*args):
                subprocess.run(["git", "-C", str(repo), *args], check=True,
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            git("init")
            (repo / "source.txt").write_text("source", encoding="utf-8")
            git("add", "source.txt")
            git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "Initial")
            build = [sys.executable, "-c",
                     "import os,pathlib; p=pathlib.Path(os.environ['CARGO_TARGET_DIR'])/'debug'/'app'; "
                     "p.parent.mkdir(exist_ok=True); p.write_bytes(b'build')"]
            diagnostic = [sys.executable, "-c", "pass"]
            spec = {"command": build, "diagnostic": diagnostic}
            profile = probe.profile(repo, root / "scratch",
                                    {"binary": "debug/app", "baseline": spec, "candidate": spec})
            self.assertEqual(len(profile["runs"]), 12)
            self.assertTrue(all(r["debug_ok"] and r["binary_bytes"] == 5 for r in profile["runs"]))
            managed = root / "managed"
            managed.mkdir()
            (managed / "owned").write_bytes(b"123")
            (managed / "unknown").write_bytes(b"12")
            manifest = root / "manifest.json"
            probe.write_json(manifest, [{"path": "owned", "owner": "build", "reconstructible": True,
                                         "active": True}, {"path": "unknown"}])
            inventory = probe.inventory(repo, managed, manifest, "scope", "cycle", "after")
            self.assertEqual((inventory["managed_bytes"], inventory["active_bytes"],
                              inventory["unknown_bytes"]), (3, 3, 2))
            signature = {"toolchain": "test", "target": "test", "profile": "dev",
                         "features": ["b", "a"], "packages": ["app"], "inputs_sha256": "a" * 64}
            receipts = [root / f"execution-{i}.json" for i in range(2)]
            for i, path in enumerate(receipts):
                probe.capture_signature(repo, signature, diagnostic, path, root / f"log-{i}")
            records = probe.signatures(repo, receipts)["executions"]
            self.assertEqual(records[0]["signature"], records[1]["signature"])
            self.assertNotEqual(records[0]["execution"], records[1]["execution"])


if __name__ == "__main__":
    unittest.main()
