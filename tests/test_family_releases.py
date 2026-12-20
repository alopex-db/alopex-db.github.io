import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("releases", Path(__file__).resolve().parents[1] / "scripts" / "render_family_releases.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class ReleaseRenderingTest(unittest.TestCase):
    def test_release_notes_are_static_escaped_and_linked(self):
        entry = {"tag_name": "v1/2", "name": "<name>", "published_at": "2026-12-20T00:00:00Z", "body": "<script>alert(1)</script>"}
        result = module.render([("Alopex DB", "alopex", [entry])])
        self.assertIn("v1%2F2", result)
        self.assertIn("2026-12-20", result)
        self.assertIn("&lt;script&gt;", result)
        self.assertNotIn("<script>", result)

    def test_fetch_failure_does_not_write_page(self):
        with patch.object(module, "urlopen", side_effect=OSError("offline")):
            with self.assertRaises(OSError):
                module.releases("alopex")

if __name__ == "__main__":
    unittest.main()
