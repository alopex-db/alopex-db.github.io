"""Reject known narrative copy in all dashboard rendering sources, including disclosures."""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

class DashboardTextTests(unittest.TestCase):
    def test_no_background_copy_in_renderers(self):
        patterns = (r"私は.{0,40}一人で開発", r"エージェントに作業を指示し",
                    r"I develop .{0,60} on my own", r"I direct the agents", r"提供元は.{0,20}計測元")
        files = list((ROOT / "docs/assets/javascripts").glob("*.js"))
        files += list((ROOT / "docs/overrides").glob("*.html"))
        for path in files:
            with self.subTest(path=path.name):
                text = path.read_text(encoding="utf8")
                for pattern in patterns:
                    self.assertIsNone(re.search(pattern, text, re.I), pattern)
