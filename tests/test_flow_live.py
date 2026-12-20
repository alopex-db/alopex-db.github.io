from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import re
import tempfile
import unittest
from unittest.mock import patch

from scripts import flow_live_collect as live, flow_live_plan as planner

NOW = datetime(2026, 12, 17, 4, tzinfo=timezone.utc)
SHA = "a" * 40


class LiveCollectionTests(unittest.TestCase):
    def test_pr_and_issue_titles_are_collected_for_detail_views(self):
        issue = {"number": 1, "title": "Issue " + "x" * 200, "state": "open"}
        pr = {"number": 2, "title": "Pull request", "state": "open"}
        def inventory(_fetch, endpoint, **_kwargs):
            return ([issue] if endpoint.startswith("issues") else [pr]), True
        with patch.object(live, "inventory", side_effect=inventory), patch.object(live.slices, "release_gates", return_value=[]):
            data = live.collect_prs(None, {}, NOW)
        self.assertEqual(data["prs"]["2"]["title"], "Pull request")
        self.assertEqual(data["issues"]["1"]["title"], issue["title"][:160])

    def test_lifecycle_records_pr_size_and_backfills_entries_without_it(self):
        calls = []
        def fetch(path):
            calls.append(path)
            if path.startswith("pulls/"):
                return {"user": {"login": "author"}, "additions": 30, "deletions": 10,
                        "changed_files": 3}
            return []
        pr_data = {"complete": {"prs": True, "issues": True}, "issues": {},
                   "prs": {"7": {"number": 7, "state": "closed", "merged": "2026-12-16T00:00:00Z",
                                 "updated": "u1"}}}
        data = live.collect_lifecycle(fetch, {}, NOW, pr_data)
        self.assertEqual(data["prs"]["7"]["size"], {"lines": 40, "files": 3})
        calls.clear()
        old = {"prs": {"7": {"updated": "u1", "complete": True, "events": []}}, "issues": {}}
        data = live.collect_lifecycle(fetch, old, NOW, pr_data)
        self.assertTrue(any(path.startswith("pulls/") for path in calls),
                        "a cached entry without size is collected again")
        self.assertEqual(data["prs"]["7"]["size"], {"lines": 40, "files": 3})
        calls.clear()
        fresh = {"prs": {"7": {"updated": "u1", "complete": True, "events": [],
                               "size": {"lines": 1, "files": 1}}}, "issues": {}}
        live.collect_lifecycle(fetch, fresh, NOW, pr_data)
        self.assertEqual(calls, [], "a cached entry with size is reused")

    def test_schedules_match_workflow(self):
        wf = Path(".github/workflows/flow-live-data.yml").read_text(encoding="utf-8")
        self.assertEqual(set(re.findall(r"cron: '([^']+)'", wf)), set(planner.SCHEDULES))
        for schedule, stream in planner.SCHEDULES.items():
            self.assertEqual(planner.plan("schedule", schedule), [stream])
        self.assertEqual(set(planner.plan("push")), set(live.STREAMS))
        self.assertEqual(planner.plan("repository_dispatch", requested="ci"), ["ci"])
        with self.assertRaises(ValueError):
            planner.plan("workflow_dispatch", requested="../../main")

    def test_recollect_legacy_other_before_newer_cached_jobs(self):
        rows = [{"id": i, "created_at": f"2026-12-{day}T00:00:00Z", "head_sha": SHA,
                 "status": "completed", "event": "push"} for i, day in [(1, 15), (2, 16)]]
        cached = {"sha": SHA, "attempt": 1, "status": "completed", "facts_checked_at": live.stamp(NOW),
                  "facts": {"failed_groups": {"Other": 1}}}
        with patch.object(live, "ci_inventory", return_value=(rows, True)), patch.object(
                live, "ci_facts", return_value={"failed_groups": {}, "gate_failures": 1}) as facts:
            data = live.collect_ci(None, {"runs": {"1": cached}}, NOW, budget=1)
        facts.assert_called_once_with(None, rows[0], NOW)
        cached["facts"] = {"failed_groups": {"unmappedJob": 1}}
        with patch.object(live, "ci_inventory", return_value=(rows, True)), patch.object(
                live, "ci_facts", return_value=None) as refresh:
            partial = live.collect_ci(None, {"runs": {"1": cached}}, NOW, budget=1)
        refresh.assert_called_once_with(None, rows[0], NOW)
        self.assertEqual(partial["runs"]["1"]["facts"], cached["facts"])
        self.assertEqual(data["runs"]["1"]["facts"]["gate_failures"], 1)

    def test_scope_absence_and_ambiguous_base_are_distinct(self):
        run = {"head_sha": SHA}
        self.assertEqual(live.slices.run_scope_evidence(lambda _: [], run), ("unknown", "no_base"))
        pr = {"head": {"sha": SHA}, "base": {"sha": "b" * 40}}
        self.assertEqual(live.slices.run_scope_evidence(lambda _: [pr, pr], run), ("unknown", "ambiguous_pr"))

    def test_failed_update_keeps_last_data_and_timestamp(self):
        previous = {"schema": live.contracts.SCHEMA, "stream": "ci", "definition": live.contracts.definition("ci"), "status": "ok",
                    "last_success_at": "2026-12-16T00:00:00Z", "data": {"runs": {"1": {}}}}
        def fail(*_):
            raise RuntimeError("unavailable")
        with patch.dict(live.COLLECTORS, {"ci": fail}):
            result = live.update("ci", previous, None, NOW)
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["data"], previous["data"])
        self.assertEqual(result["last_success_at"], previous["last_success_at"])
        self.assertNotEqual(result["attempted_at"], previous["last_success_at"])

    def test_partial_update_does_not_claim_success(self):
        with patch.dict(live.COLLECTORS, {"ci": lambda *_: {"complete": True, "coverage": {"facts": False}}}):
            result = live.update("ci", {}, None, NOW)
        self.assertEqual(result["status"], "partial")
        self.assertIsNone(result["last_success_at"])
        with patch.dict(live.COLLECTORS, {"ci": lambda *_: {"complete": True}}):
            result = live.update("ci", result, None, NOW)
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["last_success_at"], live.stamp(NOW))

    def test_inventory_cap_and_cutoff(self):
        def pages(path):
            return [{"updated_at": "2026-12-01"}] * 100
        self.assertFalse(live.inventory(pages, "issues", limit=2)[1])
        rows, complete = live.inventory(pages, "issues", cutoff="2026-12-02")
        self.assertTrue(complete)
        self.assertEqual(len(rows), 100)
        with self.assertRaises(ValueError):
            live.inventory(lambda _: {"bad": []}, "issues")

    def test_ci_facts_require_source_identity_and_observed_steps(self):
        run = {"id": 7, "head_sha": SHA, "created_at": "2026-12-16T00:00:00Z"}
        def job(name, start, end, **extra):
            return {"name": name, "run_id": 7, "run_attempt": 1, "head_sha": SHA,
                    "created_at": "2026-12-16T00:00:00Z", "started_at": start,
                    "completed_at": end, "conclusion": "success", "runner_id": 1,
                    "steps": [{"started_at": start, "completed_at": end, "conclusion": "success"}], **extra}
        jobs = [job("Change scope", "2026-12-16T00:00:00Z", "2026-12-16T00:01:00Z"),
                job("Build (ubuntu-latest)", "2026-12-16T00:03:00Z", "2026-12-16T00:08:00Z"),
                job("CI Success", "2026-12-16T00:08:00Z", "2026-12-16T00:09:00Z")]
        facts = live.ci_facts(lambda _: {"jobs": jobs}, run, NOW)
        self.assertEqual(facts["minutes"], 7)
        self.assertEqual(facts["job_minutes"], 7)
        self.assertEqual(facts["wall"], 9)
        self.assertEqual(facts["wait"], [2])
        failed = [dict(j, conclusion="failure") for j in jobs[1:]]
        facts = live.ci_facts(lambda _: {"jobs": failed + failed}, run, NOW)
        self.assertEqual(facts["failed_groups"], {"Build": 1})
        self.assertEqual(facts["gate_failures"], 1)
        self.assertEqual(facts["failed_groups_version"], 4)
        release = "v0.8 Implementation Surface Contract"
        rows = [dict(failed[0], name=name) for name in (release + " (ubuntu-latest)", "unlisted", "")]
        self.assertEqual(facts["unmapped_failures"], {})
        mixed = live.ci_facts(lambda _: {"jobs": rows}, run, NOW)
        self.assertEqual(mixed["unmapped_failures"], {"unlisted": 1})
        self.assertEqual(mixed["failed_groups"],
                         {release: 1, "unmappedJob": 1, "missingName": 1})
        jobs[1]["head_sha"] = "b" * 40
        self.assertIsNone(live.ci_facts(lambda _: {"jobs": jobs}, run, NOW))
        jobs[1]["head_sha"] = SHA
        jobs[1]["steps"] = []
        partial_steps = live.ci_facts(lambda _: {"jobs": jobs}, run, NOW)
        self.assertIsNone(partial_steps["minutes"])
        self.assertEqual(partial_steps["job_minutes"], 7)

    def test_resource_inventory_does_not_infer_unattributed_artifacts(self):
        def fetch(path):
            if "caches" in path:
                return {"actions_caches": [{"size_in_bytes": 10}]}
            return {"artifacts": [{"size_in_bytes": 20, "expired": False},
                                  {"size_in_bytes": 5, "expired": True}]}
        result = live.collect_resources(fetch, {}, NOW)
        self.assertEqual(result["current"]["cache_bytes"], 10)
        self.assertIsNone(result["current"]["artifact_bytes"])
        self.assertFalse(result["artifact_complete"])
        self.assertEqual(result["by_run"], {})

    def resource_ci(self, scopes=None):
        runs = {}
        for i in range(1, 26):
            runs[str(i)] = {"id": i, "sha": SHA, "attempt": 1, "event": "pull_request",
                            "created": f"2026-11-{i:02d}T00:00:00Z",
                            "scope": (scopes or {}).get(i, "product")}
        return {"runs": runs, "complete": True}

    def test_resources_read_artifacts_for_latest_twenty_product_runs_only(self):
        calls = []
        def fetch(path):
            calls.append(path)
            if "caches" in path:
                return {"actions_caches": [{"size_in_bytes": 10}]}
            rid = int(path.split("/")[2])
            return {"total_count": 2, "artifacts": [
                {"size_in_bytes": rid, "expired": False, "workflow_run": {"id": rid, "head_sha": SHA}},
                {"size_in_bytes": 100, "expired": True, "workflow_run": {"id": rid, "head_sha": SHA}}]}
        result = live.collect_resources(fetch, {}, NOW, self.resource_ci())
        self.assertTrue(result["artifact_complete"])
        self.assertTrue(result["complete"])
        self.assertEqual(sorted(map(int, result["by_run"])), list(range(6, 26)))
        self.assertEqual(result["by_run"]["25"], {"sha": SHA, "bytes": 25})
        self.assertEqual(result["current"]["artifact_bytes"], sum(range(6, 26)))
        self.assertEqual(result["current"]["artifact_count"], 20)
        self.assertFalse(any(c.startswith("actions/artifacts") for c in calls),
                         "repository-wide artifact inventory is not used")

    def test_resources_stay_incomplete_when_the_window_is_not_fully_read(self):
        def fetch(path):
            if "caches" in path:
                return {"actions_caches": [{"size_in_bytes": 10}]}
            if "/runs/25/" in path:
                raise RuntimeError("unavailable")
            return {"total_count": 0, "artifacts": []}
        result = live.collect_resources(fetch, {}, NOW, self.resource_ci())
        self.assertFalse(result["artifact_complete"])
        self.assertIsNone(result["current"]["artifact_bytes"])
        self.assertNotIn("25", result["by_run"])
        result = live.collect_resources(fetch, {}, NOW, self.resource_ci({25: "unknown"}))
        self.assertFalse(result["artifact_complete"])

    def test_resources_update_uses_ci_snapshot_and_claims_success(self):
        def fetch(path):
            if "caches" in path:
                return {"actions_caches": [{"size_in_bytes": 10}]}
            return {"total_count": 0, "artifacts": []}
        result = live.update("resources", {}, fetch, NOW, None, self.resource_ci())
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["last_success_at"], live.stamp(NOW))
        self.assertTrue(result["data"]["artifact_complete"])

    def routing_fixture(self, mode="component"):
        contract = json.loads(Path("scripts/flow-routing-contract.json").read_text(encoding="utf-8"))
        workflow, v = next((k, v) for k, v in contract["versions"].items() if v["mode"] == mode)
        base = "b" * 40
        run = dict(id=7, head_sha=SHA, event="push", status="completed")
        jobs = [dict(id=i, name=name, run_id=7, head_sha=SHA, conclusion="success")
                for i, name in enumerate(contract["process_required"], 1)]
        class Fetch:
            events = []
            runs = [run]
            blobs = {"ci.yml": workflow, "select_verification_domains.py": v["selector"],
                     "check_verification_stage.py": v["gate"]}
            message = "Fix\n\nVerification-Domains: ci"
            log = "".join("2026-12-16T00:00:00.0Z   " + field + "\n" for field in
                          ["EVENT_NAME: push", "PUSH_BEFORE_SHA: " + base, "RELEASE_REUSE: false"]).encode()
            files = [dict(status="added", filename="scripts/ci/check.py")]
            def job_log(self, job_id):
                return self.log
            def __call__(self, path):
                if path.startswith("events?"):
                    return self.events
                if path.startswith("actions/workflows/"):
                    return {"workflow_runs": self.runs}
                if path.startswith("actions/runs/"):
                    return {"jobs": jobs}
                if path.startswith("contents/"):
                    return {"sha": self.blobs[path.split("?")[0].split("/")[-1]]}
                if path.startswith("compare/"):
                    return dict(status="ahead", base_commit=dict(sha=base), merge_base_commit=dict(sha=base),
                                commits=[dict(sha=SHA)], files=self.files)
                return {"sha": SHA, "parents": [{"sha": base}], "commit": {"message": self.message}}
        return Fetch(), run, jobs, contract

    def historical_fixture(self, workflow, classifier=None):
        fetch, run, jobs, contract = self.routing_fixture()
        key = next(k for k in contract["historical"] if k.startswith(workflow))
        rule = contract["historical"][key]
        fetch.blobs = {"ci.yml": key, "classify-change-scope.sh": rule["shell"],
                       "check_verification_stage.py": rule.get("gate"), "check_process_intent.py": rule.get("intent")}
        if classifier:
            fetch.blobs["classify_change_scope.py"] = next(k for k in rule["classifiers"] if k.startswith(classifier))
        fetch.message = ""
        fetch.log = fetch.log.split(b"RELEASE_REUSE")[0]
        jobs[:] = [j for j in jobs if j["name"] in ("Change scope", "CI Success")]
        return fetch, run, jobs, contract

    def test_historical_python_path_revisions_and_contract(self):
        for workflow, classifier, advisory, intent in [
                ("e83fb558", "02440f3", False, False), ("e83fb558", "d2c1116", True, False),
                ("656312e2", "bd6a5e8", True, True)]:
            fetch, run, jobs, contract = self.historical_fixture(workflow, classifier)
            for path, allowed in [(".github/workflows/ci.yml", True),
                                  (".github/workflows/alopex-py-advisory.yml", advisory),
                                  ("scripts/ci/check_process_intent.py", intent)]:
                fetch.files = [dict(status="modified", filename=path)]
                row = live.collect_routing(fetch, {}, NOW)["runs"]["7"]
                self.assertEqual(row["scope"], "process" if allowed else "historical")
                if allowed:
                    self.assertEqual(row["missing_required"], ["Process contract", "Security Audit"])
                    self.assertEqual(row["scope_basis"], "historical-paths")
            fetch.blobs["classify_change_scope.py"] = "f"*40
            self.assertIn("classifier_changed", live.routing_evidence(fetch, run, jobs, None, contract)["scope_reasons"])

    def test_historical_shell_security_harness_and_renames(self):
        for workflow in ("4514d064", "49b30bb9", "576bc3b4", "b8ca719f"):
            fetch, run, jobs, contract = self.historical_fixture(workflow)
            scoped = workflow in ("576bc3b4", "b8ca719f")
            def check():
                return live.routing_evidence(fetch, run, jobs, None, contract)
            fetch.files = [dict(status="added", filename=".github/workflows/issue681-check.yml")]
            self.assertEqual(check()["missing_required"], ["Security Audit", "HNSW public harness contract"] if scoped else [])
            fetch.files = [dict(status="modified", filename="scripts/release/gate.py")]
            jobs.append(dict(jobs[0], id=8, name="v0.8 Implementation Surface Contract (ubuntu-latest)",
                             started_at=live.stamp(NOW), conclusion="cancelled"))
            row = check()
            self.assertEqual((row["scope"], row["heavy_started"], row["missing_required"]), ("process", 1, []))
            fetch.files.append(dict(status="removed", filename="README.md"))
            self.assertEqual(check()["scope"], "historical")
            fetch.files = [dict(status="renamed", filename="scripts/release/new.py", previous_filename="crates/a.rs")]
            if scoped:
                self.assertEqual(check()["scope"], "historical")
            else:
                self.assertIn("range_unverified", check()["scope_reasons"])

    def test_required_results_follow_last_attempt_per_name(self):
        fetch, run, jobs, contract = self.routing_fixture()
        run["run_attempt"] = 3
        for job in jobs:
            job["run_attempt"] = 1
        process, gate = jobs[2], jobs[3]
        process["conclusion"] = "failure"
        # Deliberately unordered. Other required jobs only ran on attempt 1.
        jobs[:0] = [dict(gate, id=10, run_attempt=3, conclusion="failure"),
                    dict(process, id=11, run_attempt=2, conclusion="success")]
        for order in (jobs, jobs[::-1]):
            row = live.routing_evidence(fetch, run, order, None, contract)
            self.assertEqual(row["missing_required"], ["CI Success"])

    def test_refresh_old_cached_success_after_partial_rerun(self):
        import hashlib
        fetch, run, jobs, contract = self.routing_fixture()
        run["run_attempt"] = 2
        old = live.collect_routing(fetch, {}, NOW)
        cached = old["runs"]["7"]
        self.assertEqual(cached["missing_required"], [])
        contract["schema"] = "flow-routing-contract-v2"
        cached["contract"] = hashlib.sha256(json.dumps(contract, sort_keys=True).encode()).hexdigest()
        jobs.append(dict(jobs[3], id=12, run_attempt=2, conclusion="failure"))
        row = live.collect_routing(fetch, old, NOW)["runs"]["7"]
        self.assertEqual(row["missing_required"], ["CI Success"])

    def test_same_attempt_requires_unanimous_success_before_deduplication(self):
        fetch, run, jobs, contract = self.historical_fixture("576bc3b4")
        fetch.files = [dict(filename="scripts/release/gate.py", status="modified")]
        run["run_attempt"] = 2
        jobs.extend([dict(jobs[1], id=i, run_attempt=2) for i in (10, 11)])
        for conclusion in ("failure", "cancelled", "skipped", None, "success"):
            jobs[-1]["conclusion"] = conclusion
            for order in (jobs, jobs[::-1]):
                row = live.routing_evidence(fetch, run, order, None, contract)
                self.assertEqual(row["missing_required"], [] if conclusion == "success" else ["CI Success"])

    def test_scope_retry_requires_matching_push_inputs_across_attempts(self):
        fetch, run, jobs, contract = self.historical_fixture("b8ca719f")
        jobs[0].update(started_at=live.stamp(NOW), run_attempt=1)
        jobs.append(dict(jobs[0], id=12, run_attempt=2))
        run["run_attempt"] = 2
        def check():
            return live.routing_evidence(fetch, run, jobs, None, contract)
        surface = dict(jobs[0], name="v0.8 Implementation Surface Contract (ubuntu-latest)", id=13)
        jobs.extend([surface, dict(surface, id=14, run_attempt=2)])
        self.assertEqual(check()["scope"], "historical")
        self.assertEqual(check()["heavy_started"], 1)
        jobs = jobs[:-2]
        jobs[-1]["started_at"] = live.stamp(NOW + timedelta(minutes=1))
        jobs[0]["conclusion"] = "failure"
        self.assertEqual(check()["scope"], "historical")
        jobs[-1]["conclusion"] = "failure"
        self.assertIn("scope_failed", check()["scope_reasons"])
        jobs[-1]["conclusion"] = "success"
        fetch.job_log = lambda job_id: fetch.log if job_id == 12 else fetch.log.replace(b"b"*40, b"c"*40)
        self.assertIn("scope_ambiguous", check()["scope_reasons"])

    def test_historical_requires_log_bound_job_and_complete_comparison(self):
        fetch, run, jobs, contract = self.historical_fixture("576bc3b4")
        fetch.files = [dict(status="modified", filename="scripts/release/gate.py")]
        def reasons():
            return live.routing_evidence(fetch, run, jobs, "b"*40, contract)["scope_reasons"]
        fetch.files *= 300
        self.assertIn("range_unverified", reasons())
        fetch.files = fetch.files[:1]
        jobs[0]["conclusion"] = "failure"
        self.assertIn("scope_failed", reasons())
        jobs[0]["conclusion"] = "success"
        jobs[0]["head_sha"] = "e"*40
        self.assertIn("job_mismatch", reasons())
        jobs[0]["head_sha"] = SHA
        fetch.blobs["classify-change-scope.sh"] = "a"*40
        self.assertIn("shell_changed", reasons())
        fetch.blobs["classify-change-scope.sh"] = contract["historical"][fetch.blobs["ci.yml"]]["shell"]
        fetch.log = b""
        self.assertIn("scope_log_unverified", reasons())
        fetch.log = ("2026-12-16T00:00:00Z   EVENT_NAME: push\n2026-12-16T00:00:00Z   PUSH_BEFORE_SHA: " + "c"*40).encode()
        self.assertIn("before_conflict", reasons())
        self.assertIn("range_unverified", live.routing_evidence(fetch, run, jobs, None, contract)["scope_reasons"])

    def test_surface_contract_is_the_only_product_job_started(self):
        label = "v0.8 Implementation Surface Contract"
        started = "2026-12-16T00:00:00Z"
        for outcome, start, expected in (("success", started, 1), ("cancelled", started, 1),
                                         ("cancelled", None, 0), ("skipped", started, 0)):
            with self.subTest(outcome=outcome, start=start):
                fetch, _, jobs, _ = self.routing_fixture()
                jobs.append(dict(jobs[0], id=5, name="Build (ubuntu-latest)", conclusion="cancelled"))
                jobs.append(dict(jobs[0], id=6, name=label + " (ubuntu-latest)",
                                 conclusion=outcome, started_at=start))
                row = live.collect_routing(fetch, {}, NOW)["runs"]["7"]
                self.assertEqual(row["scope"], "process")
                self.assertEqual(row["jobs"][label], {outcome: 1})
                self.assertEqual(row["started"].get(label, 0), expected)
                self.assertEqual(row["heavy_started"], expected)

    def test_reviewed_pairs_require_actual_range_and_job_contract(self):
        for mode in ("component", "legacy-process"):
            fetch, run, jobs, contract = self.routing_fixture(mode)
            def check():
                return live.routing_evidence(fetch, run, jobs, None, contract)
            fetch.files = [dict(status="modified", filename="scripts/ci/test_check.py")]
            if mode == "component":
                self.assertIn("range_domains_unverified", check()["scope_reasons"])
                fetch.message += ",test:ci"
            jobs.append(dict(jobs[0], name="Build (ubuntu-latest)", started_at="2026-12-16T00:00:00Z"))
            result = check()
            self.assertEqual((result["scope"], result["missing_required"], result["heavy_started"]), ("process", [], 1))
            self.assertEqual(result["before"], "b" * 40)
            jobs[2]["conclusion"] = "failure"
            self.assertEqual(check()["missing_required"], ["Process contract"])
            fetch.files *= 300
            self.assertIn("range_unverified", check()["scope_reasons"])
            fetch.files = [dict(status="renamed", previous_filename="crates/pkg/src/lib.rs", filename="scripts/ci/test_check.py")]
            self.assertIn("range_domains_unverified", check()["scope_reasons"])
            fetch.log = fetch.log.replace(b"false", b"true")
            self.assertIn("selector_execution_unverified", check()["scope_reasons"])
            jobs[0]["run_id"] = 9
            self.assertIn("job_mismatch", check()["scope_reasons"])

    def test_routing_collects_independent_gaps_and_rejects_cross_version_pair(self):
        fetch, run, jobs, contract = self.routing_fixture()
        fetch.blobs["select_verification_domains.py"] = next(
            v["selector"] for v in contract["versions"].values() if v["mode"] == "legacy-process")
        fetch.message = ""
        fetch.log = b""
        fetch.blobs["check_verification_stage.py"] = "e" * 40
        jobs[1]["conclusion"] = "failure"
        reasons = live.routing_evidence(fetch, run, jobs, None, contract)["scope_reasons"]
        self.assertTrue({"selector_changed", "gate_changed", "declaration_missing", "before_missing", "scope_failed"} <= set(reasons))
        fetch.blobs["ci.yml"] = "f" * 40
        del fetch.blobs["select_verification_domains.py"]
        reasons = live.routing_evidence(fetch, run, jobs, None, contract)["scope_reasons"]
        self.assertTrue({"workflow_changed", "selector_unavailable", "declaration_missing", "before_missing"} <= set(reasons))
        run["head_sha"] = None
        self.assertEqual(live.collect_routing(fetch, {}, NOW)["runs"]["7"]["scope_reason"], "after_missing")

    def test_push_before_recovery_bypasses_recent_cache_and_survives_rerun(self):
        fetch, run, jobs, contract = self.routing_fixture()
        log, fetch.log = fetch.log, b""
        first = live.collect_routing(fetch, {}, NOW)
        self.assertIn("before_missing", first["runs"]["7"]["scope_reasons"])
        fetch.events = [dict(type="PushEvent", payload=dict(ref="refs/heads/main", head=SHA, before="b" * 40))]
        fetch.log = log
        second = live.collect_routing(fetch, first, NOW)
        row = second["runs"]["7"]
        self.assertEqual((row["before"], row["after"], row["scope"]), ("b" * 40, SHA, "process"))
        fetch.events = []
        run["run_attempt"] = 2
        fetch.log = b""
        retried = live.collect_routing(fetch, second, NOW)["runs"]["7"]
        self.assertEqual(retried["before"], "b" * 40)
        self.assertEqual(retried["scope"], "unknown")
        fetch.log = log
        run["run_attempt"] = 1
        refreshed = live.collect_routing(fetch, first, NOW + timedelta(hours=7))["runs"]["7"]
        self.assertEqual(refreshed["scope"], "process")
        self.assertIn("before_conflict", live.routing_evidence(fetch, run, jobs, "c"*40, contract)["scope_reasons"])

    def test_merge_tip_security_contract_and_duplicate_log_fields(self):
        fetch, run, jobs, contract = self.routing_fixture("legacy-process")
        tip = "d" * 40
        fetch.message = "Verification-Domains: ci,security"
        fetch.files = [dict(status="modified", filename=".github/workflows/ci.yml")]
        class Merge:
            job_log = fetch.job_log
            def __call__(self, path):
                if path == "commits/" + SHA:
                    return dict(sha=SHA, parents=[dict(sha="a"*40), dict(sha=tip)], commit=dict(message="Merge"))
                if path == "commits/" + tip:
                    return dict(sha=tip, commit=dict(message=fetch.message))
                return fetch(path)
        result = live.routing_evidence(Merge(), run, jobs, None, contract)
        self.assertEqual(result["missing_required"], ["Security Audit"])
        fetch.log *= 2
        result = live.routing_evidence(Merge(), run, jobs, None, contract)
        self.assertIn("before_missing", result["scope_reasons"])
        self.assertIn("selector_execution_unverified", result["scope_reasons"])

    def test_event_precedes_run_and_does_not_substitute_for_selector(self):
        fetch, run, jobs, contract = self.routing_fixture()
        fetch.runs = []
        fetch.events = [dict(type="PushEvent", payload=dict(ref="refs/heads/main", head=SHA, before="b"*40))]
        old = live.collect_routing(fetch, {}, NOW)
        fetch.runs, fetch.events, fetch.log = [run], [], b""
        row = live.collect_routing(fetch, old, NOW)["runs"]["7"]
        self.assertEqual(row["before"], "b"*40)
        self.assertEqual(row["scope"], "unknown")
        self.assertNotIn("before_missing", row["scope_reasons"])

    def test_owner_collection_requires_bound_ci_snapshot(self):
        result = live.collect_owners(None, {}, NOW, lambda _: b"", {})
        self.assertFalse(result["complete"])
        self.assertEqual(result["runs"], {})

    def test_bootstrap_does_not_cross_source_revisions(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cohorts = {"schema": "flow-slices-v1", "runs": {"7": {"id": 7, "sha": SHA, "attempt": 1,
                       "facts": {"minutes": 4, "wait": []}}}}
            legacy = {"runs": [{"id": 7, "sha": "b" * 40, "attempts": 1, "job_minutes": 9}]}
            (root / "slice-context.json").write_text(json.dumps(cohorts), encoding="utf-8")
            (root / "improvement.json").write_text(json.dumps(legacy), encoding="utf-8")
            facts = live.bootstrap("ci", root)["data"]["runs"]["7"]["facts"]
            self.assertNotIn("job_minutes", facts)
            legacy["runs"][0]["sha"] = SHA
            (root / "improvement.json").write_text(json.dumps(legacy), encoding="utf-8")
            self.assertEqual(live.bootstrap("ci", root)["data"]["runs"]["7"]["facts"]["job_minutes"], 9)

    def test_deploy_never_collects_and_data_workflow_never_deploys(self):
        deploy = Path(".github/workflows/deploy.yml").read_text(encoding="utf-8")
        collect = Path(".github/workflows/flow-live-data.yml").read_text(encoding="utf-8")
        self.assertNotIn("schedule:", deploy)
        self.assertNotIn("flow_live_collect.py", deploy)
        self.assertNotIn("deploy-pages", collect)
        self.assertIn("\x24{{ fromJSON(needs.plan.outputs.matrix) }}", collect)
        self.assertIn("\x24{{ steps.plan.outputs.matrix }}", collect)
        for line in collect.splitlines():
            self.assertEqual(line.count("\x24{{"), line.count("}}"), line)


if __name__ == "__main__":
    unittest.main()
