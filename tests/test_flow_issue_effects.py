from datetime import datetime, timezone
import unittest
from unittest.mock import patch

from scripts import flow_live_collect as live


class InterventionIssueTests(unittest.TestCase):
    def test_targets_remain_separate_and_unimplemented_issues_are_listed(self):
        events = [{"number": 12, "merged": "2026-12-01T00:00:00Z", "references": [965, 1014], "suggested_targets": []}]
        def fetch(path):
            if "/timeline" in path:
                return []
            if path.startswith("issues?"):
                return [{"number": n, "title": f"Issue {n}"} for n in (965, 1014, 105, 76)] + [{"number": 12, "pull_request": {}}]
            number = int(path.split("/")[-1])
            return {"number": number, "title": f"Issue {number}", "body": "Goal"}

        with patch.object(live.measure, "collect_interventions", return_value=events):
            result = live.collect_interventions(fetch, {}, datetime.now(timezone.utc))
        self.assertEqual(result["events"][0]["issue_targets"],
                         {"965": ["effort"], "1014": ["routing"]})
        self.assertEqual({i["number"] for i in result["tracked_issues"]}, {76, 105, 965, 1014})


if __name__ == "__main__":
    unittest.main()
