"""Collect one public dashboard stream at a time.

GitHub credentials stay in the collector. Published files contain only the
fields explicitly constructed below. A failed collection retains its last data.
"""
import argparse
import hashlib
import re
import http.client
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

try:
    from . import development_flow as flow, flow_measurements as measure, flow_slices as slices, flow_stream_contracts as contracts, flow_issue_evidence as issue_evidence
except ImportError:
    import development_flow as flow
    import flow_measurements as measure
    import flow_slices as slices
    import flow_stream_contracts as contracts
    import flow_issue_evidence as issue_evidence

SCHEMA = "flow-live-v1"
STREAMS = ("ci", "prs", "reviews", "routing", "interventions", "dependencies", "resources", "local", "owners", "lifecycle")
ERRORS = (RuntimeError, OSError, ValueError, KeyError, TypeError, TimeoutError, http.client.HTTPException)


def stamp(now):
    return now.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def inventory(fetch, path, key=None, cutoff=None, limit=10):
    rows = []
    for page in range(1, limit + 1):
        sep = "&" if "?" in path else "?"
        response = fetch(f"{path}{sep}per_page=100&page={page}")
        batch = response.get(key) if key else response
        if not isinstance(batch, list):
            raise ValueError("Invalid inventory")
        rows.extend(batch)
        if len(batch) < 100 or (cutoff and batch[-1].get("updated_at", "") < cutoff):
            return rows, True
    return rows, False


def ci_inventory(fetch, now):
    # Split the GitHub 1,000-result search cap into smaller UTC ranges.
    rows, complete = [], True
    for offset in range(0, 41, 7):
        end = (now.date() - timedelta(days=offset)).isoformat()
        start = (now.date() - timedelta(days=min(offset + 6, 40))).isoformat()
        batch, full = inventory(fetch, f"actions/workflows/ci.yml/runs?created={start}..{end}", "workflow_runs")
        if full and len(batch) < 1000:
            rows.extend(batch)
            continue
        for n in range(offset, min(offset + 7, 41)):
            d = (now.date() - timedelta(days=n)).isoformat()
            batch, full = inventory(fetch, f"actions/workflows/ci.yml/runs?created={d}", "workflow_runs")
            rows.extend(batch)
            complete &= full and len(batch) < 1000
    return rows, complete

def ci_facts(fetch, run, now):
    rid, sha = run["id"], run["head_sha"]
    jobs, full = inventory(fetch, f"actions/runs/{rid}/jobs?filter=all", "jobs")
    if not full or not jobs or any(j.get("run_id") != rid or j.get("head_sha") != sha for j in jobs):
        return None
    jobs = flow._dedup_run_jobs(jobs)
    scopes = {j.get("run_attempt", 1): flow.instant(j["completed_at"])
              for j in jobs if j.get("name") == "Change scope" and
              j.get("conclusion") == "success" and j.get("completed_at")}
    minutes, waits, unknown, cancelled = 0.0, [], 0, 0
    steps_complete = True
    wait_by_os = {os: {"values": [], "unknown": 0, "cancelled": 0} for os in ("ubuntu", "macos", "windows")}
    job_minutes, job_complete = 0.0, True
    wall = None
    groups = {}
    unmapped = {}
    gate_failures = 0
    for job in jobs:
        name = job.get("name") or ""
        conclusion = job.get("conclusion")
        if conclusion in ("failure", "timed_out", "startup_failure"):
            group = routing_job_group(name)
            if group == "Other":
                if name:
                    unmapped[name] = unmapped.get(name, 0) + 1
                group = "unmappedJob" if name else "missingName"
            if group == "CI Success":
                gate_failures += 1
            else:
                groups[group] = groups.get(group, 0) + 1
        if name == "CI Success" and job.get("run_attempt", 1) == 1 and conclusion == "success":
            if job.get("completed_at"):
                wall = measure._duration(run.get("created_at"), job["completed_at"])
        if conclusion == "skipped":
            continue
        duration = measure._duration(job.get("started_at"), job.get("completed_at"))
        if duration is None:
            job_complete = False
        else:
            job_minutes += duration
        steps = [s for s in job.get("steps") or [] if s.get("started_at") and
                 s.get("completed_at") and s.get("conclusion") != "skipped"]
        if job.get("runner_id") and steps:
            seconds = (flow.instant(max(s["completed_at"] for s in steps)) -
                       flow.instant(min(s["started_at"] for s in steps))).total_seconds()
            if seconds < 0:
                steps_complete = False
            else:
                minutes += seconds / 60
        elif conclusion != "cancelled":
            # A job can have valid execution timestamps without step details.
            steps_complete = False
        if name in flow.BUILD_LABELS:
            os = next(k for k in wait_by_os if k in name)
            wait = flow.build_wait(job, scopes.get(job.get("run_attempt", 1)), now)
            if wait and wait[0] == "allocated":
                waits.append(round(wait[1] * 60, 4))
                wait_by_os[os]["values"].append(round(wait[1] * 60, 4))
            elif wait and wait[0] == "cancelled":
                cancelled += 1
                wait_by_os[os]["cancelled"] += 1
            else:
                unknown += 1
                wait_by_os[os]["unknown"] += 1
    return {"execution_scope": execution_scope(jobs),
            "minutes": round(minutes, 4) if steps_complete else None,
            "job_minutes": round(job_minutes, 3) if job_complete else None,
            "wait": waits, "wait_by_os": wait_by_os, "wait_unknown": unknown, "failed_groups_version": 4,
            "unmapped_failures": unmapped,
            "gate_failures": gate_failures,
            "wait_cancelled": cancelled, "wall": wall, "failed_groups": groups}


def execution_scope(jobs):
    """Describe observed job families, independently of the changed-path scope."""
    names = sorted({j.get("name") or "" for j in jobs
                    if j.get("started_at") and j.get("conclusion") not in ("skipped", None)})
    product = [n for n in names if n in flow.BUILD_LABELS or
               n.startswith(("Test Suite (", "Clippy", "Rustfmt", "SQL transaction model",
                             "Code Coverage", "v0.8 Implementation Surface Contract"))]
    process = [n for n in names if n == "Process contract"]
    # A cancelled job may have started. This describes execution, not success.
    if product:
        return {"kind": "product_jobs", "evidence": product}
    if process:
        return {"kind": "process_jobs", "evidence": process}
    return {"kind": "unknown", "evidence": [], "reason": "no_recognized_started_jobs"}


def collect_ci(fetch, old, now, budget=100):
    rows, full = ci_inventory(fetch, now)
    previous = old.get("runs", {})
    runs = {}
    remaining, scope_budget = budget, 80

    def needs_names(facts):
        groups = facts.get("failed_groups") or {}
        return "Other" in groups or ("unmappedJob" in groups and not facts.get("unmapped_failures"))

    def priority(row):
        facts = previous.get(str(row.get("id")), {}).get("facts") or {}
        created = row.get("created_at") or ""
        return (created >= stamp(now - timedelta(days=8)) and needs_names(facts), created)

    for run in sorted(rows, key=priority, reverse=True):
        rid, sha = run.get("id"), run.get("head_sha")
        if not isinstance(rid, int) or not measure.valid_sha(sha):
            full = False
            continue
        attempt = run.get("run_attempt", 1)
        cached = previous.get(str(rid), {})
        same = cached.get("sha") == sha and cached.get("attempt") == attempt
        scope = cached.get("scope", "unknown") if same else "unknown"
        facts = cached.get("facts") if same and cached.get("status") == "completed" else None
        recent = (run.get("created_at") or "") >= stamp(now - timedelta(days=8))
        needs_detail = not facts or any(k not in facts for k in ("failed_groups", "job_minutes", "wait_by_os"))
        needs_detail |= bool(facts and (facts.get("job_minutes") is None or "execution_scope" not in facts))
        # Re-fetch ambiguous legacy groups before routine cache refreshes.
        ambiguous = recent and facts and needs_names(facts)
        needs_detail |= bool(ambiguous)
        prs = [p for p in run.get("pull_requests") or [] if isinstance(p.get("number"), int)]
        pr = prs[0] if len(prs) == 1 else {}
        def due(key):
            value = cached.get(key) if same else None
            return not value or (now - flow.instant(value)).total_seconds() >= 21600
        scope_reason = cached.get("scope_reason") if same else None
        scope_checked = cached.get("scope_checked_at") if same else None
        facts_checked = cached.get("facts_checked_at") if same else None
        if run.get("event") == "pull_request" and scope == "unknown" and scope_budget > 0 and due("scope_checked_at"):
            scope_budget -= 1
            scope_checked = stamp(now)
            try:
                scope, scope_reason = slices.run_scope_evidence(fetch, run)
            except ERRORS:
                scope_reason = "lookup_failed"
        if run.get("status") == "completed" and needs_detail and remaining > 0 and (ambiguous or due("facts_checked_at")):
            remaining -= 1
            facts_checked = stamp(now)
            try:
                detailed = ci_facts(fetch, run, now)
                if detailed is not None:
                    facts = detailed
            except ERRORS:
                pass
        runs[str(rid)] = {"id": rid, "attempt": attempt, "sha": sha, "created": run.get("created_at"),
                          "event": run.get("event"), "status": run.get("status"),
                          "conclusion": run.get("conclusion"), "scope": scope,
                          "scope_reason": scope_reason, "pr": pr.get("number"), "branch": run.get("head_branch"),
                          "base": (pr.get("base") or {}).get("ref"),
                          "facts": facts, "scope_checked_at": scope_checked, "facts_checked_at": facts_checked}
    # An incomplete inventory cannot justify deleting previously observed rows.
    if not full:
        runs = {**previous, **runs}
    missing = sum(r["status"] == "completed" and r.get("facts") is None for r in runs.values())
    missing_job_time = sum(r["status"] == "completed" and
                           (r.get("facts") or {}).get("job_minutes") is None for r in runs.values())
    unknown = sum(r.get("event") == "pull_request" and r.get("scope") == "unknown" for r in runs.values())
    return {"runs": runs, "complete": full, "coverage": {"facts": missing == 0, "job_time": missing_job_time == 0,
                                                        "scope": unknown == 0},
            "missing_facts": missing, "unknown_scope": unknown, "through": stamp(now)}


def collect_prs(fetch, old, now):
    cutoff = stamp(now - timedelta(days=91))
    result = {"prs": {}, "issues": {}, "complete": {}}
    raw_prs = {}
    for name, endpoint in (("issues", "issues"), ("prs", "pulls")):
        recent, full = inventory(fetch, f"{endpoint}?state=all&sort=updated&direction=desc", cutoff=cutoff, limit=30)
        opened, open_full = inventory(fetch, f"{endpoint}?state=open", limit=30)
        rows = {r["number"]: r for r in recent + opened if isinstance(r.get("number"), int)
                and (name != "issues" or "pull_request" not in r)}
        result["complete"][name] = full and open_full
        if name == "issues":
            result["issues"] = {str(n): slices.issue_record(r) for n, r in rows.items()}
        else:
            raw_prs = rows
    issues = result["issues"]
    size_budget = 80
    previous_prs = old.get("prs", {})
    for number, pr in raw_prs.items():
        for ref in slices.links(pr.get("body")):
            key = str(ref["number"])
            if ref["kind"] in ("tracker", "closes") and key not in issues:
                try:
                    item = fetch(f"issues/{key}")
                    if "pull_request" not in item:
                        issues[key] = slices.issue_record(item)
                except ERRORS:
                    pass
        cached = previous_prs.get(str(number), {})
        size = cached.get("change_size") if cached.get("head") == (pr.get("head") or {}).get("sha") else None
        if pr.get("merged_at") and size is None and size_budget > 0:
            size_budget -= 1
            try:
                detail = fetch(f"pulls/{number}")
                if (detail.get("head") or {}).get("sha") == (pr.get("head") or {}).get("sha"):
                    fields = ("additions", "deletions", "changed_files")
                    if all(type(detail.get(k)) is int and detail[k] >= 0 for k in fields):
                        size = {k: detail[k] for k in fields}
            except ERRORS:
                pass
        result["prs"][str(number)] = {
            "change_size": size,
            "number": number, "title": (pr.get("title") or "")[:160],
            "created": pr.get("created_at"), "updated": pr.get("updated_at"),
            "merged": pr.get("merged_at"), "state": pr.get("state"), "draft": bool(pr.get("draft")),
            "base": (pr.get("base") or {}).get("ref"), "head": (pr.get("head") or {}).get("sha"),
            "merge_sha": pr.get("merge_commit_sha") if pr.get("merged_at") else None,
            "pr_labels": slices.labels(pr), **slices.attribution(pr, issues)}
    result["gates"] = slices.release_gates(fetch, issues)
    result["through"] = stamp(now)
    return result


def collect_reviews(fetch, old, now):
    rows, full = inventory(fetch, "pulls?state=open", limit=30)
    previous = old.get("reviews", {})
    reviews, budget = {}, 80
    for pr in sorted(rows, key=lambda r: ((previous.get(str(r["number"])) or {}).get("checked_at") or "",
                                          r.get("updated_at") or "")):
        key = str(pr["number"])
        cached = previous.get(key, {})
        if cached.get("updated") == pr.get("updated_at") and cached.get("checked_at"):
            age = (now - flow.instant(cached["checked_at"])).total_seconds()
            if 0 <= age < (900 if cached.get("state") == "unknown" else 7200):
                reviews[key] = cached
                continue
        if budget <= 0:
            reviews[key] = {"updated": pr.get("updated_at"), "checked_at": None,
                            "state": "unknown", "requested_at": None}
            continue
        budget -= 1
        state = slices.review_state(pr, fetch)
        reviews[key] = {"updated": pr.get("updated_at"), "checked_at": stamp(now), **state}
    if not full:
        reviews = {**previous, **reviews}
    return {"reviews": reviews, "complete": full, "through": stamp(now)}


def collect_interventions(fetch, old, now):
    events = measure.collect_interventions(measure.LimitedFetch(fetch, 180), old.get("events", []), now)
    # Targets describe the issue's intended measurements, not an observed effect.
    config = json.loads(Path(__file__).with_name("flow-intervention-targets.json").read_text(encoding="utf-8"))
    if config.get("schema") != "flow-intervention-targets-v1":
        raise ValueError("Invalid intervention targets")
    targets = config["issues"]
    plans = json.loads(Path(__file__).with_name("flow-issue-measures.json").read_text(encoding="utf-8"))["issues"]
    output = []
    for event in events:
        item = dict(event)
        refs = []
        for number in event.get("references", [])[:5]:
            try:
                issue = fetch(f"issues/{number}")
                if "pull_request" in issue:
                    continue
                paragraphs = (issue.get("body") or "").strip().split("\n\n")
                body = next((p for p in paragraphs if p.strip() and not p.lstrip().startswith(("#", "<", "```"))), "")
                summary = " ".join(body.replace("#", "").split())[:240]
                refs.append({"number": number, "title": (issue.get("title") or "")[:160], "summary": summary,
                             "development_process": any(x.get("name") == "development-process" for x in issue.get("labels", [])),
                             "url": f"https://github.com/alopex-db/alopex/issues/{number}"})
            except ERRORS:
                refs.append({"number": number, "title": None,
                             "url": f"https://github.com/alopex-db/alopex/issues/{number}"})
        item["issues"] = refs
        matched = [n for n in event.get("references", []) if str(n) in targets]
        labeled = [r["number"] for r in refs if r.get("development_process")]
        declared = [t for t in item.get("declared_targets") or []
                    if t in ("merge", "effort", "wait", "failure", "routing")]
        issue_targets = {str(n): targets[str(n)] for n in matched}
        confirmed = {t for n in matched for t in targets[str(n)]
                     if t in ("merge", "effort", "wait", "failure", "routing")}
        confirmed.update(t for t in item.get("declared_targets") or []
                         if t in ("merge", "effort", "wait", "failure", "routing"))
        item["targets"] = sorted(confirmed or set(item.get("suggested_targets") or []))
        item["target_basis"] = "declared" if confirmed else "candidate"
        item["target_issues"] = matched
        if len(labeled) == 1 and declared and str(labeled[0]) not in issue_targets:
            issue_targets[str(labeled[0])] = declared
            item["target_issues"] = sorted(set(matched + labeled))
        item["issue_targets"] = issue_targets
        output.append(item)
    tracked = []
    for page in range(1, 11):
        rows = fetch(f"issues?state=all&labels=development-process&per_page=100&page={page}")
        if not isinstance(rows, list):
            raise ValueError("Development process issue inventory unavailable")
        for issue in rows:
            if "pull_request" not in issue:
                number = issue["number"]
                tracked.append({"number": number, "title": (issue.get("title") or "")[:160],
                                "summary": issue_summary(issue.get("body") or ""),
                                "reported_tables": reported_tables(issue.get("body") or ""),
                                "url": f"https://github.com/alopex-db/alopex/issues/{number}"})
        if len(rows) < 100:
            break
    else:
        raise ValueError("Development process issue inventory exceeds collection limit")
    for issue in tracked:
        issue["measurement_plan"] = plans.get(str(issue["number"]))
    evidence = issue_evidence.collect(fetch, old.get("issue_evidence", {}), now, inventory)
    return {"events": enrich_issue_changes(fetch, tracked, output, targets), "tracked_issues": tracked,
            "issue_evidence": evidence, "through": stamp(now)}
def issue_summary(body):
    paragraphs = body.strip().split("\n\n")
    return next((" ".join(p.split())[:600] for p in paragraphs
                 if p.strip() and not p.lstrip().startswith(("#", "<", "```", "|"))), "")


def reported_tables(body):
    """Preserve explicitly reported before/after tables from the issue."""
    tables = []
    lines = body.splitlines()
    for index in range(len(lines) - 2):
        header = lines[index].strip()
        separator = lines[index + 1].strip()
        if not (header.startswith("|") and separator.startswith("|")
                and re.fullmatch(r"[\s|:-]+", separator)
                and re.search(r"baseline|変更前|基準", header, re.I)):
            continue
        rows = [[cell.strip() for cell in header.strip("|").split("|")]]
        for line in lines[index + 2:index + 10]:
            if not line.strip().startswith("|"):
                break
            rows.append([cell.strip() for cell in line.strip().strip("|").split("|")])
        if len(rows) > 1:
            tables.append(rows)
    return tables[:3]


def enrich_issue_changes(fetch, tracked, events, targets):
    """Follow labeled issues to their merged PRs, including older changes."""
    by_number = {event["number"]: event for event in events}
    for issue in tracked:
        number = issue["number"]
        timeline, complete = inventory(fetch, f"issues/{number}/timeline", limit=10)
        if not complete:
            raise ValueError("Incomplete issue timeline")
        for entry in timeline:
            source = (entry.get("source") or {}).get("issue") or {}
            repository = source.get("repository_url")
            if repository and repository.lower() != "https://api.github.com/repos/alopex-db/alopex":
                continue
            if "pull_request" not in source or not isinstance(source.get("number"), int):
                continue
            pr_number = source["number"]
            pr = fetch(f"pulls/{pr_number}")
            if not pr.get("merged_at"):
                continue
            body = pr.get("body") or ""
            declaration = re.search(r"(?im)^Flow-Metrics:\s*([a-z, -]+)\s*$", body)
            event_tables = reported_tables(body)
            allowed = {"merge", "effort", "wait", "failure", "routing"}
            declared = sorted(set(re.split(r"[ ,]+", declaration.group(1).lower().strip())) & allowed) if declaration else []
            event = by_number.setdefault(pr_number, {
                "number": pr_number, "sha": pr.get("merge_commit_sha"), "merged": pr["merged_at"],
                "title": (pr.get("title") or "")[:160], "references": [], "issues": [],
                "declared_targets": declared, "targets": [], "target_issues": [],
                "issue_targets": {}, "target_basis": "candidate"})
            event["summary"] = issue_summary(body)
            if number not in event.setdefault("references", []):
                event["references"].append(number)
            if not any(i["number"] == number for i in event.setdefault("issues", [])):
                event["issues"].append(issue)
            metrics = targets.get(str(number), declared)
            if metrics:
                event.setdefault("issue_targets", {})[str(number)] = metrics
                event["target_issues"] = sorted(set(event.get("target_issues", []) + [number]))
                event["targets"] = sorted(set(event.get("targets", []) + metrics))
                event["target_basis"] = "declared"
            if event_tables:
                event["reported_tables"] = event_tables
    return sorted(by_number.values(), key=lambda e: e["merged"], reverse=True)

def collect_dependencies(fetch, old, now):
    head = fetch("branches/main")["commit"]["sha"]
    if not measure.valid_sha(head):
        raise ValueError("Invalid main SHA")
    return {"head": head, "history": measure.collect_dependencies(measure.LimitedFetch(fetch, 150),
                                                                  old.get("history", []), head),
            "through": stamp(now)}


def human_review_evidence(reviews, complete, author):
    """Count submitted human reviews, not inferred conversations or severity."""
    fields = ("human_review_submissions", "observed_change_requests", "returned_revisions")
    if not complete or not author:
        return dict.fromkeys(fields)
    author = (author or "").casefold()
    human = [r for r in reviews if (r.get("user") or {}).get("type") == "User"
             and ((r.get("user") or {}).get("login") or "").casefold() not in ("", author)
             and r.get("state") in ("APPROVED", "CHANGES_REQUESTED")]
    returns = [r for r in human if r["state"] == "CHANGES_REQUESTED"]
    revisions = {r["commit_id"] for r in returns if r.get("commit_id")}
    return dict(zip(fields, (len(human), len(returns),
                             len(revisions) if all(r.get("commit_id") for r in returns) else None)))


def pr_cycle_seconds(pr):
    """Elapsed PR creation-to-merge time, never active agent work time."""
    minutes = measure._duration(pr.get("created_at"), pr.get("merged_at"))
    return None if minutes is None else round(minutes * 60)


def work_outcome(pr, reviews, checks):
    """Operational acceptance requires a merge and successful checks on the exact head."""
    head = (pr.get("head") or {}).get("sha")
    author = ((pr.get("user") or {}).get("login") or "").casefold()
    latest = {}
    for review in sorted(reviews, key=lambda r: r.get("submitted_at") or ""):
        user = (review.get("user") or {}).get("login", "").casefold()
        if user and user != author and review.get("commit_id") == head:
            if review.get("state") in ("APPROVED", "CHANGES_REQUESTED", "DISMISSED"):
                latest[user] = review["state"]
    # A rerun supersedes the earlier result for the same app and check name.
    # Keep distinct unnamed checks separate and never infer success from skips.
    newest = {}
    for i, check in enumerate(checks):
        if check.get("head_sha") != head:
            continue
        key = ((check.get("app") or {}).get("id"), check.get("name") or ("unnamed", i))
        order = (check.get("started_at") or "", check.get("id") or 0)
        if key not in newest or order > newest[key][0]:
            newest[key] = (order, check)
    current = [entry[1] for entry in newest.values() if entry[1].get("conclusion") != "skipped"]
    passed = bool(current) and all(c.get("status") == "completed" and
                                    c.get("conclusion") == "success" for c in current)
    if pr.get("merged_at") and passed and "CHANGES_REQUESTED" not in latest.values():
        return "accepted"
    if pr.get("state") == "closed" and not pr.get("merged_at"):
        return "rejected"
    return "pending"


def collect_local(fetch, old, now, download=None):
    head = fetch("branches/main")["commit"]["sha"]
    if not measure.valid_sha(head):
        raise ValueError("Invalid main SHA")
    # Explicit, reviewed work records at the pinned product commit only.
    # Missing source is not evidence of zero work.
    from flow_work_evidence import validate_work_record
    work = {"status": "unavailable", "reason": "source_unavailable_or_invalid", "records": []}
    try:
        source = fetch(f"contents/.github/flow-work-evidence.json?ref={head}")
        import base64
        payload = json.loads(base64.b64decode(source["content"]))
        records = [validate_work_record(r) for r in payload["records"]]
        if any(r.get("repository", "alopex-db/alopex") != "alopex-db/alopex" for r in records):
            raise ValueError("Foreign work repository")
        keys = [(r["work_id"], r["attempt_id"]) for r in records]
        if len(set(keys)) != len(keys):
            raise ValueError("Duplicate work attempts")
        work = {"status": "ok", "source_sha": head, "records": records}
    except (KeyError, ValueError, TypeError, *ERRORS):
        # Explicit PR evidence is a second published source. Never infer agents
        # from authors or providers. Only merged PRs with a structured block qualify.
        records, invalid, inventory_prs = [], 0, []
        try:
            for page in range(1, 4):
                batch = fetch(f"pulls?state=all&sort=updated&direction=desc&per_page=100&page={page}")
                inventory_prs.extend(batch)
                for pr in batch:
                    match = re.search(r"```flow-work-evidence\s*\n(.*?)\n```", pr.get("body") or "", re.S)
                    if not match:
                        continue
                    try:
                        row = validate_work_record(json.loads(match.group(1)))
                        if row.get("repository", "alopex-db/alopex") != "alopex-db/alopex":
                            raise ValueError("Foreign work repository")
                        sha = pr["head"]["sha"]
                        pr = fetch(f"pulls/{pr['number']}")
                        if pr["head"]["sha"] != sha:
                            invalid += 1
                            continue
                        reviews, complete = inventory(fetch, f"pulls/{pr['number']}/reviews")
                        checks, checks_complete = inventory(fetch, f"commits/{sha}/check-runs", "check_runs")
                        pr_commit_shas = list(row.get("commit_shas") or [])
                        try:
                            pr_commits = fetch(f"pulls/{pr['number']}/commits?per_page=100")
                            if isinstance(pr_commits, list):
                                for item in pr_commits:
                                    csha = item.get("sha")
                                    if isinstance(csha, str) and csha not in pr_commit_shas:
                                        pr_commit_shas.append(csha)
                        except ERRORS:
                            pass
                        outcome = work_outcome(pr, reviews, checks) if complete and checks_complete else "pending"
                        records.append(dict(row, pr=pr["number"], sha=sha,
                            repository="alopex-db/alopex", title=(pr.get("title") or "")[:160],
                            url=f"https://github.com/alopex-db/alopex/pull/{pr['number']}",
                            merge_sha=pr.get("merge_commit_sha") if pr.get("merged_at") else None,
                            commit_shas=pr_commit_shas or None,
                            **human_review_evidence(reviews, complete, (pr.get("user") or {}).get("login")),
                            reported_result=row.get("acceptance_result"), acceptance_result=outcome,
                            pr_cycle_seconds=pr_cycle_seconds(pr),
                            acceptance_basis=("merged_ci" if outcome == "accepted" else
                                              "closed_unmerged" if outcome == "rejected" else "pending_evidence"),
                            review_rounds=len([r for r in reviews if r.get("state") in ("APPROVED", "CHANGES_REQUESTED")]),
                            changed_lines=(pr.get("additions") + pr.get("deletions")
                                           if isinstance(pr.get("additions"), int) and isinstance(pr.get("deletions"), int) else None),
                            changed_files=pr.get("changed_files")))
                    except (KeyError, ValueError, TypeError):
                        invalid += 1
                if len(batch) < 100:
                    break
            keys = [(r["work_id"], r["attempt_id"]) for r in records]
            if len(keys) != len(set(keys)):
                raise ValueError("Duplicate work attempts")
            for row in records:
                refs = []
                for other in inventory_prs:
                    if other["number"] == row["pr"] or not other.get("merged_at"):
                        continue
                    pattern = rf"(?im)^\s*(reverts|follow-up to)\s+(?:#{row['pr']}\b|{re.escape(row['sha'])}\b)"
                    match = re.search(pattern, other.get("body") or "")
                    if match:
                        refs.append({"pr": other["number"], "kind": match.group(1).lower(),
                                     "merged_at": other["merged_at"]})
                row["observed_followup"] = refs
            work = {"status": "ok", "source": "pr_bodies", "records": records,
                    "invalid": invalid, "inventory_limit": 300,
                    "inventory_count": len(inventory_prs),
                    "recorded_prs": len({r["pr"] for r in records})}
            recorded = {r["pr"] for r in records}
            daily = {}
            for pr in inventory_prs:
                date = (pr.get("created_at") or "")[:10]
                if date:
                    bucket = daily.setdefault(date, {"total": 0, "recorded": 0})
                    bucket["total"] += 1
                    bucket["recorded"] += int(pr["number"] in recorded)
            work["daily"] = daily
            from flow_work_history import work_history
            previous = old.get("work_evidence", {}).get("history", {})
            work["history"], work["periods"] = work_history(previous, inventory_prs, records, now)
        except ERRORS:
            pass
    result = {"work_evidence": work, "records": measure.collect_local(measure.LimitedFetch(fetch, 150), head,
                                             old.get("records", []), download),
            "head": head, "through": stamp(now)}
    # Actions may refresh PR evidence without access to private usage sources.
    # Keep prior usage only where identity, PR/SHA and exact scope still match.
    from flow_usage_enrichment import refresh_local_data
    return refresh_local_data(result, old, now, scan_t3=False)


def timeline_projection(rows, author=None):
    """Keep public event times and categories, omitting actor identities and bodies."""
    events = []
    for row in rows:
        event = row.get("event")
        at = row.get("created_at")
        value = None
        if event == "reviewed":
            user = row.get("user") or {}
            if not author or user.get("type") != "User" or (user.get("login") or "").casefold() == author.casefold():
                continue
            at = row.get("submitted_at") or at
            value = row.get("state")
            if value not in ("APPROVED", "CHANGES_REQUESTED", "COMMENTED"):
                continue
        elif event in ("labeled", "unlabeled"):
            value = (row.get("label") or {}).get("name")
        elif event in ("milestoned", "demilestoned"):
            value = (row.get("milestone") or {}).get("title")
        elif event not in ("ready_for_review", "converted_to_draft", "review_requested",
                           "review_request_removed", "closed", "reopened", "merged"):
            continue
        if not at:
            continue
        try:
            flow.instant(at)
        except (TypeError, ValueError, AttributeError):
            continue
        entry = {"at": at, "kind": event}
        if isinstance(value, str):
            entry["value"] = value[:120]
        events.append(entry)
    return sorted(events, key=lambda e: e["at"])


def collect_lifecycle(fetch, old, now, pr_data):
    if not pr_data.get("complete"):
        return {"prs": old.get("prs", {}), "issues": old.get("issues", {}),
                "complete": False, "through": stamp(now)}
    cutoff = (now.date() - timedelta(days=30)).isoformat()
    output, remaining = {}, 160
    complete = all(pr_data["complete"].values())
    for kind in ("prs", "issues"):
        previous, result = old.get(kind, {}), {}
        records = [r for r in pr_data.get(kind, {}).values() if r.get("state") == "open" or
                   (r.get("merged") or r.get("closed") or "") >= cutoff]
        for row in sorted(records, key=lambda r: (not bool(previous.get(str(r["number"]))),
                               r.get("state") == "open", r.get("updated") or ""), reverse=True):
            key = str(row["number"])
            cached = previous.get(key, {})
            if cached.get("updated") == row.get("updated") and cached.get("complete"):
                result[key] = cached
                continue
            if remaining <= 0:
                complete = False
                if cached:
                    result[key] = cached
                continue
            remaining -= 1
            try:
                author = None
                if kind == "prs":
                    pr = fetch(f"pulls/{key}")
                    author = ((pr.get("user") or {}).get("login") or "").strip()
                    if not author:
                        raise ValueError("PR author unavailable")
                events, full = slices.pages(fetch, f"issues/{key}/timeline")
                result[key] = {"updated": row.get("updated"), "complete": full,
                               "events": timeline_projection(events, author)}
                complete &= full
            except ERRORS:
                complete = False
                if cached:
                    result[key] = cached
        output[kind] = result
    return {**output, "complete": complete, "through": stamp(now)}


def collect_owners(fetch, old, now, download, ci_data):
    """Read only public, source-matched build-owner artifact aggregates."""
    if not download or not ci_data.get("complete"):
        return {"runs": old.get("runs", {}), "complete": False, "through": stamp(now)}
    rows = sorted((r for r in ci_data.get("runs", {}).values()
                   if r.get("event") == "pull_request" and r.get("created") and r["created"][:10] < now.date().isoformat()),
                  key=lambda r: (r["created"], r["id"]), reverse=True)
    chosen, unknown = [], False
    for run in rows:
        if run.get("scope") == "unknown":
            unknown = True
        if run.get("scope") == "product":
            chosen.append(run)
        if len(chosen) == 20:
            break
    previous, result, budget = old.get("runs", {}), {}, 8
    for run in chosen:
        key, sha = str(run["id"]), run["sha"]
        cached = previous.get(key, {})
        same = cached.get("sha") == sha and cached.get("attempt") == run.get("attempt")
        item = cached if same else {"id": run["id"], "sha": sha, "attempt": run.get("attempt"),
                                   "created": run["created"], "owners": None}
        if item.get("owners") is None and budget:
            budget -= 1
            owners, incomplete = measure.read_owner_evidence(fetch, download, run["id"], sha)
            if not incomplete:
                item = {**item, "owners": owners}
        result[key] = item
    return {"runs": result, "complete": len(chosen) == 20 and not unknown and
            all(r.get("owners") is not None for r in result.values()), "through": stamp(now)}


def collect_resources(fetch, old, now, ci_data=None):
    caches, cache_full = inventory(fetch, "actions/caches", "actions_caches", limit=30)
    if any(type(x.get("size_in_bytes")) is not int or x["size_in_bytes"] < 0 for x in caches):
        raise ValueError("Invalid byte counts")
    # A repository-wide artifact inventory grows past any fixed page cap, so
    # it can never complete. Read artifacts per run for the latest 20 product
    # PR runs the card compares; completeness means that window was read.
    ci = ci_data or {}
    rows = sorted((r for r in ci.get("runs", {}).values()
                   if r.get("event") == "pull_request" and r.get("created")
                   and r["created"][:10] < now.date().isoformat()),
                  key=lambda r: (r["created"], r.get("id") if isinstance(r.get("id"), int) else 0),
                  reverse=True)
    chosen, window_unknown = [], not ci.get("complete")
    for run in rows:
        if run.get("scope") not in ("product", "process"):
            window_unknown = True
            continue
        if run.get("scope") == "product":
            chosen.append(run)
        if len(chosen) == 20:
            break
    by_run, artifact_count = {}, 0
    artifact_complete = not window_unknown and len(chosen) == 20
    for run in chosen:
        rid, sha = run.get("id"), run.get("sha")
        if not isinstance(rid, int) or not measure.valid_sha(sha):
            artifact_complete = False
            continue
        try:
            items = measure._pages(fetch, f"actions/runs/{rid}/artifacts", "artifacts", limit=3)
        except ERRORS:
            artifact_complete = False
            continue
        total, count, valid_run = 0, 0, True
        for item in items:
            size = item.get("size_in_bytes")
            source = item.get("workflow_run") or {}
            if type(size) is not int or size < 0 or (
                    source and (source.get("id") != rid or source.get("head_sha") != sha)):
                valid_run = False
                break
            if not item.get("expired"):
                total += size
                count += 1
        if not valid_run:
            artifact_complete = False
            continue
        by_run[str(rid)] = {"sha": sha, "bytes": total}
        artifact_count += count
    if len(by_run) != len(chosen):
        artifact_complete = False
    current = {"at": stamp(now), "cache_bytes": sum(x["size_in_bytes"] for x in caches) if cache_full else None,
               "cache_count": len(caches) if cache_full else None,
               "artifact_bytes": sum(entry["bytes"] for entry in by_run.values())
               if artifact_complete else None,
               "artifact_count": artifact_count if artifact_complete else None}
    history = [r for r in old.get("history", []) if r.get("at") != current["at"]
               and r.get("at", "") >= stamp(now - timedelta(days=91))]
    history.append(current)
    return {"current": current, "history": history, "by_run": by_run, "artifact_complete": artifact_complete,
            "complete": cache_full and artifact_complete,
            "through": stamp(now)}


def routing_job_group(name):
    for label in ("release-reuse / Verify published main merge", "PR package owner", "HNSW public harness contract", "v0.8 Implementation Surface Contract",
                  "CI Success", "Process contract", "Change scope"):
        if name == label or name.startswith(label + " ("):
            return label
    return flow.failed_job_group(name)


def push_sha(value):
    return measure.valid_sha(value) and value != "0" * 40


def scope_inputs(fetch, job):
    """Read only runner-stamped environment fields from the run-bound scope job."""
    if not hasattr(fetch, "job_log") or not job.get("id"):
        return None, None
    try:
        raw = fetch.job_log(job["id"])
    except ERRORS:
        return None, None
    fields = re.findall(rb"(?m)^\d{4}-\d\d-\d\dT[\d:.]+Z   (EVENT_NAME|PUSH_BEFORE_SHA|RELEASE_REUSE): ([^\r\n]*)\r?$", raw)
    def unique(key):
        values = [v for k, v in fields if k == key]
        return values[0] if len(values) == 1 else None
    if unique(b"EVENT_NAME") != b"push":
        return None, None
    before = (unique(b"PUSH_BEFORE_SHA") or b"").decode("ascii", "replace")
    return before if push_sha(before) else None, unique(b"RELEASE_REUSE")


def declaration(fetch, sha):
    commit = fetch(f"commits/{sha}")
    if commit.get("sha") != sha or len(commit.get("parents", [])) not in (1, 2):
        raise ValueError("Unbound commit")
    if len(commit["parents"]) == 2:
        tip = commit["parents"][1]["sha"]
        if not push_sha(tip):
            raise ValueError("Invalid merge tip")
        commit = fetch(f"commits/{tip}")
        if commit.get("sha") != tip:
            raise ValueError("Unbound merge tip")
    lines = [line for line in commit["commit"]["message"].splitlines() if line.startswith("Verification-Domains:")]
    if not lines:
        return [], "declaration_missing"
    if len(lines) != 1 or not re.fullmatch(r"Verification-Domains: [a-z0-9:_-]+(,[a-z0-9:_-]+)*", lines[0]):
        return [], "declaration_invalid"
    domains = lines[0].split(" ", 1)[1].split(",")
    return (sorted(domains), None) if len(set(domains)) == len(domains) else ([], "declaration_invalid")


def process_paths(files, mode):
    """Conservative common subset of both selectors. Include both sides of renames."""
    domains = set()
    for file in files:
        status = file.get("status")
        if status not in ("added", "removed", "modified", "renamed"):
            return None
        paths = [file["filename"]]
        if status == "renamed":
            paths.append(file["previous_filename"])
        for path in paths:
            if path.startswith(".github/workflows/"):
                name = path.rsplit("/", 1)[-1]
                if name.startswith("issue681-"):
                    return None
                if name in ("ci.yml", "trusted-security-audit.yml"):
                    domains.update(("ci", "security"))
                elif name.startswith("release-") or name in (
                        "release.yml", "alopex-py-release.yml", "published-main-reuse.yml",
                        "public-release-verification.yml", "public-release-embedded-recheck.yml", "publish-public-report.yml"):
                    domains.add("release")
                else:
                    domains.add("ci")
            elif path.startswith(("scripts/ci/", ".githooks/")):
                domains.add("ci")
                if mode == "component" and path.startswith("scripts/ci/test_"):
                    domains.add("test:ci")
            elif path.startswith("scripts/release/") and path != "scripts/release/parser_asset_manifest.py":
                domains.add("release")
                if mode == "component" and path.startswith("scripts/release/tests/"):
                    domains.add("test:release")
            elif path.startswith(("docs/", "docs-internal/")) or path in ("README.md", "CHANGELOG.md", "RELEASING.md", "LICENSE"):
                domains.add("docs")
            elif path == "scripts/verify-development.py":
                domains.add("harness")
            else:
                return None
    return domains


def historical_route(files, version, contract, classifier):
    """Replay only reviewed path rules. Never execute code from the compared commit."""
    mode = version["mode"]
    paths = set()
    for file in files:
        status = file.get("status")
        if status not in ("added", "removed", "modified", "renamed"):
            return None
        if status == "renamed":
            # The earliest shell used name-only with Git's default rename detection.
            # A GitHub rename cannot prove which names Git emitted in that checkout.
            if mode == "shell-basic":
                return None
            paths.add(file["previous_filename"])
        paths.add(file["filename"])
    if not paths or not all(isinstance(path, str) and path for path in paths):
        return None
    harness = {p for p in paths if p.startswith(("scripts/performance/issue681_",
               "scripts/performance/tests/test_issue681_")) or p in {
                   "scripts/performance/phase_rss.py", "scripts/performance/tests/test_phase_rss.py"}}
    required = ["Change scope", "CI Success"]
    if mode == "python":
        allowed = set(contract["python_process_files"]) | set(version["classifiers"][classifier])
        process = all(p in allowed or p in harness or p.startswith("scripts/parity/runner/") for p in paths)
        if process:
            required.append("Process contract")
    else:
        process = all(p.startswith((".github/workflows/", "scripts/release/", "scripts/parity/",
                                    "formal/release-report/")) or (mode == "shell-scoped" and p in harness)
                      for p in paths)
    if not process:
        # production=true is a routing decision, not a statement about product files.
        return "historical", []
    if mode != "shell-basic":
        if any(p.startswith((".github/workflows/", ".github/actions/", "scripts/ci/")) for p in paths):
            required.append("Security Audit")
        if harness or any(p.startswith(".github/workflows/issue681-") for p in paths):
            required.append("HNSW public harness contract")
    return "process", required


def latest_job_succeeded(jobs, name):
    """Partial reruns leave other jobs at their own last attempt."""
    matches = [job for job in jobs if job.get("name") == name]
    if not matches:
        return False
    attempts = [job.get("run_attempt", 1) for job in matches]
    if any(type(attempt) is not int or attempt < 1 for attempt in attempts):
        return False
    latest = max(attempts)
    # Inspect raw records before timestamp deduplication can hide a conflict.
    return all(job.get("conclusion") == "success" for job in matches if job.get("run_attempt", 1) == latest)


def routing_evidence(fetch, run, jobs, before, contract):
    sha, rid = run.get("head_sha"), run["id"]
    if not push_sha(sha):
        return {"scope_reason": "after_missing", "scope_reasons": ["after_missing"]}
    issues = []
    result = {}
    def read_blob(key, path):
        try:
            blob = fetch(f"contents/{path}?ref={sha}").get("sha")
            if not measure.valid_sha(blob):
                raise ValueError("Missing blob")
            result[key + "_blob"] = blob
        except ERRORS as exc:
            missing = getattr(exc, "status", None) == 404 or str(exc).startswith("GitHub API 404 ")
            issues.append(key + ("_missing" if missing else "_unavailable"))

    read_blob("workflow", ".github/workflows/ci.yml")
    workflow = result.get("workflow_blob")
    version = contract["versions"].get(workflow)
    historical = contract["historical"].get(workflow)
    domains = []
    if historical:
        result["routing_mode"] = historical["mode"]
        for key, path in (("shell", "classify-change-scope.sh"), ("classifier", "classify_change_scope.py"),
                          ("gate", "check_verification_stage.py"), ("intent", "check_process_intent.py")):
            if key not in historical and not (key == "classifier" and historical["mode"] == "python"):
                continue
            read_blob(key, "scripts/ci/" + path)
            blob = result.get(key + "_blob")
            expected = historical["classifiers"] if key == "classifier" else [historical[key]]
            if blob and blob not in expected:
                issues.append(key + "_changed")
    else:
        if not version and workflow:
            issues.append("workflow_changed")
        for key, path in (("selector", "select_verification_domains.py"), ("gate", "check_verification_stage.py")):
            read_blob(key, "scripts/ci/" + path)
            blob = result.get(key + "_blob")
            if blob and blob not in {v[key] for v in ([version] if version else contract["versions"].values())}:
                issues.append(key + "_changed")
        try:
            domains, error = declaration(fetch, sha)
            if error:
                issues.append(error)
        except ERRORS:
            issues.append("declaration_unavailable")
    scope_jobs = [j for j in jobs if j.get("name") == "Change scope"]
    if not jobs:
        issues.append("jobs_unavailable")
    elif any(j.get("run_id") != rid or j.get("head_sha") != sha for j in jobs):
        issues.append("job_mismatch")
    elif not scope_jobs:
        issues.append("scope_failed")
    else:
        if not latest_job_succeeded(scope_jobs, "Change scope"):
            issues.append("scope_failed")
        # A real rerun can have a new start time. Every attempt must still
        # establish the same push base and release reuse condition.
        inputs = {scope_inputs(fetch, job) for job in scope_jobs}
        if len(inputs) != 1:
            issues.append("scope_ambiguous")
        logged, reuse = next(iter(inputs)) if len(inputs) == 1 else (None, None)
        if logged and before and logged != before:
            issues.append("before_conflict")
        elif logged:
            before = logged
            result["before_source"] = "scope_log"
        if historical and not logged:
            issues.append("scope_log_unverified")
        if version and (not logged or reuse != b"false"):
            issues.append("selector_execution_unverified")
    if not push_sha(before) or before == sha:
        issues.append("before_missing")
        result["before"] = None
    else:
        result["before"] = before
    if not issues:
        product = any(d.startswith(("product:", "build:")) for d in domains)
        process = bool(domains) and set(domains).issubset(contract["process_domains"])
        if not historical and not process and not (product and version["mode"] == "component"):
            issues.append("unsupported_domains")
        try:
            diff = fetch(f"compare/{before}...{sha}")
            files = diff["files"]
            if (diff["base_commit"]["sha"] != before or diff["merge_base_commit"]["sha"] != before
                    or diff["status"] != "ahead" or diff["commits"][-1]["sha"] != sha
                    or not isinstance(files, list) or not 0 < len(files) < 300
                    or any(not isinstance(file, dict) for file in files)):
                issues.append("range_unverified")
            elif historical:
                route = historical_route(files, historical, contract, result.get("classifier_blob"))
                if route is None:
                    issues.append("range_unverified")
                else:
                    scope, required = route
                    result["changed_files"] = len(files)
            elif process and process_paths(files, version["mode"]) != set(domains):
                issues.append("range_domains_unverified")
            else:
                result["changed_files"] = len(files)
        except (IndexError, *ERRORS):
            issues.append("range_unavailable")
    if issues:
        return dict(result, scope_reason=issues[0], scope_reasons=issues)
    if not historical:
        scope = "process" if process else "product"
        required = list(contract["process_required"]) if process else ["Change scope", "CI Success"]
        if process and "security" in domains:
            required.append("Security Audit")
    return dict(result, scope=scope,
                scope_basis="historical-paths" if historical else "validated-workflow-domains",
                required=required, missing_required=[name for name in required if not latest_job_succeeded(jobs, name)],
                heavy_started=sum(1 for j in flow._dedup_run_jobs(jobs) if j.get("started_at") and j.get("conclusion") != "skipped"
                                  and routing_job_group(j.get("name") or "") in contract["heavy_jobs"]))


def collect_routing(fetch, old, now):
    """Classify validated domains; retain actual push endpoints when available."""
    contract = json.loads(Path(__file__).with_name("flow-routing-contract.json").read_text(encoding="utf-8"))
    if contract.get("schema") != "flow-routing-contract-v3" or not contract.get("versions") or any(
            not all(map(push_sha, (w, v["selector"], v["gate"]))) or v["mode"] not in ("legacy-process", "component")
            for w, v in contract["versions"].items()):
        raise ValueError("Invalid routing contract")
    for workflow, rule in contract["historical"].items():
        classifiers = rule.get("classifiers", {})
        if (rule["mode"] not in ("shell-basic", "shell-scoped", "python")
                or (rule["mode"] == "python") != bool(classifiers)
                or workflow in contract["versions"]
                or not all(push_sha(v) for v in [workflow, rule["shell"], *classifiers,
                                                 *(rule[k] for k in ("gate", "intent") if k in rule)])):
            raise ValueError("Invalid historical routing contract")
    contract_id = hashlib.sha256(json.dumps(contract, sort_keys=True).encode()).hexdigest()
    try:
        events, event_full = inventory(fetch, "events", limit=3)
    except ERRORS:
        events, event_full = [], False
    pushes = {head: row for head, row in old.get("pushes", {}).items()
              if row["seen"] >= stamp(now - timedelta(days=41))}
    for event in events:
        payload = event.get("payload") or {}
        if event.get("type") == "PushEvent" and payload.get("ref") == "refs/heads/main":
            before, after = payload.get("before"), payload.get("head")
            if push_sha(before) and push_sha(after) and before != after:
                if after in pushes and pushes[after]["before"] != before:
                    before = None  # repeated head, ambiguous baseline
                pushes[after] = {"before": before, "seen": stamp(now)}
    cutoff = (now.date() - timedelta(days=40)).isoformat()
    rows, full = inventory(fetch, f"actions/workflows/ci.yml/runs?event=push&branch=main&created=%3E%3D{cutoff}",
                           "workflow_runs", limit=10)
    records = {}
    for run in rows:
        if run.get("event") != "push" or run.get("head_branch", "main") != "main":
            continue
        sha, rid = run.get("head_sha"), run["id"]
        cached = old.get("runs", {}).get(str(rid), {})
        same_run = cached.get("sha") == sha and cached.get("attempt") == run.get("run_attempt", 1)
        saved = cached.get("before") if cached.get("sha") == sha else None
        before = pushes.get(sha, {}).get("before") or saved
        same = (same_run and cached.get("contract") == contract_id and before == saved
                and run.get("status") == cached.get("status"))
        if (same and push_sha(before) and cached.get("complete") and cached.get("scope_basis") in ("validated-workflow-domains", "historical-paths")
                and "Other" not in cached.get("jobs", {})):
            records[str(rid)] = cached
            continue
        if same and cached.get("scope_reason") and cached.get("checked_at") and (now - flow.instant(cached["checked_at"])).total_seconds() < 21600:
            records[str(rid)] = cached
            continue
        evidence, complete = {}, False
        groups, started = {}, {}
        if not push_sha(sha):
            sha = None
            evidence = {"scope_reason": "after_missing", "scope_reasons": ["after_missing"]}
        elif run.get("status") == "completed":
            jobs = []
            try:
                jobs, complete = inventory(fetch, f"actions/runs/{rid}/jobs?filter=all", "jobs")
                for job in flow._dedup_run_jobs(jobs):
                    name = routing_job_group(job.get("name") or "")
                    state = job.get("conclusion") or "unknown"
                    groups.setdefault(name, {}).setdefault(state, 0)
                    groups[name][state] += 1
                    if job.get("started_at") and state != "skipped":
                        started[name] = started.get(name, 0) + 1
            except ERRORS:
                complete = False
            evidence = routing_evidence(fetch, run, jobs if complete else [], before, contract)
        else:
            evidence = {"scope_reason": "pending"}
        records[str(rid)] = {"id": rid, "sha": sha, "after": sha, "before": before, "scope": "unknown",
                              "scope_basis": "unknown", "contract": contract_id, "attempt": run.get("run_attempt", 1),
                              "created": run.get("created_at"), "status": run.get("status"),
                              "jobs": groups, "started": started, "complete": complete,
                              "checked_at": stamp(now), **evidence}
    if not full:
        for key, cached in old.get("runs", {}).items():
            if key not in records:
                records[key] = cached if cached.get("contract") == contract_id else dict(
                    cached, scope="unknown", scope_basis="unknown", scope_reason="jobs_unavailable",
                    scope_reasons=["jobs_unavailable"])
    unknown = sum(r.get("scope") == "unknown" for r in records.values())
    return {"runs": records, "complete": full, "coverage": {"scope": unknown == 0},
            "unknown_scope": unknown, "pushes": pushes, "push_events_complete": event_full, "through": stamp(now)}


COLLECTORS = {"ci": collect_ci, "prs": collect_prs, "reviews": collect_reviews, "routing": collect_routing,
              "interventions": collect_interventions, "dependencies": collect_dependencies,
              "resources": collect_resources, "local": collect_local}


def inventory_complete(data):
    value = (data or {}).get("complete")
    return value is True or isinstance(value, dict) and bool(value) and all(value.values())


def update(stream, previous, fetch, now, download=None, ci_data=None, pr_data=None):
    # v1 is an initial history source only. The new namespace is always stamped
    # with its own definition and never published back to the legacy path.
    old = previous if (contracts.compatible(previous, stream) or
                       (previous.get("schema") == SCHEMA and previous.get("stream") == stream)) else {}
    data = old.get("data") or {}
    compatible_previous = contracts.compatible(previous, stream)
    last_success = old.get("last_success_at") if compatible_previous else None
    try:
        if stream == "local":
            fresh = collect_local(fetch, data, now, download)
        elif stream == "owners":
            fresh = collect_owners(fetch, data, now, download, ci_data or {})
        elif stream == "lifecycle":
            fresh = collect_lifecycle(fetch, data, now, pr_data or {})
        elif stream == "resources":
            fresh = collect_resources(fetch, data, now, ci_data or {})
        else:
            fresh = COLLECTORS[stream](fetch, data, now)
        partial = fresh.get("complete") is False or (
            isinstance(fresh.get("complete"), dict) and not all(fresh["complete"].values())) or (
            isinstance(fresh.get("coverage"), dict) and not all(fresh["coverage"].values()))
        # A failed inventory must not replace a complete, compatible snapshot.
        # Its observation time remains in data.through, and the attempt is
        # separately visible to the browser.
        retained = compatible_previous and inventory_complete(data) and not inventory_complete(fresh)
        if retained:
            fresh, partial = data, True
        return {"schema": contracts.SCHEMA, "stream": stream, "definition": contracts.definition(stream), "collector": "actions",
                "status": "partial" if partial else "ok",
                "attempted_at": stamp(now), "last_success_at": last_success if partial else stamp(now),
                **({"retained": True} if retained else {}), "data": fresh}
    except ERRORS:
        return {"schema": contracts.SCHEMA, "stream": stream, "definition": contracts.definition(stream), "collector": "actions",
                "status": "error", "attempted_at": stamp(now),
                "last_success_at": last_success, "data": data if compatible_previous else {}}


def bootstrap(stream, root):
    """Reuse published history only where IDs and source revisions match."""
    def read(name):
        try:
            return json.loads((root / name).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
    legacy = read("improvement.json")
    if not legacy:
        legacy = json.loads(Path(__file__).with_name("flow-improvement-seed.json").read_text(encoding="utf-8"))
    if stream == "ci":
        cohorts = read("slice-context.json")
        if cohorts.get("schema") != "flow-slices-v1":
            cohorts = json.loads(Path(__file__).with_name("flow-slices-seed.json").read_text(encoding="utf-8"))
        known = {str(r["id"]): r for r in legacy.get("runs", []) if isinstance(r.get("id"), int)}
        runs = {}
        for key, row in (cohorts.get("runs") or {}).items():
            record = dict(row)
            facts = dict(row["facts"]) if row.get("facts") else None
            other = known.get(key, {})
            if (facts and other.get("sha") == row.get("sha") and
                    other.get("attempts") == row.get("attempt")):
                facts.update(job_minutes=other.get("job_minutes"), wall=other.get("wall"))
            record["facts"] = facts
            runs[key] = record
        data = {"runs": runs}
    elif stream == "owners":
        data = {"runs": {str(r["id"]): {"id": r["id"], "sha": r["sha"], "attempt": r["attempts"],
                "created": r["created"], "owners": r["owners"]} for r in legacy.get("runs", [])
                if r.get("owners") and r.get("id") and r.get("sha") and r.get("attempts")}}
    elif stream == "interventions":
        data = {"events": legacy.get("interventions", [])}
    elif stream == "dependencies":
        data = {"history": legacy.get("dependencies", [])}
    elif stream == "resources":
        history = [{"at": r["date"], "cache_bytes": r["bytes"], "artifact_bytes": None}
                   for r in legacy.get("cache_history", []) if r.get("date") and isinstance(r.get("bytes"), int)]
        data = {"history": history}
    else:
        data = {}
    return {"schema": SCHEMA, "stream": stream, "data": data}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--stream", choices=STREAMS, required=True)
    parser.add_argument("--data-dir", type=Path, required=True)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    path = args.data_dir / contracts.filename(args.stream)
    legacy = args.data_dir.parent / "v1" / (args.stream + ".json")
    previous = (json.loads(path.read_text(encoding="utf-8")) if path.exists() else
                json.loads(legacy.read_text(encoding="utf-8")) if legacy.exists() else
                bootstrap(args.stream, args.data_dir.parent.parent)
                if args.data_dir.name == "v2" and args.data_dir.parent.name == "live" else {})
    if args.check:
        raise SystemExit(1 if previous.get("status") == "error" else 0)
    client = flow.GitHubClient(timeout=20)
    try:
        ci_data = {}
        if args.stream in ("owners", "resources"):
            ci_path = args.data_dir / contracts.filename("ci")
            if not ci_path.exists():
                ci_path = args.data_dir.parent / "v1" / "ci.json"
            if ci_path.exists():
                ci_data = json.loads(ci_path.read_text(encoding="utf-8")).get("data", {})
        pr_data = {}
        if args.stream == "lifecycle":
            pr_path = args.data_dir / contracts.filename("prs")
            if not pr_path.exists():
                pr_path = args.data_dir.parent / "v1" / "prs.json"
            if pr_path.exists():
                pr_data = json.loads(pr_path.read_text(encoding="utf-8")).get("data", {})
        result = update(args.stream, previous, client, datetime.now(timezone.utc), client.download_artifact, ci_data, pr_data)
    finally:
        client.close()
    flow._write_atomic(path, json.dumps(result, separators=(",", ":"), ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()

