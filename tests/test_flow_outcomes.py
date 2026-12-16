import json
import unittest
from pathlib import Path

from scripts import flow_outcomes as flow


class OutcomeTests(unittest.TestCase):
    def test_exact_source_and_complete_jobs_are_required(self):
        run = {"id": 1, "run_attempt": 1, "head_sha": "abc", "event": "push",
               "status": "completed", "conclusion": "success"}

        def fetch(path):
            if "jobs?" in path:
                return {"total_count": 2, "jobs": [{"name": "CI Success"}]}
            return run

        with self.assertRaisesRegex(ValueError, "Incomplete"):
            flow.read_run(fetch, 1, 1, "abc", "push")
        with self.assertRaisesRegex(ValueError, "identity"):
            flow.read_run(fetch, 1, 1, "other", "push")
        with self.assertRaisesRegex(ValueError, "identity"):
            flow.read_run(fetch, 1, 1, "abc", "pull_request")

    def test_public_fields_and_job_minutes(self):
        def fetch(path):
            if "jobs?" in path:
                return {"total_count": 2, "jobs": [
                    {"name": "CI Success", "conclusion": "success",
                     "started_at": "2026-01-01T00:00:00Z", "completed_at": "2026-01-01T00:01:00Z",
                     "steps": [{"private": "never stored"}]},
                    {"name": "arbitrary private name", "conclusion": "skipped"}]}
            return {"id": 1, "run_attempt": 1, "head_sha": "abc", "event": "push",
                    "status": "completed", "conclusion": "success"}
        result = flow.read_run(fetch, 1, 1, "abc", "push")
        self.assertEqual(result["job_minutes"], 1)
        self.assertEqual(len(result["jobs"]), 1)
        self.assertNotIn("private", json.dumps(result))
        self.assertIsNone(flow.public_job({"name": "Build (untrusted value)"}))

    def test_missing_times_and_retries_do_not_become_zero(self):
        self.assertIsNone(flow.elapsed_minutes({"attempt": 2, "created_at": "2026-01-01T00:00:00Z"}))
        self.assertIsNone(flow.elapsed_minutes({"attempt": 1, "jobs": []}))
        self.assertEqual(flow._product_jobs(None), flow._badge("unknown"))

    def test_seed_reproduces_reviewed_cases(self):
        path = Path(flow.__file__).with_name("flow-outcomes-seed.json")
        data = json.loads(path.read_text(encoding="utf-8"))
        self.assertFalse(data["unavailable"])
        runs = data["runs"]
        candidate = {j["name"]: j["conclusion"] for j in runs["965-candidate"]["jobs"]}
        self.assertTrue(all(candidate.get(name) == "success" for name in flow.MOVED))
        self.assertEqual(runs["1014-initial-advisory"]["conclusion"], "cancelled")
        self.assertEqual(flow._state(runs["1014-guard-advisory"], ("measure in read-only job",)), "skipped")
        rendered = "\n".join(flow.render_outcomes(data))
        self.assertIn("Packaged test input differs", rendered)
        self.assertIn("7764656084", rendered)
        self.assertIn("5/5", rendered)
        self.assertIn("2659e812", rendered)
        self.assertIn("−54.3%", rendered)
        self.assertIn("−44.2%", rendered)
        self.assertIn("flow-outcome-missing", rendered)
        self.assertIn("2026-12-16 · UTC", rendered)

    def test_missing_run_is_unknown_and_no_unverified_saving(self):
        rendered = "\n".join(flow.render_outcomes(None))
        self.assertIn("Unknown", rendered)
        self.assertNotIn("5/5", rendered)
        self.assertEqual(flow.pr_series({"recent": ["missing"], "runs": {}}), [])

    def test_collection_keeps_previous_evidence_on_api_failure(self):
        path = Path(flow.__file__).with_name("flow-outcomes-seed.json")
        previous = json.loads(path.read_text(encoding="utf-8"))

        def unavailable(_):
            raise OSError("network unavailable")

        result = flow.collect_outcomes(unavailable, previous)
        self.assertEqual(result["runs"]["965-candidate"], previous["runs"]["965-candidate"])
        self.assertEqual(result["recent"], previous["recent"])
        self.assertIn("recent-pr-runs", result["unavailable"])
        self.assertEqual(result["tracked"], previous["tracked"])

    def test_tracked_pr_requires_exact_head_and_event(self):
        sha = "a" * 40

        def fetch(path):
            if path == "pulls/1020":
                return {"head": {"sha": sha}}
            if "/jobs?" in path:
                return {"total_count": 3, "jobs": [
                    {"name": "Change scope", "conclusion": "success", "head_sha": sha},
                    {"name": "Process contract", "conclusion": "success", "head_sha": sha},
                    {"name": "Clippy", "conclusion": "skipped", "head_sha": sha}]}
            return {"workflow_runs": [
                {"id": 1, "name": "CI", "head_sha": sha, "event": "pull_request",
                 "status": "queued", "run_attempt": 1},
                {"id": 2, "name": "Release Process Contract", "head_sha": "b" * 40,
                 "event": "pull_request", "status": "completed", "conclusion": "success"},
                {"id": 3, "name": "Release Process Contract", "head_sha": sha,
                 "event": "push", "status": "completed", "conclusion": "success"}]}

        tracked = flow.read_tracked_pr(fetch, 1020)
        self.assertEqual(set(tracked["workflows"]), {"CI"})
        self.assertEqual(tracked["workflows"]["CI"]["status"], "queued")
        self.assertEqual(tracked["workflows"]["CI"]["job_groups"]["Product checks"], "skipped")
        self.assertEqual(tracked["workflows"]["CI"]["job_groups"]["Process contract"], "success")
        with self.assertRaises(ValueError):
            flow.read_tracked_pr(lambda _: {"head": {"sha": "bad"}}, 1020)


if __name__ == "__main__":
    unittest.main()
