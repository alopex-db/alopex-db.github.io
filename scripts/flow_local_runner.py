"""Run the dashboard collectors on Linux/WSL using the existing gh CLI login.

No token is read or stored. Only the fixed public data branch paths can be written.
"""
import argparse
import base64
import binascii
from datetime import datetime, timedelta, timezone
import fcntl
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

try:
    from . import flow_live_collect as collect, flow_live_plan as plan
except ImportError:
    import flow_live_collect as collect
    import flow_live_plan as plan

SITE = "alopex-db/alopex-db.github.io"
BRANCH = "development-flow-data"


class ApiError(RuntimeError):
    def __init__(self, status=None):
        self.status = status
        super().__init__("GitHub CLI request failed" + (f" (HTTP {status})" if status else ""))


class Gh:
    def __init__(self, executable="gh", cwd=None):
        self.executable = executable
        self.cwd = cwd

    def api(self, endpoint, method="GET", payload=None, output=None):
        if not re.fullmatch(r"[A-Za-z0-9_./?=&%:+,-]+", endpoint) or "://" in endpoint:
            raise ValueError("Invalid GitHub endpoint")
        from urllib.parse import unquote
        path = unquote(endpoint.partition("?")[0])
        if ".." in path.split("/") or "\\" in path:
            raise ValueError("Invalid GitHub endpoint")
        command = [self.executable, "api", "--hostname", "github.com", "--method", method, endpoint]
        if output is not None and endpoint.endswith("/logs"):
            # gh otherwise refuses ANSI sequences even with output redirected.
            command.append("--allow-escape-sequences")
        data = None
        if payload is not None:
            command += ["--input", "-"]
            data = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        try:
            result = subprocess.run(command, input=data, stdout=output or subprocess.PIPE,
                                    stderr=subprocess.PIPE, cwd=self.cwd, timeout=120, check=False)
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise ApiError() from exc
        if result.returncode:
            match = re.search(rb"HTTP[ /]+(\d{3})", result.stderr or b"")
            raise ApiError(int(match.group(1)) if match else None)
        return result.stdout

    def json(self, endpoint, method="GET", payload=None):
        try:
            return json.loads(self.api(endpoint, method, payload))
        except (ValueError, TypeError) as exc:
            raise ApiError() from exc

    def __call__(self, path):
        return self.json("repos/alopex-db/alopex/" + path.lstrip("/"))

    def job_log(self, job_id):
        if not isinstance(job_id, int) or job_id <= 0:
            raise ValueError("Invalid job ID")
        return self._download(f"jobs/{job_id}/logs")

    def download_artifact(self, artifact_id):
        if not isinstance(artifact_id, int) or artifact_id <= 0:
            raise ValueError("Invalid artifact ID")
        return self._download(f"artifacts/{artifact_id}/zip")

    def _download(self, resource):
        with tempfile.TemporaryFile() as out:
            self.api(f"repos/alopex-db/alopex/actions/{resource}", output=out)
            size = out.tell()
            if size > 16 * 1024 * 1024:
                raise ValueError("Actions download exceeds size limit")
            out.seek(0)
            return out.read()

    def document(self, stream):
        if stream not in collect.STREAMS:
            raise ValueError("Invalid stream")
        endpoint = f"repos/{SITE}/contents/live/v1/{stream}.json?ref={BRANCH}"
        meta = self.json(endpoint)
        sha = meta.get("sha", "")
        if not re.fullmatch(r"[a-f0-9]{40}", sha):
            raise ApiError()
        if meta.get("encoding") != "base64" or not meta.get("content"):
            meta = self.json(f"repos/{SITE}/git/blobs/{sha}")
        try:
            doc = json.loads(base64.b64decode(meta["content"], validate=False))
        except (ValueError, KeyError, binascii.Error) as exc:
            raise ApiError() from exc
        if doc.get("schema") != collect.SCHEMA or doc.get("stream") != stream:
            raise ValueError("Unexpected remote envelope")
        return sha, doc

    def publish(self, stream, doc, started):
        for _ in range(3):
            sha, current = self.document(stream)
            if instant(current.get("attempted_at")) >= started:
                return "superseded"
            content = (json.dumps(doc, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
            payload = {"message": f"chore(flow): update {stream} from local collector",
                       "branch": BRANCH, "sha": sha, "content": base64.b64encode(content).decode("ascii")}
            try:
                self.json(f"repos/{SITE}/contents/live/v1/{stream}.json", "PUT", payload)
                return "published"
            except ApiError as exc:
                # A timeout can occur after GitHub accepted the write. Read it back first.
                _, observed = self.document(stream)
                if observed == doc:
                    return "published"
                if instant(observed.get("attempted_at")) >= started:
                    return "superseded"
                if exc.status not in (409, 422):
                    raise
        raise ApiError(409)


def instant(value):
    if not isinstance(value, str):
        return datetime.min.replace(tzinfo=timezone.utc)
    try:
        result = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return result.astimezone(timezone.utc) if result.tzinfo else datetime.min.replace(tzinfo=timezone.utc)
    except ValueError:
        return datetime.min.replace(tzinfo=timezone.utc)


def due(stream, state, now, force=False):
    if force:
        return True
    entry = state.get(stream, {})
    elapsed = (now - instant(entry.get("at"))).total_seconds()
    minutes = 5 if entry.get("status") == "error" else plan.INTERVAL_MINUTES[stream]
    return elapsed < 0 or elapsed >= minutes * 60


def save_state(path, state):
    fd, name = tempfile.mkstemp(prefix=".flow-state-", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as out:
            json.dump(state, out, separators=(",", ":"))
        os.replace(name, path)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def load_state(path):
    if not path.exists():
        return {}
    value = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise ValueError("Invalid local state")
    return value


def run(client, directory, streams, publish=False, force=False, clock=lambda: datetime.now(timezone.utc)):
    directory = Path(directory)
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd = os.open(directory / "runner.lock", os.O_CREAT | os.O_RDWR, 0o600)
    with os.fdopen(fd, "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return {"lock": "busy"}, True
        state_path = directory / "state.json"
        state = load_state(state_path)
        results, success = {}, True
        for stream in streams:
            now = clock().astimezone(timezone.utc).replace(microsecond=0)
            if not due(stream, state, now, force):
                continue
            try:
                _, previous = client.document(stream)
                ci, prs = {}, {}
                if stream == "owners":
                    _, envelope = client.document("ci")
                    ci = envelope.get("data") or {}
                if stream == "lifecycle":
                    _, envelope = client.document("prs")
                    prs = envelope.get("data") or {}
                doc = collect.update(stream, previous, client, now, client.download_artifact, ci, prs)
                doc["collector"] = "local"
                status = doc["status"]
                if publish:
                    outcome = client.publish(stream, doc, now)
                    state[stream] = {"at": collect.stamp(now), "status": "error" if status == "error" else outcome}
                    save_state(state_path, state)
                else:
                    outcome = "dry-run"
                results[stream] = {"status": status, "outcome": outcome}
                success &= status != "error"
            except (ApiError, OSError, ValueError, KeyError, TypeError):
                results[stream] = {"status": "error", "outcome": "retained"}
                success = False
                if publish:
                    state[stream] = {"at": collect.stamp(now), "status": "error"}
                    save_state(state_path, state)
        return results, success


def check_access(client):
    for stage, endpoint in (("user", "user"), ("repository", f"repos/{SITE}")):
        try:
            data = client.json(endpoint)
        except (ApiError, ValueError) as exc:
            return {"authenticated_and_repo_push": False, "stage": stage,
                    "http": getattr(exc, "status", None)}
        if stage == "repository" and (data.get("permissions") or {}).get("push") is not True:
            return {"authenticated_and_repo_push": False, "stage": "repository-permission"}
    return {"authenticated_and_repo_push": True}


def access_gate(client, directory, now, force=False):
    """Retry unavailable access with a bounded backoff, retaining the public data."""
    directory = Path(directory)
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = directory / "access.json"
    state = load_state(path)
    retry_at = instant(state.get("retry_at"))
    if not force and now < retry_at <= now + timedelta(hours=6):
        return {"runner": "access-backoff", "retry_at": collect.stamp(retry_at)}
    result = check_access(client)
    if result["authenticated_and_repo_push"]:
        save_state(path, {"failures": 0})
        return None
    failures = min(int(state.get("failures", 0)) + 1, 5)
    delay = min(30 * 2 ** (failures - 1), 360)
    retry_at = now + timedelta(minutes=delay)
    save_state(path, {"failures": failures, "retry_at": collect.stamp(retry_at)})
    return {"runner": "access-unavailable", "check": result, "retry_at": collect.stamp(retry_at)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--gh", default="gh")
    parser.add_argument("--gh-cwd")
    parser.add_argument("--state-dir", type=Path, default=Path.home() / ".local/state/alopex-flow")
    parser.add_argument("--stream", choices=("all", *collect.STREAMS), default="all")
    parser.add_argument("--publish", action="store_true")
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--check-auth", action="store_true")
    args = parser.parse_args()
    client = Gh(args.gh, args.gh_cwd)
    if args.check_auth:
        result = check_access(client)
        print(json.dumps(result, sort_keys=True))
        return 0 if result["authenticated_and_repo_push"] else 1
    streams = ("prs", "reviews", "routing", "interventions", "ci", "owners", "lifecycle",
               "dependencies", "resources", "local") if args.stream == "all" else (args.stream,)
    try:
        if args.publish:
            blocked = access_gate(client, args.state_dir, datetime.now(timezone.utc), args.force)
            if blocked:
                print(json.dumps(blocked, sort_keys=True))
                return 1
        results, ok = run(client, args.state_dir, streams, args.publish, args.force)
    except (OSError, ValueError):
        print('{"runner":"state-error"}')
        return 1
    print(json.dumps(results, sort_keys=True))
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
