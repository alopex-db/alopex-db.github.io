"""Collect public, source-linked cohorts for the development flow explorer."""
import argparse
from datetime import datetime, timedelta, timezone
import http.client
import json
from pathlib import Path
import re

try:
    from . import flow_measurements as measurements
    from . import development_flow as flow
except ImportError:
    import flow_measurements as measurements
    import development_flow as flow

SCHEMA = "flow-slices-v1"
REPO = "https://github.com/alopex-db/alopex"
VERSION = re.compile(r"^v(\d+\.\d+(?:\.\d+)?(?:-[a-zA-Z0-9.-]+)?)$")
LINK = re.compile(r"(?im)\b(?:(tracker|owned by|parent)\s*:\s*|(?:"
                  r"(closes?|fix(?:es)?|resolves?)\s+))#(\d+)\b")
LIMIT = 40
ERRORS = (RuntimeError, OSError, ValueError, KeyError, TypeError, http.client.HTTPException)


def version(milestone):
    title = (milestone or {}).get("title") or ""
    match = VERSION.fullmatch(title.strip())
    return match.group(1) if match else None


def links(body):
    """Capture explicit relationships, excluding ordinary references."""
    found = {}
    for match in LINK.finditer(body or ""):
        named, closing, number = match.groups()
        kind = (named or "closes").lower()
        if closing:
            kind = "closes"
        found[(int(number), kind)] = {"number": int(number), "kind": kind}
    return list(found.values())


def labels(item):
    return sorted({x["name"] for x in item.get("labels", [])
                   if isinstance(x, dict) and isinstance(x.get("name"), str)})


def issue_record(item):
    return {"number": item["number"], "title": (item.get("title") or "")[:160], "created": item.get("created_at"),
            "closed": item.get("closed_at"), "state": item.get("state"),
            "updated": item.get("updated_at"), "version": version(item.get("milestone")),
            "labels": labels(item), "links": links(item.get("body"))}


def attribution(pr, issues):
    """Keep direct and linked evidence; conflicting versions remain ambiguous."""
    direct = version(pr.get("milestone"))
    refs = [r for r in links(pr.get("body")) if r["kind"] in ("tracker", "closes")]
    linked = [issues.get(str(r["number"])) for r in refs]
    versions = {x["version"] for x in linked if x and x.get("version")}
    if direct:
        versions.add(direct)
    missing = any(x is None or not x.get("version") for x in linked)
    resolved = next(iter(versions)) if len(versions) == 1 and not missing else None
    status = ("conflict" if len(versions) > 1 else "unknown"
              if not resolved else "known")
    tagset = sorted({tag for x in linked if x for tag in x["labels"]})
    return {"version": resolved, "version_status": status, "links": refs,
            "issue_labels": tagset, "linked_complete": bool(refs) and all(x is not None for x in linked),
            "link_status": "unlinked" if not refs else "partial" if any(x is None for x in linked) else "linked"}


def run_scope(fetch, run):
    return run_scope_evidence(fetch, run)[0]


def run_scope_evidence(fetch, run):
    """Classify the exact run SHA using the same diff contract as product CI."""
    sha = run.get("head_sha")
    if not measurements.valid_sha(sha):
        return "unknown", "invalid_sha"
    prs = [p for p in run.get("pull_requests") or []
           if measurements.valid_sha((p.get("base") or {}).get("sha"))]
    if not prs:
        associated = fetch(f"commits/{sha}/pulls")
        prs = [p for p in associated if measurements.valid_sha((p.get("base") or {}).get("sha"))]
        if len(prs) > 1:
            prs = [p for p in prs if (p.get("head") or {}).get("sha") == sha]
    if len(prs) != 1:
        return "unknown", "ambiguous_pr" if prs else "no_base"
    comparison = fetch(f"compare/{prs[0]['base']['sha']}...{sha}")
    if not comparison.get("files") and (prs[0].get("head") or {}).get("sha") == sha:
        pr = fetch(f"pulls/{prs[0]['number']}")
        if (pr.get("head") or {}).get("sha") != sha:
            return "unknown", "head_changed"
        files, full = pages(fetch, f"pulls/{prs[0]['number']}/files")
        if not full:
            return "unknown", "partial_diff"
        comparison = {"files": files}
    scope = measurements.pr_scope(comparison)
    if scope != "unknown":
        return scope, None
    files = comparison.get("files")
    if not files:
        return scope, "empty_diff"
    return scope, "partial_diff" if len(files) >= 300 else "unclassified_diff"


def review_state(pr, fetch):
    """Observe active requests and submitted human reviews without inferring age."""
    if pr.get("draft"):
        return {"state": "draft", "requested_at": None}
    try:
        reviews, full = pages(fetch, f"pulls/{pr['number']}/reviews")
        author = ((pr.get("user") or {}).get("login") or "").casefold()
        if not full or not author:
            return {"state": "unknown", "requested_at": None}
        human = [r for r in reviews if r.get("submitted_at") and r.get("state") != "DISMISSED"
                 and (r.get("user") or {}).get("type") == "User"
                 and ((r.get("user") or {}).get("login") or "").casefold() != author]
        latest = {}
        for r in sorted(human, key=lambda x: x["submitted_at"]):
            if r.get("state") in ("APPROVED", "CHANGES_REQUESTED"):
                latest[r["user"]["login"].casefold()] = r["state"]
        requested = bool(pr.get("requested_reviewers") or pr.get("requested_teams"))
        state = ("requested_again" if human else "requested_first") if requested else (
            "changes_requested" if "CHANGES_REQUESTED" in latest.values() else "unrequested")
        requested_at = None
        if requested:
            events, events_full = pages(fetch, f"issues/{pr['number']}/timeline")
            users = {r.get("login") for r in pr.get("requested_reviewers") or []}
            teams = {r.get("slug") for r in pr.get("requested_teams") or []}
            active = {}
            for e in events if events_full else []:
                who = ((e.get("requested_reviewer") or {}).get("login") or
                       (e.get("requested_team") or {}).get("slug"))
                if who in users | teams and e.get("event") == "review_requested":
                    active[who] = e.get("created_at")
                elif e.get("event") == "review_request_removed":
                    active.pop(who, None)
            if active and all(active.values()):
                requested_at = max(active.values())
        return {"state": state, "requested_at": requested_at}
    except ERRORS:
        return {"state": "unknown", "requested_at": None}


def release_gates(fetch, issues):
    """Validate curated go/no-go references against the current tracker text."""
    config = json.loads(Path(__file__).with_name("flow-release-gates.json").read_text(encoding="utf-8"))
    gates = []
    for entry in config["gates"]:
        valid = False
        try:
            tracker = fetch(f"issues/{entry['tracker']}")
            body = tracker.get("body") or ""
            refs = {int(n) for n in re.findall(r"#(\d+)\b", body)}
            valid = (version(tracker.get("milestone")) == entry["version"] and
                     "必須完了ゲート" in body and set(entry["required"]) <= refs)
            if valid:
                for n in entry["required"]:
                    if str(n) not in issues:
                        try:
                            issues[str(n)] = issue_record(fetch(f"issues/{n}"))
                        except ERRORS:
                            pass
        except ERRORS:
            pass
        gates.append({**entry, "verified": valid})
    return gates


def pages(fetch, path, key=None, cutoff=None):
    """Return rows and completeness; never treat an exhausted page cap as complete."""
    rows = []
    sep = "&" if "?" in path else "?"
    for page in range(1, LIMIT + 1):
        payload = fetch(f"{path}{sep}per_page=100&page={page}")
        batch = payload.get(key) if key else payload
        if not isinstance(batch, list):
            raise ValueError("Invalid inventory")
        rows.extend(batch)
        if len(batch) < 100 or (cutoff and batch and batch[-1].get("updated_at", "") < cutoff):
            return rows, True
    return rows, False


def run_jobs(fetch, run):
    """Read all attempts once; job time is elapsed step time, not billing."""
    jobs, complete = pages(fetch, f"actions/runs/{run['id']}/jobs?filter=all")
    if not complete or not jobs:
        return None
    jobs = flow._dedup_run_jobs(jobs)
    minutes, waits, cancelled, unknown = 0.0, [], 0, 0
    scopes = {j.get("run_attempt", 1): flow.instant(j["completed_at"])
              for j in jobs if j.get("name") == "Change scope" and
              j.get("conclusion") == "success" and j.get("completed_at")}
    for job in jobs:
        if job.get("conclusion") == "skipped":
            continue
        steps = [s for s in job.get("steps") or [] if s.get("started_at") and
                 s.get("completed_at") and s.get("conclusion") != "skipped"]
        if job.get("runner_id") and steps:
            minutes += (flow.instant(max(s["completed_at"] for s in steps)) -
                        flow.instant(min(s["started_at"] for s in steps))).total_seconds() / 60
        elif job.get("conclusion") not in ("cancelled",):
            return None
        if job.get("name") in flow.BUILD_LABELS:
            wait = flow.build_wait(job, scopes.get(job.get("run_attempt", 1)),
                                   datetime.now(timezone.utc))
            if wait and wait[0] == "allocated":
                waits.append(round(wait[1] * 60, 4))
            elif wait and wait[0] == "cancelled":
                cancelled += 1
            else:
                unknown += 1
    return {"minutes": round(minutes, 4), "wait": waits,
            "wait_cancelled": cancelled, "wait_unknown": unknown}


def collect(fetch, previous=None, now=None, job_budget=400, known_runs=()):
    now = now or datetime.now(timezone.utc)
    stamp = now.astimezone(timezone.utc).isoformat()
    cutoff = (now - timedelta(days=91)).date().isoformat()
    old = previous if isinstance(previous, dict) and previous.get("schema") == SCHEMA else {}
    result = {"schema": SCHEMA, "observed_at": stamp, "issues": {}, "prs": {},
              "runs": {}, "complete": {}, "errors": []}
    for name, endpoint in (("issues", "issues"), ("prs", "pulls")):
        try:
            recent, full = pages(fetch, f"{endpoint}?state=all&sort=updated&direction=desc", cutoff=cutoff)
            opened, open_full = pages(fetch, f"{endpoint}?state=open")
            records = {r["number"]: r for r in recent + opened if
                       isinstance(r.get("number"), int) and
                       (name != "issues" or "pull_request" not in r)}
            result["complete"][name] = full and open_full
            if name == "issues":
                result[name] = {str(n): issue_record(r) for n, r in records.items()}
            else:
                raw_prs = records
        except ERRORS:
            result["complete"][name] = False
            result["errors"].append(name)
            if name == "issues":
                result[name] = old.get("issues", {})
            else:
                raw_prs = {}
                result[name] = old.get("prs", {})
    # Resolve explicitly referenced issues outside the recent inventory.
    issues = result["issues"]
    for n, pr in raw_prs.items():
        for ref in links(pr.get("body")):
            key = str(ref["number"])
            if ref["kind"] in ("tracker", "closes") and key not in issues:
                try:
                    item = fetch(f"issues/{key}")
                    if "pull_request" not in item:
                        issues[key] = issue_record(item)
                except ERRORS:
                    pass
        attr = attribution(pr, issues)
        result["prs"][str(n)] = {
            "number": n, "title": (pr.get("title") or "")[:160],
            "created": pr.get("created_at"), "merged": pr.get("merged_at"),
            "state": pr.get("state"), "draft": bool(pr.get("draft")),
            "base": (pr.get("base") or {}).get("ref"), "head": (pr.get("head") or {}).get("sha"),
            "merge_sha": pr.get("merge_commit_sha") if pr.get("merged_at") else None,
            "requested": (bool(pr.get("requested_reviewers") or pr.get("requested_teams"))
                          if "requested_reviewers" in pr or "requested_teams" in pr else None),
            "pr_labels": labels(pr), **attr}
        if pr.get("state") == "open":
            result["prs"][str(n)]["review"] = review_state(pr, fetch)
    by_sha = {}
    for pr in result["prs"].values():
        for sha in (pr.get("head"), pr.get("merge_sha")):
            if sha:
                by_sha.setdefault(sha, set()).add(pr["number"])
    old_runs = old.get("runs", {})
    scopes = {r["id"]: r.get("scope", "unknown") for r in known_runs if isinstance(r.get("id"), int)}
    budget = job_budget
    scope_budget = 200
    try:
        # Daily queries avoid the Actions search cap over a long range.
        end = now.astimezone(timezone.utc).date()
        inventory = []
        run_complete = True
        for offset in range(1, 31):
            day = (end - timedelta(days=offset)).isoformat()
            batch, full = pages(fetch, f"actions/runs?created={day}", "workflow_runs")
            run_complete &= full
            inventory.extend(r for r in batch if r.get("path") == ".github/workflows/ci.yml")
        for run in sorted(inventory, key=lambda r: r.get("created_at") or "", reverse=True):
            rid, attempt = run.get("id"), run.get("run_attempt", 1)
            if not isinstance(rid, int):
                continue
            candidates = {p.get("number") for p in run.get("pull_requests") or []
                          if isinstance(p.get("number"), int)}
            if not candidates:
                candidates = by_sha.get(run.get("head_sha"), set())
            number = next(iter(candidates)) if len(candidates) == 1 else None
            pr = result["prs"].get(str(number), {})
            cached = old_runs.get(str(rid), {})
            facts = cached.get("facts") if cached.get("attempt") == attempt else None
            scope = scopes.get(rid, cached.get("scope", "unknown") if cached.get("sha") == run.get("head_sha") else "unknown")
            if scope == "unknown" and run.get("event") == "pull_request" and scope_budget > 0:
                scope_budget -= 1
                try:
                    scope = run_scope(fetch, run)
                except ERRORS:
                    pass
            if not facts and run.get("status") == "completed" and budget > 0:
                budget -= 1
                try:
                    facts = run_jobs(fetch, run)
                except ERRORS:
                    facts = None
            result["runs"][str(rid)] = {
                "id": rid, "attempt": attempt, "created": run.get("created_at"),
                "sha": run.get("head_sha"), "event": run.get("event"), "pr": number,
                "scope": scope, "base": pr.get("base"),
                "status": run.get("status"), "conclusion": run.get("conclusion"),
                "version": pr.get("version"), "version_status": pr.get("version_status", "unknown"),
                "issue_labels": pr.get("issue_labels", []),
                "linked_complete": pr.get("linked_complete", False),
                "link_status": pr.get("link_status", "unlinked"), "facts": facts}
        result["complete"]["runs"] = run_complete
    except ERRORS:
        result["complete"]["runs"] = False
        result["errors"].append("runs")
        result["runs"] = old_runs
    result["gates"] = release_gates(fetch, issues)
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--data-dir", type=Path, required=True)
    args = parser.parse_args()
    path = args.data_dir / "slice-context.json"
    seed = Path(__file__).with_name("flow-slices-seed.json")
    source = path if path.exists() else seed
    previous = json.loads(source.read_text(encoding="utf-8")) if source.exists() else None
    client = flow.GitHubClient(timeout=12)
    try:
        improvement = args.data_dir / "improvement.json"
        known = json.loads(improvement.read_text(encoding="utf-8")).get("runs", []) if improvement.exists() else []
        result = collect(client, previous, known_runs=known)
    finally:
        client.close()
    path.write_text(json.dumps(result, separators=(",", ":")), encoding="utf-8")


if __name__ == "__main__":
    main()
