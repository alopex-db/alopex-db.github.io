"""Backfill public issue-chart evidence from source-bound GitHub Actions records.

The checkpoint is local. The output contains only allowlisted public fields.
Run again with the same checkpoint to continue after a request budget is reached.
"""
import argparse
import json
import os
import re
import subprocess
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

try:
    from . import development_flow as flow, flow_live_collect as live, flow_issue_evidence as evidence, flow_slices as slices
except ImportError:
    import development_flow as flow
    import flow_live_collect as live
    import flow_issue_evidence as evidence
    import flow_slices as slices

SCHEMA = "flow-issue-history-v1"
KINDS = ("pr", "push", "release", "release-dispatch")
ERRORS = live.ERRORS + (subprocess.CalledProcessError,)


class BudgetReached(Exception):
    pass


class AccessStopped(Exception):
    pass


class Fetch:
    def __init__(self, client, budget, token):
        self.client, self.remaining, self.token = client, budget, token
        self.local, self.lock, self.clients = threading.local(), threading.Lock(), []

    def worker_client(self):
        if not hasattr(self.local, "client"):
            self.local.client = flow.GitHubClient(token=self.token, timeout=30)
            with self.lock:
                self.clients.append(self.local.client)
        return self.local.client

    def spend(self):
        with self.lock:
            if self.remaining <= 0:
                raise BudgetReached()
            self.remaining -= 1

    def close(self):
        self.client.close()
        for client in self.clients:
            fetch.close()

    def __call__(self, path):
        self.spend()
        try:
            return (self.client if threading.current_thread() is threading.main_thread() else self.worker_client())(path)
        except RuntimeError as exc:
            if "GitHub API 403 " in str(exc) or "GitHub API 429 " in str(exc):
                raise AccessStopped("GitHub rate limit or access denied") from exc
            raise

    def job_log(self, job):
        self.spend()
        return (self.client if threading.current_thread() is threading.main_thread() else self.worker_client()).job_log(job)


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    temp.replace(path)


def write_archive(path, value):
    """Keep each public record on its own line for review."""
    fields = []
    for key, item in value.items():
        if isinstance(item, list) and item:
            body = "[\n" + ",\n".join("    " + json.dumps(row, ensure_ascii=False, separators=(",", ":")) for row in item) + "\n  ]"
        else:
            body = json.dumps(item, ensure_ascii=False, separators=(",", ":"))
        fields.append("  " + json.dumps(key) + ": " + body)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text("{\n" + ",\n".join(fields) + "\n}\n", encoding="utf-8")
    temp.replace(path)


def windows(since, until):
    result = []
    end = until
    while end >= since:
        start = max(since, end - timedelta(days=6))
        for kind in KINDS:
            result.append({"kind": kind, "start": start.isoformat(), "end": end.isoformat(), "page": 1})
        end = start - timedelta(days=1)
    return result


def compact_run(run, kind):
    sha, rid, attempt = run.get("head_sha"), run.get("id"), run.get("run_attempt", 1)
    if (not isinstance(rid, int) or not isinstance(attempt, int) or attempt < 1 or
            not isinstance(sha, str) or not evidence.SHA.fullmatch(sha) or
            run.get("status") != "completed" or not run.get("created_at")):
        return None
    branch = run.get("head_branch") or ""
    if kind == "push" and branch != "main" and not re.fullmatch(r"integration/.*candidate.*", branch):
        return None
    prs = [{"number": p.get("number"), "base": {"sha": (p.get("base") or {}).get("sha")},
            "head": {"sha": (p.get("head") or {}).get("sha")}} for p in run.get("pull_requests") or []]
    return {"id": rid, "head_sha": sha, "run_attempt": attempt, "head_branch": branch,
            "created_at": run["created_at"], "status": "completed", "event": run.get("event"),
            "conclusion": run.get("conclusion"), "pull_requests": prs,
            "kind": "release" if kind == "release-dispatch" else kind}


def discover(fetch, task, state):
    kind = task["kind"]
    workflow = "release.yml" if kind.startswith("release") else "ci.yml"
    event = "workflow_dispatch" if kind == "release-dispatch" else "pull_request" if kind == "pr" else "push"
    path = (f"actions/workflows/{workflow}/runs?event={event}&created={task['start']}..{task['end']}"
            f"&per_page=100&page={task['page']}")
    response = fetch(path)
    rows = response.get("workflow_runs")
    if not isinstance(rows, list):
        raise ValueError("Invalid run inventory")
    if response.get("total_count", 0) >= 1000 and task["start"] != task["end"]:
        first, last = date.fromisoformat(task["start"]), date.fromisoformat(task["end"])
        middle = first + (last - first) // 2
        state["tasks"][0:1] = [
            dict(task, start=(middle + timedelta(days=1)).isoformat(), page=1),
            dict(task, end=middle.isoformat(), page=1)]
        return
    if response.get("total_count", 0) >= 1000 and task["page"] == 1:
        state["inventory_limited"] += 1
    known = {f"{r['kind']}:{r['id']}:{r['run_attempt']}" for r in state["queue"]}
    for run in rows:
        item = compact_run(run, kind)
        if item:
            key = f"{kind}:{item['id']}:{item['run_attempt']}"
            if key not in known:
                state["queue"].append(item)
                known.add(key)
    if len(rows) < 100 or task["page"] >= 10:
        state["tasks"].pop(0)
    else:
        task["page"] += 1


def project(fetch, run, contract):
    kind, rid, sha, attempt = run["kind"], run["id"], run["head_sha"], run["run_attempt"]
    branch = run["head_branch"]
    result = []
    def point(metric, **values):
        result.append({"kind": metric, "run": rid, "attempt": attempt, "sha": sha,
                       "date": run["created_at"], "method": "github-actions-v1", **values})
    if kind == "pr":
        scope, _ = slices.run_scope_evidence(fetch, run)
        if scope != "product":
            return result, "unverified" if scope == "unknown" else "outside_scope"
        jobs, full = live.inventory(fetch, f"actions/runs/{rid}/jobs?filter=all", "jobs", limit=5)
        if not full or not jobs or any(j.get("run_id") != rid or j.get("head_sha") != sha for j in jobs):
            return result, "unverified"
        minutes = 0
        for job in flow._dedup_run_jobs(jobs):
            if job.get("conclusion") == "skipped":
                continue
            duration = flow.hours(job["started_at"], job["completed_at"]) * 60 if job.get("started_at") and job.get("completed_at") else None
            if duration is None or duration < 0:
                return result, "unverified"
            minutes += duration
        point("product-jobs", value=round(minutes, 3))
    elif kind == "release":
        jobs, full = live.inventory(fetch, f"actions/runs/{rid}/attempts/{attempt}/jobs", "jobs", limit=5)
        matches = [j for j in jobs if j.get("name") == "Approved source evidence"]
        if not full or len(matches) != 1 or any(j.get("head_sha") != sha for j in jobs):
            return result, "unverified"
        point("release-source", value=100 if matches[0].get("conclusion") == "success" else 0)
        try:
            source = evidence.content(fetch, ".github/workflows/release.yml?ref=" + sha)
            point("release-gates", value=evidence.direct_implementation_gates(source))
        except ERRORS:
            pass
    elif kind == "push" and (re.fullmatch(r"integration/.*candidate.*", branch) or
                              sha == "3d485497bb9098559ce1418b9d88ea32f27a8073"):
        required = evidence.required_jobs(fetch, sha)
        jobs, full = live.inventory(fetch, f"actions/runs/{rid}/attempts/{attempt}/jobs", "jobs", limit=5)
        counts = evidence.qualification(required, jobs, sha) if full and jobs else None
        if not counts:
            return result, "unverified"
        point("qualification", value=100 * counts[0] / counts[1])
    elif kind == "push" and branch == "main":
        jobs, full = live.inventory(fetch, f"actions/runs/{rid}/jobs?filter=all", "jobs", limit=5)
        if not full or not jobs:
            return result, "unverified"
        proof = live.routing_evidence(fetch, {"id": rid, "head_sha": sha}, jobs, None, contract)
        if proof.get("scope") != "process" or not proof.get("before") or "missing_required" not in proof:
            return result, "unverified"
        heavy = proof.get("heavy_started")
        if not isinstance(heavy, int):
            return result, "unverified"
        point("route", heavy=heavy > 0, required=not bool(proof["missing_required"]), before=proof["before"])
    else:
        return result, "outside_scope"
    return result, "recorded"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--since", default=None, help="Inclusive UTC date")
    parser.add_argument("--until", default=None, help="Inclusive UTC date")
    parser.add_argument("--budget", type=int, default=1000, help="Maximum API/log requests per invocation")
    parser.add_argument("--max-runs", type=int, default=500)
    parser.add_argument("--kind", choices=KINDS, action="append", help="Limit inventory to selected kinds")
    parser.add_argument("--performance-only", action="store_true", help="Refresh public performance records only")
    parser.add_argument("--include-issues", action="store_true", help="Refresh public labeled issue metadata")
    parser.add_argument("--state", type=Path, required=True, help="Local resumable checkpoint")
    parser.add_argument("--output", type=Path, default=Path("docs/assets/data/flow-issue-history.json"))
    args = parser.parse_args()
    if args.budget < 1 or args.max_runs < 1:
        parser.error("budget and max-runs must be positive")
    state = json.loads(args.state.read_text(encoding="utf-8")) if args.state.exists() else {}
    today = datetime.now(timezone.utc).date()
    since = date.fromisoformat(args.since or state.get("since") or (today - timedelta(days=180)).isoformat())
    until = date.fromisoformat(args.until or state.get("until") or today.isoformat())
    if since > until or until > today:
        parser.error("invalid date range")
    if state and (state.get("schema") != SCHEMA or state.get("since") != since.isoformat() or state.get("until") != until.isoformat()):
        parser.error("checkpoint belongs to a different range or schema")
    if not state:
        state = {"schema": SCHEMA, "since": since.isoformat(), "until": until.isoformat(),
                 "tasks": [] if args.performance_only else [t for t in windows(since, until) if not args.kind or t["kind"] in args.kind],
                 "queue": [], "cursor": 0, "counts": {}, "inventory_limited": 0}
    archive = json.loads(args.output.read_text(encoding="utf-8")) if args.output.exists() else {"schema": SCHEMA, "records": []}
    if archive.get("schema") != SCHEMA:
        parser.error("invalid archive schema")
    records = {(r["kind"], r["run"], r["attempt"]): r for r in archive["records"]}
    performance = archive.get("performance", [])
    issues = archive.get("issues", [])
    changes = archive.get("changes", [])
    token = os.getenv("GITHUB_TOKEN")
    if not token:
        token = subprocess.check_output(["gh", "auth", "token"], text=True).strip()
    client = flow.GitHubClient(token=token, timeout=30)
    fetch = Fetch(client, args.budget, token)
    contract = json.loads(Path(__file__).with_name("flow-routing-contract.json").read_text(encoding="utf-8"))
    processed = 0
    def checkpoint():
        write_archive(args.output, {"schema": SCHEMA, "since": since.isoformat(), "until": until.isoformat(),
                   "generated_at": live.stamp(datetime.now(timezone.utc)),
                   "performance": performance, "issues": issues, "changes": changes,
                   "coverage": {"inventory_remaining": len(state["tasks"]),
                                "runs_remaining": len(state["queue"]) - state["cursor"],
                                "inventory_limited": state["inventory_limited"], "outcomes": state["counts"]},
                   "records": sorted(records.values(), key=lambda r: (r["date"], r["run"], r["kind"]))})
        write_json(args.state, state)
    try:
        if args.include_issues:
            inventory, complete = live.inventory(fetch, "issues?state=all&labels=development-process")
            if not complete:
                raise ValueError("Incomplete issue inventory")
            plans = json.loads(Path(__file__).with_name("flow-issue-measures.json").read_text(encoding="utf-8"))["issues"]
            issues = [{"number": i["number"], "title": (i.get("title") or "")[:160],
                       "url": f"https://github.com/alopex-db/alopex/issues/{i['number']}",
                       "measurement_plan": plans.get(str(i["number"]))}
                      for i in inventory if "pull_request" not in i]
            targets = json.loads(Path(__file__).with_name("flow-intervention-targets.json").read_text(encoding="utf-8"))["issues"]
            events = live.enrich_issue_changes(fetch, issues, [], targets)
            changes = [{"number": e["number"], "merged": e["merged"], "title": e["title"],
                        "issues": [{"number": i["number"]} for i in e["issues"]]}
                       for e in events]
        if args.performance_only:
            performance = evidence.performance(fetch)
        while state["tasks"]:
            discover(fetch, state["tasks"][0], state)
            checkpoint()
        cursor = state["cursor"]
        state["queue"][cursor:] = sorted(state["queue"][cursor:],
            key=lambda r: (r["created_at"], r["id"]), reverse=True)
        def collect(run):
            try:
                return project(fetch, run, contract)
            except ERRORS:
                return [], "unverified"

        with ThreadPoolExecutor(max_workers=6) as pool:
            while state["cursor"] < len(state["queue"]) and processed < args.max_runs:
                start = state["cursor"]
                batch = state["queue"][start:start + min(20, args.max_runs - processed)]
                for rows, outcome in pool.map(collect, batch):
                    for row in rows:
                        records[(row["kind"], row["run"], row["attempt"])] = row
                    state["counts"][outcome] = state["counts"].get(outcome, 0) + 1
                    state["cursor"] += 1
                    processed += 1
                checkpoint()
    except BudgetReached:
        print("Request budget reached; resume with the same checkpoint.")
    except AccessStopped as exc:
        print(str(exc) + "; checkpoint saved.")
    finally:
        checkpoint()
        client.close()
    print(json.dumps({"inventory_remaining": len(state["tasks"]), "runs_remaining": len(state["queue"]) - state["cursor"],
                      "counts": state["counts"], "inventory_limited": state["inventory_limited"],
                      "public_points": len(records)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
