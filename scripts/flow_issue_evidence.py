"""Public, source-bound evidence for issue-specific development measures."""
import ast
import base64
import json
import math
import re
import subprocess
import http.client
from datetime import timedelta

SHA = re.compile(r"[0-9a-f]{40}")
ERRORS = (RuntimeError, OSError, ValueError, KeyError, TypeError, subprocess.CalledProcessError, http.client.HTTPException)
METRICS = ("scan_overhead_ms", "read_overhead_pct", "write_overhead_pct")


def content(fetch, path):
    value = fetch("contents/" + path)
    return base64.b64decode(value["content"]).decode("utf-8")


def required_jobs(fetch, sha):
    if not isinstance(sha, str) or not SHA.fullmatch(sha):
        raise ValueError("Invalid qualification source")
    tree = ast.parse(content(fetch, "scripts/ci/check_qualification.py?ref=" + sha))
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "REQUIRED" for t in node.targets):
            value = node.value
            if isinstance(value, ast.Call) and isinstance(value.func, ast.Name) and value.func.id == "frozenset" and len(value.args) == 1:
                names = ast.literal_eval(value.args[0])
                if isinstance(names, tuple) and names and all(isinstance(n, str) for n in names):
                    return set(names)
    raise ValueError("Unknown qualification contract")


def qualification(required, jobs, sha):
    if not required or any(j.get("head_sha") != sha for j in jobs):
        return None
    names = [j.get("name") for j in jobs]
    if len(names) != len(set(names)):
        return None
    return sum(j.get("conclusion") == "success" for j in jobs if j.get("name") in required), len(required)


def direct_implementation_gates(source):
    """Count direct release workflow calls to the versioned implementation gates."""
    joined = re.sub(r"\\\r?\n\s*", " ", source)
    count = 0
    for line in joined.splitlines():
        command = re.match(r"\s*(?:-\s*)?(?:run:\s*)?(?:bash\s+)?(?:\./)?scripts/release/v0[678]_gate\.sh\b(.*)", line)
        if command and "--workflow-contract-only" not in command.group(1):
            count += 1
    return count


def public_record(value, sha, run):
    if (value.get("schema_version") != 1 or value.get("commit") != sha or
            not isinstance(value.get("measured_at"), str) or not re.fullmatch(r"[0-9T:.+Z-]+", value["measured_at"])):
        return None
    metrics = value.get("metrics", {})
    if any(type(metrics.get(k)) not in (int, float) or not math.isfinite(metrics[k]) for k in METRICS):
        return None
    return {"sha": sha, "run": run, "date": value["measured_at"], "metrics": {k: metrics[k] for k in METRICS}}


def performance(fetch):
    tree = fetch("git/trees/advisory-public-records?recursive=1")
    if tree.get("truncated"):
        raise ValueError("Incomplete public evidence tree")
    records = []
    for entry in tree.get("tree", []):
        match = re.fullmatch(r"records/([0-9a-f]{40})/([0-9]+-[0-9]+)\.json", entry.get("path", ""))
        if not match or entry.get("type") != "blob" or entry.get("size", 100000) > 8192:
            continue
        blob = fetch("git/blobs/" + entry["sha"])
        record = public_record(json.loads(base64.b64decode(blob["content"])), *match.groups())
        if record:
            records.append(record)
    return sorted(records, key=lambda r: (r["date"], r["run"]))


def workflow_evidence(fetch, workflow, now, previous, inventory, kind):
    start = (now.date() - timedelta(days=40)).isoformat()
    end = now.date().isoformat()
    rows, complete = inventory(fetch, f"actions/workflows/{workflow}/runs?event=push&created={start}..{end}",
                               "workflow_runs", limit=5)
    rows.sort(key=lambda r: r.get("created_at") or "", reverse=True)
    if kind == "qualification":
        rows = [r for r in rows if re.fullmatch(r"integration/.*candidate.*", r.get("head_branch") or "")
                or r.get("head_sha") == "3d485497bb9098559ce1418b9d88ea32f27a8073"]
    # Bound job detail requests to the latest 20 runs of each kind.
    rows = rows[:20]
    if kind == "qualification" and not any(r.get("id") == 49327761628 for r in rows):
        try:
            rows.append(fetch("actions/runs/49327761628"))
        except ERRORS:
            complete = False
    result = {}
    for run in rows:
        sha, rid, attempt = run.get("head_sha"), run.get("id"), run.get("run_attempt", 1)
        branch = run.get("head_branch") or ""
        if kind == "qualification" and not (re.fullmatch(r"integration/.*candidate.*", branch) or
                                            sha == "3d485497bb9098559ce1418b9d88ea32f27a8073"):
            continue
        if not isinstance(rid, int) or not isinstance(sha, str) or not SHA.fullmatch(sha):
            complete = False
            continue
        key = str(rid)
        old = previous.get(key, {})
        if (old.get("sha") == sha and old.get("attempt") == attempt and old.get("verified")
                and (kind != "release" or "direct_gates" in old)
                and (kind != "qualification" or old.get("measure") == "ci-success")):
            result[key] = old
            continue
        row = {"sha": sha, "id": rid, "attempt": attempt, "date": run.get("created_at"),
               "verified": False, "conclusion": run.get("conclusion")}
        if run.get("status") == "completed":
            try:
                jobs, full = inventory(fetch, f"actions/runs/{rid}/attempts/{attempt}/jobs", "jobs", limit=5)
                if full and jobs and all(j.get("head_sha") == sha for j in jobs):
                    if kind == "qualification":
                        gates = [j for j in jobs if j.get("name") == "CI Success"]
                        if len(gates) == 1 and gates[0].get("conclusion") in ("success", "failure"):
                            row.update(success=int(gates[0]["conclusion"] == "success"), required=1,
                                       verified=True, measure="ci-success")
                    else:
                        matches = [j for j in jobs if j.get("name") == "Approved source evidence"]
                        if len(matches) == 1:
                            row.update(success=int(matches[0].get("conclusion") == "success"), required=1, verified=True)
                            try:
                                source = content(fetch, ".github/workflows/release.yml?ref=" + sha)
                                row["direct_gates"] = direct_implementation_gates(source)
                            except ERRORS:
                                pass
            except ERRORS:
                pass
        result[key] = row
    return {"complete": complete, "sample_limit": 20, "runs": result}


def collect(fetch, old, now, inventory):
    result = {}
    for key, workflow in (("qualification", "ci.yml"), ("release", "release.yml")):
        try:
            result[key] = workflow_evidence(fetch, workflow, now, (old.get(key) or {}).get("runs", {}), inventory, key)
        except ERRORS:
            result[key] = {"complete": False, "runs": {}}
    try:
        result["performance"] = {"complete": True, "records": performance(fetch)}
    except ERRORS:
        result["performance"] = {"complete": False, "records": []}
    return result
