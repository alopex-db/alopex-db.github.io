"""Install or remove a user LaunchAgent for the pinned flow collector on macOS."""
import argparse
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile
import time
import uuid

LABEL = "com.alopex-db.flow-collector"
REMOTE = "https://github.com/alopex-db/alopex-db.github.io.git"


def agent(label, arguments, home, path, stdout, stderr):
    return {"Label": label, "ProgramArguments": list(map(str, arguments)),
            "EnvironmentVariables": {"HOME": str(home), "PATH": path},
            "RunAtLoad": True, "StandardOutPath": str(stdout), "StandardErrorPath": str(stderr)}


def command(args, **kwargs):
    result = subprocess.run(list(map(str, args)), stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, **kwargs)
    if result.returncode:
        raise RuntimeError("Command failed: " + str(args[0]) + " (exit " + str(result.returncode) + ")")
    return result.stdout.decode("utf-8", errors="replace").strip()


def verified_release(base, sha, git):
    if not re.fullmatch(r"[a-f0-9]{40}", sha or ""):
        raise ValueError("A merged 40-character commit SHA is required")
    release = base / "releases" / sha
    if not release.exists():
        release.parent.mkdir(parents=True, exist_ok=True)
        command([git, "init", "--quiet", release])
        command([git, "-C", release, "remote", "add", "origin", REMOTE])
        command([git, "-C", release, "fetch", "--quiet", "--depth=1", "origin", sha],
                env={**os.environ, "GIT_TERMINAL_PROMPT": "0"})
        command([git, "-C", release, "sparse-checkout", "set", "--no-cone", "/scripts/"])
        command([git, "-C", release, "checkout", "--quiet", "--detach", "FETCH_HEAD"])
    if command([git, "-C", release, "rev-parse", "HEAD"]) != sha:
        raise RuntimeError("Release commit does not match")
    if command([git, "-C", release, "status", "--porcelain"]):
        raise RuntimeError("Release has local changes")
    return release


def probe(domain, launchctl, arguments, home, path):
    label = LABEL + ".probe." + uuid.uuid4().hex
    with tempfile.TemporaryDirectory(prefix="alopex-flow-probe-") as temp:
        temp = Path(temp)
        definition, output = temp / "probe.plist", temp / "stdout"
        with definition.open("wb") as out:
            plistlib.dump(agent(label, arguments, home, path, output, temp / "stderr"), out)
        command([launchctl, "bootstrap", domain, definition])
        try:
            deadline = time.monotonic() + 180
            while time.monotonic() < deadline:
                if output.exists():
                    try:
                        result = json.loads(output.read_text(encoding="utf-8"))
                    except (ValueError, OSError):
                        result = {}
                    if "authenticated_and_repo_push" in result:
                        return result["authenticated_and_repo_push"] is True
                time.sleep(1)
            raise RuntimeError("LaunchAgent GitHub permission check timed out")
        finally:
            command([launchctl, "bootout", domain + "/" + label])


def owned(definition, base):
    if definition.get("Label") != LABEL:
        return False
    args = definition.get("ProgramArguments") or []
    if len(args) < 2:
        return False
    script = Path(args[1])
    try:
        script.relative_to(base / "releases")
    except ValueError:
        return False
    return script.name == "flow_local_runner.py"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--commit")
    parser.add_argument("--uninstall", action="store_true")
    args = parser.parse_args()
    if sys.platform != "darwin":
        parser.error("This installer requires macOS")
    home = Path.home()
    base = home / "Library/Application Support/AlopexFlow"
    definition = home / "Library/LaunchAgents" / (LABEL + ".plist")
    domain = "gui/" + str(os.getuid())
    launchctl = "/bin/launchctl"
    try:
        if args.uninstall:
            if not definition.exists():
                print("LaunchAgent not installed")
                return 0
            with definition.open("rb") as source:
                if not owned(plistlib.load(source), base):
                    raise RuntimeError("LaunchAgent ownership could not be verified")
            loaded = subprocess.run([launchctl, "print", domain + "/" + LABEL],
                                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if loaded.returncode == 0:
                command([launchctl, "bootout", domain + "/" + LABEL])
            definition.unlink()
            print("LaunchAgent removed. State and logs retained.")
            return 0
        if not re.fullmatch(r"[a-f0-9]{40}", args.commit or ""):
            parser.error("--commit must be a merged 40-character commit SHA")
        if definition.exists():
            raise RuntimeError("LaunchAgent already exists. Uninstall it before upgrading.")
        found = subprocess.run([launchctl, "print", domain + "/" + LABEL],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if found.returncode == 0:
            raise RuntimeError("LaunchAgent is already loaded")
        git, gh = shutil.which("git"), shutil.which("gh")
        if not git or not gh:
            raise RuntimeError("Git and the existing signed-in gh CLI are required")
        path = os.pathsep.join(dict.fromkeys([str(Path(gh).parent), str(Path(sys.executable).parent),
                                              "/usr/bin", "/bin", "/usr/sbin", "/sbin"]))
        release = verified_release(base, args.commit, git)
        runner = release / "scripts/flow_local_runner.py"
        common = [sys.executable, runner, "--gh", gh, "--gh-cwd", home, "--state-dir", base / "state"]
        if not probe(domain, launchctl, common + ["--check-auth"], home, path):
            print("GitHub access is unavailable. The collector will retry with backoff. "
                  "Actions remains the fallback.", file=sys.stderr)
        logs = home / "Library/Logs/AlopexFlow"
        logs.mkdir(parents=True, exist_ok=True)
        definition.parent.mkdir(parents=True, exist_ok=True)
        value = agent(LABEL, common + ["--publish"], home, path, logs / "collector.log", logs / "error.log")
        value["StartInterval"] = 300
        with definition.open("xb") as out:
            plistlib.dump(value, out)
        try:
            command([launchctl, "bootstrap", domain, definition])
        except RuntimeError:
            definition.unlink()
            raise
        print("LaunchAgent installed. Logs: " + str(logs))
        return 0
    except (RuntimeError, OSError, ValueError, plistlib.InvalidFileException) as exc:
        print(str(exc), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
