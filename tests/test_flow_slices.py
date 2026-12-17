import json
from pathlib import Path
import unittest

from scripts import development_flow, flow_slices as slices, flow_slices_view as view


class CohortTests(unittest.TestCase):
    def test_roadmap_milestones_are_not_release_versions(self):
        self.assertEqual(slices.version({"title": "v0.8.18"}), "0.8.18")
        self.assertEqual(slices.version({"title": "v1.0.0-rc.1"}), "1.0.0-rc.1")
        self.assertIsNone(slices.version({"title": "v1.6-Cluster-Integration"}))
        self.assertIsNone(slices.version({"title": "v1.0-SQL"}))
        self.assertIsNone(slices.version({"title": "v2.0"}))

    def test_real_snapshot_preserves_target_and_link_evidence(self):
        data = development_flow.load_slices(Path("missing-flow-data"))
        self.assertEqual(data["issues"]["500"]["version"], "0.9.0")
        self.assertEqual(data["issues"]["690"]["version"], "0.8.18")
        self.assertEqual(data["prs"]["547"]["version"], "0.9.0")
        self.assertIn({"number": 546, "kind": "tracker"}, data["prs"]["547"]["links"])
        self.assertEqual(set(data["issues"]["820"]["labels"]),
                         {"bug", "registry:snapshot", "registry:priority-high"})
        self.assertTrue(data["gates"][0]["verified"])
        self.assertFalse(any("-Cluster-Integration" in (r.get("version") or "")
                             for r in data["issues"].values()))
        self.assertEqual(data["prs"]["547"]["review"]["state"], "unrequested")

    def test_attribution_does_not_inherit_ordinary_references(self):
        issues = {"1": {"version": "0.8.18", "labels": ["bug", "area"]},
                  "2": {"version": "0.9.0", "labels": ["bug"]}}
        self.assertEqual(slices.attribution({"body": "Related: #1"}, issues)["version_status"], "unknown")
        tracked = slices.attribution({"body": "Ported. Tracker: #2", "milestone": None}, issues)
        self.assertEqual(tracked["version"], "0.9.0")
        conflict = slices.attribution({"body": "Tracker: #2", "milestone": {"title": "v0.8.18"}}, issues)
        self.assertEqual(conflict["version_status"], "conflict")
        self.assertIsNone(conflict["version"])
        both = slices.attribution({"body": "Closes #1\nTracker: #2"}, issues)
        self.assertEqual(both["issue_labels"], ["area", "bug"])
        self.assertEqual(slices.attribution({"body": "Tracker: #3"}, issues)["link_status"], "partial")

    def test_inventory_cap_is_incomplete(self):
        rows, full = slices.pages(lambda _: [{"number": 1}] * 100, "issues")
        self.assertFalse(full)
        self.assertEqual(len(rows), slices.LIMIT * 100)

    def test_review_requires_human_and_active_request(self):
        pr = {"number": 1, "user": {"login": "author"}, "requested_reviewers": [{"login": "reviewer"}]}
        reviews = [{"submitted_at": "2026-12-01", "state": "APPROVED", "user": {"login": "author", "type": "User"}},
                   {"submitted_at": "2026-12-02", "state": "APPROVED", "user": {"login": "bot", "type": "Bot"}}]
        events = [{"event": "review_requested", "requested_reviewer": {"login": "reviewer"}, "created_at": "2026-12-03"}]
        def fetch(path):
            return events if "timeline" in path else reviews
        self.assertEqual(slices.review_state(pr, fetch), {"state": "requested_first", "requested_at": "2026-12-03"})
        reviews.append({"submitted_at": "2026-12-02", "state": "CHANGES_REQUESTED",
                        "user": {"login": "reviewer", "type": "User"}})
        self.assertEqual(slices.review_state(pr, fetch)["state"], "requested_again")
        pr["requested_reviewers"] = []
        self.assertEqual(slices.review_state(pr, fetch)["state"], "changes_requested")
        self.assertEqual(slices.review_state({**pr, "draft": True}, fetch)["state"], "draft")
        self.assertEqual(slices.review_state(pr, lambda _: (_ for _ in ()).throw(OSError()))["state"], "unknown")

    def test_gate_requires_current_tracker_evidence(self):
        config = json.loads(Path("scripts/flow-release-gates.json").read_text(encoding="utf-8"))
        entry = config["gates"][0]
        def fetch(path):
            return {"number": int(path.split("/")[-1]), "milestone": {"title": "v0.8.18"},
                    "body": "必須完了ゲート " + " ".join(f"#{n}" for n in entry["required"])}
        self.assertTrue(slices.release_gates(fetch, {})[0]["verified"])
        self.assertFalse(slices.release_gates(lambda _: {"body": "related"}, {})[0]["verified"])

    def test_script_payload_and_unknown_states_are_safe(self):
        data = {"schema": slices.SCHEMA, "observed_at": "2026-12-17", "issues": {},
                "prs": {"1": {"number": 1, "state": "open", "version": "</script><img>"}},
                "runs": {}, "complete": {"prs": True}}
        self.assertNotIn("</script><img>", view.render(data))
        self.assertIn("&lt;/script&gt;&lt;img&gt;", view.work_queue(data))


if __name__ == "__main__":
    unittest.main()
