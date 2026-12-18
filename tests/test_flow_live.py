from datetime import datetime, timezone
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
        previous = {"schema": live.SCHEMA, "stream": "ci", "status": "ok",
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
        self.assertEqual(result["current"]["artifact_bytes"], 20)
        self.assertFalse(result["artifact_complete"])
        self.assertEqual(result["by_run"], {})

    def test_routing_contract_requires_exact_workflow_and_validated_domains(self):
        contract = {"workflow_blob": "c" * 40, "selector_blob": "e" * 40, "process_domains": ["ci"],
                    "process_required": ["Change scope", "Process contract", "CI Success"],
                    "heavy_jobs": ["Build"]}
        jobs = [{"name": name, "run_id": 7, "head_sha": SHA, "conclusion": "success",
                 "started_at": "2026-12-16T00:00:00Z"} for name in
                ("Change scope", "Process contract", "CI Success", "Build (ubuntu-latest)")]
        def fetch(path):
            if path.startswith("contents/scripts/"):
                return {"sha": "e" * 40}
            if path.startswith("contents/"):
                return {"sha": "c" * 40}
            return {"sha": SHA, "parents": [], "commit": {"message": "Fix\n\nVerification-Domains: ci"}}
        result = live.routing_evidence(fetch, {"id": 7, "head_sha": SHA}, jobs, "b" * 40, contract)
        self.assertEqual(result["scope"], "process")
        self.assertEqual(result["missing_required"], [])
        self.assertEqual(result["heavy_started"], 1)
        self.assertEqual(live.routing_evidence(fetch, {"id": 7, "head_sha": SHA}, jobs, None, contract)["scope"], "process")
        self.assertEqual(live.routing_evidence(fetch, {"id": 7, "head_sha": SHA}, jobs[1:], None, contract), {"scope_reason": "scope_failed"})
        contract["selector_blob"] = "f" * 40
        self.assertEqual(live.routing_evidence(fetch, {"id": 7, "head_sha": SHA}, jobs, None, contract), {"scope_reason": "selector_changed"})
        contract["selector_blob"] = "e" * 40
        contract["workflow_blob"] = "d" * 40
        self.assertEqual(live.routing_evidence(fetch, {"id": 7, "head_sha": SHA}, jobs, "b" * 40, contract), {"scope_reason": "workflow_changed"})

    def test_routing_rechecks_on_contract_change_and_retains_push_before(self):
        contract = json.loads(Path("scripts/flow-routing-contract.json").read_text(encoding="utf-8"))
        old = {"runs": {"7": {"sha": SHA, "attempt": 1, "before": "b" * 40,
                              "complete": True, "scope_basis": "unknown", "checked_at": live.stamp(NOW)}}}
        def fetch(path):
            if path.startswith("events?"):
                return []
            if path.startswith("actions/workflows/"):
                return {"workflow_runs": [{"id": 7, "head_sha": SHA, "run_attempt": 1,
                                           "event": "push", "status": "completed"}]}
            if path.startswith("actions/runs/"):
                return {"jobs": [{"name": "Change scope", "run_id": 7, "head_sha": SHA,
                                  "conclusion": "success"}]}
            if path.startswith("contents/scripts/"):
                return {"sha": contract["selector_blob"]}
            if path.startswith("contents/"):
                return {"sha": contract["workflow_blob"]}
            return {"sha": SHA, "parents": [], "commit": {"message": "Fix\n\nVerification-Domains: ci"}}
        result = live.collect_routing(fetch, old, NOW)["runs"]["7"]
        self.assertEqual(result["scope"], "process")
        self.assertEqual(result["before"], "b" * 40)
        self.assertEqual(result["scope_basis"], "validated-workflow-domains")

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
