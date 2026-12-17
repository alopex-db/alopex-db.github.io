from pathlib import Path
import tempfile
import unittest

from scripts.flow_asset_version import asset_version


class FlowAssetVersionTests(unittest.TestCase):
    def test_content_changes_invalidate_dashboard_assets(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            template = root / "docs/overrides/flow-dashboard.html"
            asset = root / "docs/assets/javascripts/flow-live.js"
            template.parent.mkdir(parents=True)
            asset.parent.mkdir(parents=True)
            template.write_text("{{ 'assets/javascripts/flow-live.js' | url }}", encoding="utf-8")
            asset.write_text("first", encoding="utf-8")
            initial = asset_version(root)
            self.assertEqual(initial, asset_version(root))
            asset.write_text("second", encoding="utf-8")
            self.assertNotEqual(initial, asset_version(root))

    def test_missing_assets_fail_the_build(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            template = root / "docs/overrides/flow-dashboard.html"
            template.parent.mkdir(parents=True)
            template.write_text("{{ 'assets/javascripts/missing.js' | url }}", encoding="utf-8")
            with self.assertRaises(FileNotFoundError):
                asset_version(root)


if __name__ == "__main__":
    unittest.main()
