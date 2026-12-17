from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

from scripts import flow_linux_install as linux


class LinuxInstallTests(unittest.TestCase):
    def test_pinned_user_units_and_no_overwrite(self):
        sha = "a" * 40
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            calls = []

            def command(*args):
                calls.append(args)
                return sha if args[-1] == "HEAD" else ""

            with patch.object(linux.Path, "home", return_value=home), \
                    patch.object(linux.shutil, "which", return_value=sys.executable), \
                    patch.object(linux, "command", side_effect=command):
                result = linux.install(sha, sys.executable)
                self.assertEqual(result["state"], "enabled")
                with self.assertRaises(ValueError):
                    linux.install(sha, sys.executable)
            units = home / ".config/systemd/user"
            self.assertIn("OnUnitInactiveSec=5min", (units / (linux.UNIT + ".timer")).read_text())
            service = (units / (linux.UNIT + ".service")).read_text()
            self.assertIn("--publish", service)
            self.assertNotIn("wsl", service.lower())
            self.assertTrue(any("--check-auth" in args for args in calls))

    def test_requires_full_commit(self):
        with self.assertRaises(ValueError):
            linux.install("main", "gh")

    def test_unit_escaping(self):
        self.assertEqual(linux.unit_quote("/home/a%/b"), '"/home/a%%/b"')
