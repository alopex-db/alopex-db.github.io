"""Opt-in local measurements. Only the resulting allowlisted JSON is public.

No cleanup is performed. Profile and signature commands execute only the
explicit commands supplied by the operator.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess
import time
from datetime import datetime, timezone
import uuid

try:
    from .flow_measurements import LOCAL_SCHEMA, valid_sha, public_local_record
except ImportError:
    from flow_measurements import LOCAL_SCHEMA, valid_sha, public_local_record


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def write_json(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def source_sha(repo):
    def git(*args):
        return subprocess.run(["git", "-C", str(repo), *args], check=True,
                              stdout=subprocess.PIPE, text=True).stdout.strip()
    sha = git("rev-parse", "HEAD")
    if not valid_sha(sha) or git("status", "--porcelain", "--untracked-files=normal"):
        raise ValueError("Measurement requires a clean, committed source tree")
    return sha


def safe_path(root, relative):
    root = Path(root).resolve()
    relative = Path(relative)
    if relative.is_absolute() or ".." in relative.parts:
        raise ValueError("Expected a relative path within the measurement root")
    path = root / relative
    if path.resolve() != path or not path.is_relative_to(root):
        raise ValueError("Symlink or path outside measurement root")
    return path


def tree_bytes(path):
    path = Path(path)
    if path.is_symlink():
        raise ValueError("Symlink root")
    if not path.exists():
        return 0
    if path.is_file():
        return path.stat().st_size
    total = 0
    for directory, dirs, files in os.walk(path, followlinks=False):
        base = Path(directory)
        dirs[:] = [d for d in dirs if not (base / d).is_symlink()]
        for name in files:
            item = base / name
            if not item.is_symlink():
                total += item.stat().st_size
    return total


def receipt(kind, sha):
    return {"schema": LOCAL_SCHEMA, "kind": kind, "source_sha": sha,
            "recorded_at": datetime.now(timezone.utc).isoformat()}


def command_args(value):
    if not isinstance(value, list) or not value or not all(isinstance(x, str) and x for x in value):
        raise ValueError("A nonempty command argument list is required")
    return value


def run_command(command, repo, env, log):
    started = time.monotonic()
    with Path(log).open("wb") as output:
        result = subprocess.run(command_args(command), cwd=repo, env=env, stdout=output,
                                stderr=subprocess.STDOUT, check=False)
    return round((time.monotonic() - started) * 1000, 3), result.returncode


def profile(repo, scratch, plan):
    sha = source_sha(repo)
    scratch = Path(scratch).resolve()
    repo = Path(repo).resolve()
    if scratch == repo or scratch.is_relative_to(repo):
        raise ValueError("Scratch must be outside the source tree")
    scratch.mkdir(parents=True, exist_ok=True)
    session = scratch / ("flow-" + uuid.uuid4().hex)
    session.mkdir()
    binary = plan.get("binary")
    if not isinstance(binary, str) or not binary:
        raise ValueError("A target-relative binary path is required")
    runs = []
    for trial in (1, 2, 3):
        # Alternate ordering to reduce time-dependent bias.
        order = ("baseline", "candidate") if trial % 2 else ("candidate", "baseline")
        for variant in order:
            spec = plan[variant]
            target = session / f"{variant}-{trial}"
            target.mkdir()
            env = dict(os.environ, CARGO_TARGET_DIR=str(target))
            for mode in ("cold", "warm"):
                wall, code = run_command(spec["command"], repo, env, session / f"{variant}-{trial}-{mode}.log")
                binary_path = safe_path(target, binary)
                if code or not binary_path.is_file():
                    raise ValueError("Profile command failed or binary was absent; inspect private logs")
                diagnostic = spec.get("diagnostic")
                debug_ok = False
                if diagnostic:
                    _, code = run_command(diagnostic, repo, env, session / f"{variant}-{trial}-{mode}-diagnostic.log")
                    debug_ok = code == 0
                incremental = sum(tree_bytes(p) for p in target.glob("*/incremental") if not p.is_symlink())
                runs.append({"variant": variant, "mode": mode, "trial": trial, "wall_ms": wall,
                             "target_bytes": tree_bytes(target), "binary_bytes": tree_bytes(binary_path),
                             "incremental_bytes": incremental, "debug_ok": debug_ok, "success": True})
                if source_sha(repo) != sha:
                    raise ValueError("Source changed during measurement")
    result = receipt("profile", sha)
    result.update(experiment=digest({"plan": plan, "os": platform.system(), "machine": platform.machine()}),
                  runs=runs)
    return public_local_record(result)


def inventory(repo, root, manifest, scope, cycle, phase):
    sha = source_sha(repo)
    root = Path(root).resolve()
    entries = read_json(manifest)
    if not isinstance(entries, list):
        raise ValueError("Inventory manifest must be a list")
    paths = []
    managed = active = unknown = unknown_count = 0
    for entry in entries:
        path = safe_path(root, entry["path"])
        if path == root or any(path == old or path.is_relative_to(old) or old.is_relative_to(path) for old in paths):
            raise ValueError("Overlapping inventory entries")
        paths.append(path)
        size = tree_bytes(path)
        # An owner and reconstructibility must be explicitly established.
        if not entry.get("owner") or entry.get("reconstructible") is not True or not isinstance(entry.get("active"), bool):
            unknown += size
            unknown_count += 1
        else:
            managed += size
            if entry["active"]:
                active += size
    result = receipt("inventory", sha)
    result.update(managed_bytes=managed, active_bytes=active, unknown_bytes=unknown,
                  entries=len(paths), unknown_entries=unknown_count,
                  scope=digest(scope), cycle=digest(cycle), phase=phase)
    return public_local_record(result)


def capture_signature(repo, spec, command, output, log):
    sha = source_sha(repo)
    required = ("toolchain", "target", "profile", "features", "packages", "inputs_sha256")
    if any(k not in spec for k in required):
        raise ValueError("Incomplete build signature")
    canonical = {k: spec[k] for k in required}
    for key in ("features", "packages"):
        if not isinstance(canonical[key], list):
            raise ValueError("Signature features and packages must be lists")
        canonical[key] = sorted(set(canonical[key]))
    if not isinstance(canonical["inputs_sha256"], str) or len(canonical["inputs_sha256"]) != 64:
        raise ValueError("An input digest is required")
    wall, code = run_command(command, repo, dict(os.environ), log)
    if code or source_sha(repo) != sha:
        raise ValueError("Build failed or source changed")
    result = {"schema": "flow-owner-execution-v1", "source_sha": sha,
              "execution": digest(uuid.uuid4().hex), "signature": digest(canonical), "wall_ms": wall}
    write_json(output, result)


def signatures(repo, files):
    sha = source_sha(repo)
    rows = []
    for file in files:
        record = read_json(file)
        if record.get("schema") != "flow-owner-execution-v1" or record.get("source_sha") != sha:
            raise ValueError("Execution source mismatch")
        rows.append({k: record[k] for k in ("execution", "signature", "wall_ms")})
    result = receipt("signatures", sha)
    result["executions"] = rows
    return public_local_record(result)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="mode", required=True)
    for name in ("profile", "inventory", "capture-signature", "signatures"):
        p = sub.add_parser(name)
        p.add_argument("--repo", type=Path, required=True)
        p.add_argument("--output", type=Path, required=True)
        if name == "profile":
            p.add_argument("--scratch", type=Path, required=True)
            p.add_argument("--plan", type=Path, required=True)
        elif name == "inventory":
            p.add_argument("--root", type=Path, required=True)
            p.add_argument("--manifest", type=Path, required=True)
            p.add_argument("--scope", required=True, help="Stable inventory scope identifier")
            p.add_argument("--cycle", required=True, help="Standard development cycle identifier")
            p.add_argument("--phase", choices=("before", "after", "snapshot"), required=True)
        elif name == "capture-signature":
            p.add_argument("--spec", type=Path, required=True)
            p.add_argument("--log", type=Path, required=True)
            p.add_argument("command", nargs=argparse.REMAINDER)
        else:
            p.add_argument("files", type=Path, nargs="+")
    args = parser.parse_args()
    if args.mode == "profile":
        result = profile(args.repo, args.scratch, read_json(args.plan))
    elif args.mode == "inventory":
        result = inventory(args.repo, args.root, args.manifest, args.scope, args.cycle, args.phase)
    elif args.mode == "capture-signature":
        command = args.command[1:] if args.command[:1] == ["--"] else args.command
        capture_signature(args.repo, read_json(args.spec), command, args.output, args.log)
        return
    else:
        result = signatures(args.repo, args.files)
    write_json(args.output, result)


if __name__ == "__main__":
    main()
