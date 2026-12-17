"""Collect source-bound, public development-process measurements.

GitHub job durations are elapsed job time, not billed runner usage. Local
measurements enter only through the explicit public evidence contract.
"""
import base64
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
import hashlib
from http.client import HTTPException
import io
import json
import re
import tomllib
import zipfile

SCHEMA = 2
LOCAL_SCHEMA = "flow-local-measurement-v1"
REPO = "https://github.com/alopex-db/alopex"
SHA = re.compile(r"[0-9a-f]{40}\Z")
DIGEST = re.compile(r"[0-9a-f]{64}\Z")
LOCAL_ROOT = "docs/measurements/development-flow"
MAX_HISTORY = 90


def instant(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(timezone.utc)


def stamp(now):
    return now.astimezone(timezone.utc).isoformat()


def valid_sha(value):
    return isinstance(value, str) and bool(SHA.fullmatch(value))


def _number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and 0 <= value < 1e20


def file_text(fetch, path, sha):
    result = fetch(f"contents/{path}?ref={sha}")
    if isinstance(result, str):
        return result  # Recorded public API fixture.
    if result.get("encoding") == "base64":
        return base64.b64decode(result["content"]).decode("utf-8")
    if result.get("sha"):
        blob = fetch(f"git/blobs/{result['sha']}")
        if blob.get("encoding") == "base64":
            return base64.b64decode(blob["content"]).decode("utf-8")
    raise ValueError("Source file unavailable")


def _pages(fetch, path, key, limit=10):
    separator = "&" if "?" in path else "?"
    result, total = [], None
    for page in range(1, limit + 1):
        data = fetch(f"{path}{separator}per_page=100&page={page}")
        rows = data.get(key)
        if not isinstance(rows, list):
            raise ValueError("Missing inventory")
        if "total_count" in data:
            if total is None:
                total = data["total_count"]
            if total != data["total_count"]:
                raise ValueError("Inventory changed during collection")
        result.extend(rows)
        if (total is not None and len(result) >= total) or len(rows) < 100:
            if total is not None and len(result) != total:
                raise ValueError("Incomplete inventory")
            return result
    raise ValueError("Inventory exceeds collection limit")


def pr_scope(comparison):
    """Classify a complete PR diff conservatively. Unknown paths stay unknown."""
    files = comparison.get("files")
    if not isinstance(files, list) or not files or len(files) >= 300:
        return "unknown"
    paths = []
    for item in files:
        if item.get("status") not in ("added", "modified", "removed", "renamed"):
            return "unknown"
        paths.append(item.get("filename") or "")
        if item.get("status") == "renamed":
            paths.append(item.get("previous_filename") or "")
    if any(not p for p in paths):
        return "unknown"
    # Explicit product inputs establish inclusion even in mixed changes.
    if any(p in ("Cargo.toml", "Cargo.lock", "build.rs") or
           (p.startswith(("crates/", "src/")) and
            (p.endswith((".rs", ".toml", ".py", ".c", ".h", ".nim", ".sql"))))
           for p in paths):
        return "product"
    if all(p.startswith(("docs/", ".github/", ".githooks/", "scripts/")) or
           p in ("README.md", "AGENTS.md", "deny.toml") for p in paths):
        # Scripts outside known process directories may be product/build inputs.
        if all(p.endswith(".md") or p.startswith((".github/workflows/", ".githooks/", "scripts/ci/",
               "scripts/parity/runner/")) for p in paths):
            return "process"
    return "unknown"


def _duration(start, end):
    try:
        seconds = (instant(end) - instant(start)).total_seconds()
        return seconds / 60 if seconds >= 0 else None
    except (TypeError, ValueError, AttributeError):
        return None


def job_totals(jobs, run_id, attempt, sha):
    """Require full, source-matched inventory. Missing times do not become zero."""
    if not jobs:
        return None, None, None
    if any(j.get("run_id") != run_id or j.get("run_attempt") != attempt or
           j.get("head_sha") != sha for j in jobs):
        raise ValueError("Job identity mismatch")
    aggregate = [j for j in jobs if j.get("name") == "CI Success"]
    wall = None
    if (len(aggregate) == 1 and aggregate[0].get("conclusion") == "success"
            and aggregate[0].get("started_at")):
        wall = aggregate[0].get("completed_at")
    execution, start_delay, complete, executed = 0.0, 0.0, True, False
    delay_complete = True
    for job in jobs:
        if job.get("conclusion") == "skipped":
            continue
        executed = True
        duration = _duration(job.get("started_at"), job.get("completed_at"))
        delay = _duration(job.get("created_at"), job.get("started_at"))
        if duration is None:
            complete = False
        else:
            execution += duration
        if delay is None:
            delay_complete = False
        else:
            start_delay += delay
    return (wall, round(execution, 3) if complete and executed else None,
            round(start_delay, 3) if delay_complete and executed else None)


def owner_measurements(artifact, data, run_id, sha):
    """Extract only public aggregates from the existing build-owner schema."""
    source = artifact.get("workflow_run") or {}
    if source.get("id") != run_id or source.get("head_sha") != sha:
        raise ValueError("Artifact source mismatch")
    if len(data) > 16 * 1024 * 1024:
        raise ValueError("Artifact exceeds size limit")
    digest = artifact.get("digest")
    if digest and digest != "sha256:" + hashlib.sha256(data).hexdigest():
        raise ValueError("Artifact digest mismatch")
    rows = []
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        for item in archive.infolist():
            if not item.filename.endswith(".json") or item.file_size > 256_000:
                continue
            value = json.loads(archive.read(item))
            if value.get("schema") != "alopex-ci-build-owner-result-v1":
                continue
            owner = value.get("owner")
            if (not isinstance(owner, str) or not re.fullmatch(r"[A-Za-z0-9_. -]{1,80}", owner)
                    or not _number(value.get("elapsed_seconds")) or not _number(value.get("target_bytes"))
                    or not isinstance(value.get("returncode"), int)):
                raise ValueError("Invalid owner measurement")
            rows.append({"owner": owner, "wall_seconds": value["elapsed_seconds"],
                         "target_bytes": value["target_bytes"], "success": value["returncode"] == 0,
                         "artifact_id": artifact["id"]})
    return rows


def read_owner_evidence(fetch, download, run_id, sha):
    owners, incomplete = [], False
    try:
        items = _pages(fetch, f"actions/runs/{run_id}/artifacts", "artifacts", limit=3)
        for artifact in items:
            if (artifact.get("expired") or not (artifact.get("name") or "").startswith("build-metrics-")
                    or not isinstance(artifact.get("id"), int)):
                continue
            try:
                owners.extend(owner_measurements(artifact, download(artifact["id"]), run_id, sha))
            except (RuntimeError, OSError, HTTPException, ValueError, KeyError, zipfile.BadZipFile):
                incomplete = True
    except (RuntimeError, OSError, HTTPException, ValueError, KeyError, TypeError):
        incomplete = True
    return owners, incomplete


def read_pr_run(fetch, run, download=None):
    rid, sha = run.get("id"), run.get("head_sha")
    if not isinstance(rid, int) or not valid_sha(sha):
        raise ValueError("Invalid run")
    # A PR workflow can run on a synthetic merge SHA. GitHub's PR head
    # metadata may also advance after the run. Compare the run SHA itself.
    prs = [p for p in run.get("pull_requests", []) if valid_sha((p.get("base") or {}).get("sha"))]
    basis = "run-association"
    if not prs:
        # GitHub often removes pull_requests from old workflow runs. The
        # commit association must still point to the exact PR head.
        associated = fetch(f"commits/{sha}/pulls")
        if not isinstance(associated, list):
            raise ValueError("PR association unavailable")
        prs = [p for p in associated if valid_sha((p.get("base") or {}).get("sha"))]
        if len(prs) > 1:
            exact = [p for p in prs if (p.get("head") or {}).get("sha") == sha]
            branch = [p for p in prs if run.get("head_branch") and
                      (p.get("head") or {}).get("ref") == run["head_branch"]]
            prs = exact if len(exact) == 1 else branch if len(branch) == 1 else []
        basis = "commit-association"
    if len(prs) != 1 or not valid_sha((prs[0].get("base") or {}).get("sha")):
        raise ValueError("PR comparison unavailable")
    base = prs[0]["base"]["sha"]
    compare = fetch(f"compare/{base}...{sha}")
    if not compare.get("files") and (prs[0].get("head") or {}).get("sha") == sha:
        # A merged PR's current base can already contain the head. GitHub's
        # PR file list retains the PR diff; verify the exact head first.
        number = prs[0].get("number")
        pr = fetch(f"pulls/{number}")
        if (pr.get("head") or {}).get("sha") != sha:
            raise ValueError("PR head changed")
        files = []
        for page in range(1, 4):
            batch = fetch(f"pulls/{number}/files?per_page=100&page={page}")
            if not isinstance(batch, list):
                raise ValueError("PR files unavailable")
            files.extend(batch)
            if len(batch) < 100:
                break
        compare = {"files": files}
    scope = pr_scope(compare)
    attempts = run.get("run_attempt", 1)
    if not isinstance(attempts, int) or not 1 <= attempts <= 5:
        raise ValueError("Unsupported attempt count")
    total, delay, wall, all_cost, all_delay = None, None, None, 0.0, 0.0
    first_conclusion, outcomes = None, Counter()
    if scope == "product":
        for attempt in range(1, attempts + 1):
            root = f"actions/runs/{rid}/attempts/{attempt}"
            actual = fetch(root)
            if (actual.get("head_sha") != sha or actual.get("run_attempt") != attempt
                    or actual.get("event") != "pull_request" or actual.get("status") != "completed"):
                raise ValueError("Attempt identity or completion mismatch")
            jobs = _pages(fetch, f"{root}/jobs", "jobs")
            end, cost, start_delay = job_totals(jobs, rid, attempt, sha)
            if attempt == 1:
                wall = _duration(run.get("created_at"), end)
                first_conclusion = actual.get("conclusion")
            outcomes.update(j.get("conclusion") or "unknown" for j in jobs)
            all_cost = None if all_cost is None or cost is None else all_cost + cost
            all_delay = None if all_delay is None or start_delay is None else all_delay + start_delay
        total = round(all_cost, 3) if all_cost is not None else None
        delay = round(all_delay, 3) if all_delay is not None else None
    artifacts, owners, owner_error = None, [], False
    if scope == "product":
        try:
            items = _pages(fetch, f"actions/runs/{rid}/artifacts", "artifacts", limit=3)
            sizes = [a.get("size_in_bytes") for a in items if a.get("expired") is False]
            if all(_number(size) for size in sizes):
                artifacts = {"bytes": sum(sizes), "count": len(sizes)}
            if download:
                for artifact in items:
                    if (artifact.get("expired") or not (artifact.get("name") or "").startswith("build-metrics-")
                            or not isinstance(artifact.get("id"), int)):
                        continue
                    try:
                        owners.extend(owner_measurements(artifact, download(artifact["id"]), rid, sha))
                    except (RuntimeError, OSError, HTTPException, ValueError, KeyError, zipfile.BadZipFile):
                        owner_error = True
        except (RuntimeError, OSError, ValueError, KeyError, TypeError):
            pass
    return {"id": rid, "sha": sha, "base": base, "scope_basis": basis, "pr": prs[0].get("number"),
            "created": run.get("created_at"), "scope": scope, "attempts": attempts,
            "conclusion": first_conclusion, "wall": round(wall, 3) if wall is not None else None,
            "job_minutes": total, "start_delay_minutes": delay, "jobs": dict(outcomes),
            "retained_artifacts": artifacts, "owners": owners if download else None,
            "owner_evidence_incomplete": owner_error}


def collect_interventions(fetch, previous, now):
    """Discover merged process changes from actual PRs and their changed paths."""
    known = {r["number"]: r for r in previous}
    result = dict(known)
    cutoff = now - timedelta(days=MAX_HISTORY)
    inspected = 0
    for page in range(1, 4):
        rows = fetch(f"pulls?state=closed&sort=updated&direction=desc&per_page=100&page={page}")
        if not isinstance(rows, list):
            raise ValueError("PR inventory unavailable")
        for pr in rows:
            number, merged = pr.get("number"), pr.get("merged_at")
            if not isinstance(number, int) or not merged or instant(merged) < cutoff:
                continue
            title = pr.get("title") or ""
            labels = {x.get("name") for x in pr.get("labels", [])}
            if not ("development-process" in labels or re.search(
                    r"\b(ci|build|workflow|verification|qualification|dependency|dependencies|"
                    r"cargo|artifact|release|test|tests|profile)\b", title, re.I)):
                continue
            sha = pr.get("merge_commit_sha")
            if not valid_sha(sha):
                continue
            if (number in known and known[number].get("sha") == sha and "suggested_targets" in known[number]
                    and known[number].get("updated") == pr.get("updated_at")):
                continue
            if inspected >= 80:
                break
            inspected += 1
            # Pull-files returns an array, unlike the Actions inventories.
            paths = []
            for file_page in range(1, 4):
                batch = fetch(f"pulls/{number}/files?per_page=100&page={file_page}")
                if not isinstance(batch, list):
                    raise ValueError("PR file inventory unavailable")
                paths.extend(f.get("filename") or "" for f in batch)
                if len(batch) < 100:
                    break
            else:
                continue
            if not any(p.startswith((".github/workflows/", "scripts/ci/", "scripts/release/",
                                     "docs/development", "docs/ci-", "deny.toml", "Cargo.")) for p in paths):
                continue
            body = pr.get("body") or ""
            refs = sorted({int(n) for n in re.findall(r"(?<![\w/])#(\d+)", body) if int(n) != number})[:8]
            declared = re.search(r"(?im)^Flow-Metrics:\s*([a-z, -]+)\s*$", body)
            allowed = {"merge", "effort", "wait", "failure", "routing"}
            explicit = sorted(set(re.split(r"[ ,]+", declared.group(1).strip().lower())) & allowed) if declared else []
            # Path matches are discovery hints, never evidence of an effect.
            suggested = set()
            if any(p.startswith(".github/workflows/") for p in paths):
                suggested.update(("effort", "failure"))
            if any(p.startswith("scripts/ci/") for p in paths):
                suggested.update(("effort", "routing"))
            if any("build" in p.lower() and p.startswith((".github/workflows/", "scripts/ci/")) for p in paths):
                suggested.add("wait")
            result[number] = {"number": number, "sha": sha, "merged": merged,
                              "updated": pr.get("updated_at"), "title": title[:160], "references": refs, "declared_targets": explicit,
                              "suggested_targets": sorted(suggested)}
        if len(rows) < 100 or inspected >= 80:
            break
    return sorted((r for r in result.values() if instant(r["merged"]) >= cutoff),
                  key=lambda r: r["merged"], reverse=True)


def dependency_counts(lock_text, deny_text):
    lock, deny = tomllib.loads(lock_text), tomllib.loads(deny_text)
    packages = lock.get("package", [])
    versions = defaultdict(set)
    for package in packages:
        if isinstance(package.get("name"), str) and isinstance(package.get("version"), str):
            versions[package["name"]].add(package["version"])
    skips = (deny.get("bans") or {}).get("skip", [])
    if not packages or not isinstance(skips, list):
        raise ValueError("Invalid dependency inventory")
    return {"packages": len(packages), "duplicate_families": sum(len(v) > 1 for v in versions.values()),
            "exceptions": len(skips)}


def duplicate_family_names(lock_text):
    """Public package names with more than one version in this lockfile."""
    versions = defaultdict(set)
    for package in tomllib.loads(lock_text).get("package", []):
        name, version = package.get("name"), package.get("version")
        if isinstance(name, str) and re.fullmatch(r"[A-Za-z0-9_-]+", name) and isinstance(version, str):
            versions[name].add(version)
    return sorted(name for name, values in versions.items() if len(values) > 1)


def collect_dependencies(fetch, previous, head):
    """Backfill changes to either source file, binding both files to each commit."""
    commits = {}
    for path in ("Cargo.lock", "deny.toml"):
        rows = fetch(f"commits?path={path}&sha=main&per_page=20")
        if not isinstance(rows, list):
            raise ValueError("Dependency history unavailable")
        for row in rows:
            sha = row.get("sha")
            date = (((row.get("commit") or {}).get("committer") or {}).get("date"))
            if valid_sha(sha) and date:
                commits[sha] = date
    commits[head] = None
    saved = {row["sha"]: row for row in previous if valid_sha(row.get("sha"))}
    results = dict(saved)
    for sha, date in sorted(commits.items(), key=lambda item: item[1] or "9999"):
        if sha in saved and "duplicate_names" in saved[sha]:
            continue
        if date is None:
            commit = fetch(f"commits/{sha}")
            date = ((commit.get("commit") or {}).get("committer") or {}).get("date")
        lock = file_text(fetch, "Cargo.lock", sha)
        counts = dependency_counts(lock, file_text(fetch, "deny.toml", sha))
        if date:
            results[sha] = {"sha": sha, "date": date, **counts, "duplicate_names": duplicate_family_names(lock)}
    return sorted(results.values(), key=lambda row: row["date"])[-365:]


def public_local_record(value):
    """Validate and project only the public fields of an opt-in local receipt."""
    if not isinstance(value, dict) or value.get("schema") != LOCAL_SCHEMA:
        raise ValueError("Unsupported local evidence")
    sha, kind, recorded = value.get("source_sha"), value.get("kind"), value.get("recorded_at")
    if not valid_sha(sha):
        raise ValueError("Invalid local source")
    instant(recorded)
    result = {"schema": LOCAL_SCHEMA, "source_sha": sha, "kind": kind, "recorded_at": recorded}
    if kind == "profile":
        digest = value.get("experiment")
        if not isinstance(digest, str) or not DIGEST.fullmatch(digest):
            raise ValueError("Invalid experiment")
        runs, seen = [], set()
        for r in value.get("runs", []):
            key = (r.get("variant"), r.get("mode"), r.get("trial"))
            if (key[0] not in ("baseline", "candidate") or key[1] not in ("cold", "warm")
                    or key[2] not in (1, 2, 3) or key in seen):
                raise ValueError("Invalid profile trial")
            seen.add(key)
            if not all(_number(r.get(k)) for k in ("wall_ms", "target_bytes", "binary_bytes", "incremental_bytes")):
                raise ValueError("Incomplete profile trial")
            if not isinstance(r.get("debug_ok"), bool) or r.get("success") is not True:
                raise ValueError("Failed profile trial")
            runs.append({k: r[k] for k in ("variant", "mode", "trial", "wall_ms", "target_bytes",
                                           "binary_bytes", "incremental_bytes", "debug_ok", "success")})
        if len(seen) != 12:
            raise ValueError("Three cold/warm trials per variant are required")
        result.update(experiment=digest, runs=runs)
    elif kind == "signatures":
        executions = value.get("executions")
        if not isinstance(executions, list) or not executions or len(executions) > 10000:
            raise ValueError("Invalid signature inventory")
        rows, ids = [], set()
        for row in executions:
            key, sig = row.get("execution"), row.get("signature")
            if (not isinstance(key, str) or not DIGEST.fullmatch(key) or key in ids
                    or not isinstance(sig, str) or not DIGEST.fullmatch(sig)
                    or not _number(row.get("wall_ms"))):
                raise ValueError("Invalid signature execution")
            ids.add(key)
            rows.append({"execution": key, "signature": sig, "wall_ms": row["wall_ms"]})
        result["executions"] = rows
    elif kind == "inventory":
        fields = ("managed_bytes", "active_bytes", "unknown_bytes", "entries", "unknown_entries")
        scope, cycle, phase = value.get("scope"), value.get("cycle"), value.get("phase")
        if (not all(_number(value.get(k)) for k in fields) or not isinstance(scope, str)
                or not DIGEST.fullmatch(scope) or not isinstance(cycle, str) or not DIGEST.fullmatch(cycle)
                or phase not in ("before", "after", "snapshot") or value["active_bytes"] > value["managed_bytes"]):
            raise ValueError("Invalid inventory")
        result.update({k: value[k] for k in (*fields, "scope", "cycle", "phase")})
    else:
        raise ValueError("Unsupported local measurement kind")
    return result


def collect_local(fetch, head, previous, download=None):
    """Only read explicitly published JSON under the public evidence directory."""
    try:
        listing = fetch(f"contents/{LOCAL_ROOT}?ref={head}")
    except RuntimeError as exc:
        if "404" in str(exc):
            return []
        raise
    if not isinstance(listing, list) or len(listing) >= 1000:
        raise ValueError("Invalid public evidence directory")
    records = []
    for item in listing:
        if item.get("type") != "file" or not re.fullmatch(r"[a-zA-Z0-9_-]+\.json", item.get("name", "")):
            continue
        if item.get("size", 0) > 2_000_000:
            raise ValueError("Public evidence exceeds size limit")
        value = json.loads(file_text(fetch, f"{LOCAL_ROOT}/{item['name']}", head))
        record = (verify_ci_pair(fetch, value, download) if value.get("kind") == "ci-pair"
                  else public_local_record(value))
        comparison = fetch(f"compare/{record['source_sha']}...{head}")
        if comparison.get("status") not in ("ahead", "identical"):
            raise ValueError("Local evidence source is not on main")
        record["evidence"] = f"{REPO}/blob/{head}/{LOCAL_ROOT}/{item['name']}"
        records.append(record)
    return sorted(records, key=lambda r: r["recorded_at"])


def checkout_evidence(fetch, download, row, run, source_sha, path):
    """Verify an opt-in workflow's public checkout receipt artifact."""
    artifact_id = row.get("checkout_artifact_id")
    if not download or not isinstance(artifact_id, int):
        raise ValueError("Checkout receipt unavailable")
    artifact = fetch(f"actions/artifacts/{artifact_id}")
    owner = artifact.get("workflow_run") or {}
    if (artifact.get("expired") or owner.get("id") != run.get("id") or
            not (artifact.get("name") or "").startswith("flow-checkout-")):
        raise ValueError("Checkout artifact source mismatch")
    data = download(artifact_id)
    if len(data) > 1024 * 1024 or (artifact.get("digest") and
            artifact["digest"] != "sha256:" + hashlib.sha256(data).hexdigest()):
        raise ValueError("Invalid checkout artifact")
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        files = [f for f in archive.infolist() if f.filename == "checkout.json" and f.file_size <= 65536]
        if len(files) != 1:
            raise ValueError("Checkout receipt missing")
        receipt = json.loads(archive.read(files[0]))
    if (receipt.get("schema") != "flow-checkout-v1" or receipt.get("run_id") != run.get("id") or
            receipt.get("attempt") != row.get("attempt") or receipt.get("checkout_sha") != source_sha or
            receipt.get("workflow") != path or not valid_sha(receipt.get("workflow_sha")) or
            not isinstance(receipt.get("validation_scope"), str) or
            not DIGEST.fullmatch(receipt["validation_scope"])):
        raise ValueError("Checkout receipt does not match the comparison")
    # Confirm that the recorded workflow configuration exists at its identified revision.
    config = fetch(f"contents/{path}?ref={receipt['workflow_sha']}")
    if not isinstance(config, dict) or not config.get("sha"):
        raise ValueError("Workflow configuration unavailable")
    return {"artifact_id": artifact_id, "workflow_sha": receipt["workflow_sha"],
            "validation_scope": receipt["validation_scope"]}


def verify_ci_pair(fetch, value, download=None):
    """Verify checkout and equivalent validation scopes before comparing costs."""
    if (value.get("schema") != LOCAL_SCHEMA or not valid_sha(value.get("source_sha"))
            or not isinstance(value.get("recorded_at"), str)):
        raise ValueError("Invalid CI comparison")
    instant(value["recorded_at"])
    seen, result = set(), {}
    for side in ("baseline", "candidate"):
        rows = value.get(side)
        if not isinstance(rows, list) or not rows or len(rows) > 12:
            raise ValueError("Invalid workflow set")
        workflows = {}
        for row in rows:
            rid, attempt = row.get("run_id"), row.get("attempt")
            if not isinstance(rid, int) or not isinstance(attempt, int) or rid in seen or not 1 <= attempt <= 5:
                raise ValueError("Invalid or duplicate workflow run")
            seen.add(rid)
            root = f"actions/runs/{rid}/attempts/{attempt}"
            run = fetch(root)
            path = (run.get("path") or "").split("@")[0]
            if (run.get("id") != rid or run.get("run_attempt") != attempt or
                    run.get("status") != "completed" or
                    run.get("conclusion") != "success" or not path.startswith(".github/workflows/") or
                    path in workflows):
                raise ValueError("Workflow evidence is not complete and source-bound")
            proof = checkout_evidence(fetch, download, row, run, value["source_sha"], path)
            jobs = _pages(fetch, f"{root}/jobs", "jobs")
            _, cost, _ = job_totals(jobs, rid, attempt, value["source_sha"])
            if cost is None:
                raise ValueError("Workflow job durations unavailable")
            workflows[path] = {"run_id": rid, "attempt": attempt, "job_minutes": cost, **proof}
        result[side] = workflows
    if set(result["baseline"]) != set(result["candidate"]):
        raise ValueError("Workflow scopes differ")
    if any(result["baseline"][p]["validation_scope"] != result["candidate"][p]["validation_scope"]
           for p in result["baseline"]):
        raise ValueError("Validation scopes differ")
    return {"schema": LOCAL_SCHEMA, "kind": "ci-pair", "source_sha": value["source_sha"],
            "recorded_at": value["recorded_at"], **result}


class LimitedFetch:
    def __init__(self, fetch, limit):
        self.fetch, self.remaining = fetch, limit

    def __call__(self, path):
        if self.remaining <= 0:
            raise RuntimeError("Collection request budget exhausted")
        self.remaining -= 1
        return self.fetch(path)


def collect(fetch, previous=None, now=None, download=None):
    now = now or datetime.now(timezone.utc)
    previous = previous if isinstance(previous, dict) and previous.get("schema") == SCHEMA else {}
    result = {"schema": SCHEMA, "collected_at": stamp(now), "errors": [],
              "runs": list(previous.get("runs", [])),
              "dependencies": list(previous.get("dependencies", [])),
              "local": list(previous.get("local", [])), "cache": previous.get("cache"),
              "cache_history": list(previous.get("cache_history", [])),
              "interventions": list(previous.get("interventions", []))}
    try:
        head = fetch("branches/main")["commit"]["sha"]
        if not valid_sha(head):
            raise ValueError("Invalid main SHA")
        result["main_sha"] = head
    except (RuntimeError, OSError, ValueError, KeyError, TypeError):
        result["errors"].append("main")
        return result
    # Find the latest 80 product PR runs. Other CI runs are classified too so
    # unknown scopes cannot silently disappear from the SLO population.
    known = {(r["id"], r["attempts"]): r for r in result["runs"]}
    fresh, product_count, unresolved = [], 0, 0
    run_fetch = LimitedFetch(fetch, 600)
    try:
        for page in range(1, 9):
            listing = run_fetch(f"actions/runs?event=pull_request&per_page=100&page={page}")
            rows = listing["workflow_runs"]
            for run in rows:
                if run.get("name") != "CI" or run.get("event") != "pull_request" or run.get("status") != "completed":
                    continue
                key = (run.get("id"), run.get("run_attempt", 1))
                try:
                    cached = known.get(key)
                    record = cached if cached and cached.get("sha") else read_pr_run(
                        run_fetch, run, download if product_count < 20 else None)
                    if (download and product_count < 20 and record.get("scope") == "product"
                            and (record.get("owners") is None or record.get("owner_evidence_incomplete"))):
                        record["owners"], record["owner_evidence_incomplete"] = read_owner_evidence(
                            run_fetch, download, record["id"], record["sha"])
                    fresh.append(record)
                    product_count += record["scope"] == "product"
                    unresolved += record["scope"] == "unknown"
                except (RuntimeError, OSError, HTTPException, ValueError, KeyError, TypeError):
                    unresolved += 1
                    fresh.append({"id": run.get("id"), "attempts": run.get("run_attempt", 1),
                                  "created": run.get("created_at"), "scope": "unknown"})
                if product_count >= 80:
                    break
            if run_fetch.remaining <= 0:
                result["errors"].append("run-budget")
                break
            if product_count >= 80 or len(rows) < 100:
                break
        else:
            result["errors"].append("run-history-limit")
    except (RuntimeError, OSError, HTTPException, ValueError, KeyError, TypeError):
        result["errors"].append("runs")
    if unresolved:
        result["errors"].append("unclassified-runs")
    cutoff = now - timedelta(days=MAX_HISTORY)
    merged = {(r["id"], r["attempts"]): r for r in result["runs"]
              if r.get("created") and instant(r["created"]) >= cutoff}
    merged.update({(r["id"], r["attempts"]): r for r in fresh})
    result["runs"] = sorted(merged.values(), key=lambda r: r["created"] or "", reverse=True)
    first_twenty = next((i + 1 for i in range(len(fresh))
                         if sum(x["scope"] == "product" for x in fresh[:i + 1]) >= 20), len(fresh))
    result["selection_complete"] = (product_count >= 20 and "runs" not in result["errors"] and
                                    "run-budget" not in result["errors"] and not any(
                                        r["scope"] == "unknown" for r in fresh[:first_twenty]))
    for key, action in (
        ("dependencies", lambda: collect_dependencies(LimitedFetch(fetch, 120), result["dependencies"], head)),
        ("local", lambda: collect_local(LimitedFetch(fetch, 120), head, result["local"], download)),
        ("interventions", lambda: collect_interventions(LimitedFetch(fetch, 120), result["interventions"], now)),
    ):
        try:
            result[key] = action()
        except (RuntimeError, OSError, HTTPException, ValueError, KeyError, TypeError):
            result["errors"].append(key)
    try:
        caches = _pages(LimitedFetch(fetch, 20), "actions/caches", "actions_caches", limit=20)
        sizes = [c.get("size_in_bytes") for c in caches]
        if not all(_number(size) for size in sizes):
            raise ValueError("Invalid cache size")
        result["cache"] = {"date": stamp(now), "count": len(sizes), "bytes": sum(sizes)}
        history = {row["date"][:10]: row for row in result["cache_history"]}
        history[now.date().isoformat()] = result["cache"]
        result["cache_history"] = [v for k, v in sorted(history.items())
                                  if instant(v["date"]) >= now - timedelta(days=MAX_HISTORY)]
    except (RuntimeError, OSError, HTTPException, ValueError, KeyError, TypeError):
        result["errors"].append("cache")
    return result
