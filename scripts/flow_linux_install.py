"""Install a pinned, per-user Linux collector with a systemd user timer."""
import argparse
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys

REMOTE = "https://github.com/alopex-db/alopex-db.github.io.git"
UNIT = "alopex-flow-collector"


def command(*args):
    return subprocess.run(args, check=True, text=True, stdout=subprocess.PIPE).stdout.strip()


def unit_quote(path):
    # systemd expands percent specifiers even inside quoted arguments.
    return '"' + str(path).replace("\\", "\\\\").replace('"', '\\"').replace("%", "%%") + '"'


def install(commit, gh):
    if not re.fullmatch(r"[a-f0-9]{40}", commit):
        raise ValueError("A full commit SHA is required")
    resolved_gh = shutil.which(gh) or gh
    gh = Path(resolved_gh).expanduser().resolve(strict=True)
    home = Path.home()
    base = home / ".local/share/alopex-flow-collector"
    source = base / "source"
    units = home / ".config/systemd/user"
    service, timer = (units / (UNIT + suffix) for suffix in (".service", ".timer"))
    if base.exists() or service.exists() or timer.exists():
        raise ValueError("Collector files already exist; inspect them before upgrading")
    if not shutil.which("systemctl") or not shutil.which("git"):
        raise ValueError("systemctl and git are required")
    command("systemctl", "--user", "show", "--property=Version")
    base.mkdir(mode=0o700, parents=True)
    command("git", "clone", "--no-checkout", "--single-branch", "--branch", "main", REMOTE, str(source))
    command("git", "-C", str(source), "checkout", "--detach", commit)
    if command("git", "-C", str(source), "rev-parse", "HEAD") != commit:
        raise ValueError("Checkout does not match the requested commit")
    runner = source / "scripts/flow_local_runner.py"
    command(sys.executable, str(runner), "--gh", str(gh), "--check-auth")
    units.mkdir(parents=True, exist_ok=True)
    args = [sys.executable, runner, "--gh", gh, "--state-dir", base / "state", "--publish"]
    service.write_text(
        "[Unit]\nDescription=Alopex development flow collector\n\n"
        "[Service]\nType=oneshot\nUMask=0077\nNoNewPrivileges=true\n"
        "Environment=PYTHONDONTWRITEBYTECODE=1\nTimeoutStartSec=2h\n"
        "ExecStart=" + " ".join(map(unit_quote, args)) + "\n", encoding="utf-8")
    timer.write_text(
        "[Unit]\nDescription=Check Alopex development flow streams\n\n"
        "[Timer]\nOnActiveSec=1min\nOnUnitInactiveSec=5min\n"
        "Unit=" + UNIT + ".service\n\n[Install]\nWantedBy=timers.target\n", encoding="utf-8")
    command("systemctl", "--user", "daemon-reload")
    command("systemctl", "--user", "enable", "--now", UNIT + ".timer")
    return {"timer": UNIT + ".timer", "commit": commit, "state": "enabled"}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--commit", required=True)
    parser.add_argument("--gh", default="gh")
    args = parser.parse_args()
    try:
        print(json.dumps(install(args.commit, args.gh)))
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        print("Installation stopped: " + type(exc).__name__, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
