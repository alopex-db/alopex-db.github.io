"""Audit observed job scope for runs with unknown changed-path scope.

Usage: python audit_execution_scope.py ci-1.json START_DATE END_DATE
The input is a published live stream envelope. GitHub CLI must be authenticated.
The output contains counts, not job logs or credentials.
"""
import collections
import concurrent.futures
import json
from pathlib import Path
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
from flow_live_collect import execution_scope


def main():
    source, start, end = sys.argv[1:]
    stream = json.loads(Path(source).read_text(encoding="utf-8"))
    runs = stream["data"]["runs"].values()
    selected = [r for r in runs if r.get("scope") == "unknown"
                and start <= (r.get("created") or "")[:10] <= end]

    def inspect(run):
        try:
            pages = json.loads(subprocess.check_output(
                ["gh", "api", "--paginate", "--slurp",
                 f"repos/alopex-db/alopex/actions/runs/{run['id']}/jobs?filter=all&per_page=100"],
                stderr=subprocess.DEVNULL))
            jobs = [j for page in pages for j in page["jobs"]]
            if not jobs or any(j.get("run_id") != run["id"] or
                               j.get("head_sha") != run["sha"] for j in jobs):
                return "unknown:identity_or_missing"
            result = execution_scope(jobs)
            return result["kind"] + (":" + result["reason"] if result.get("reason") else "")
        except (ValueError, KeyError, subprocess.CalledProcessError):
            return "unknown:fetch_failed"

    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        counts = collections.Counter(pool.map(inspect, selected))
    print(json.dumps({"start": start, "end": end, "source_attempted_at": stream.get("attempted_at"),
                      "source_through": stream["data"].get("through"),
                      "unknown_changed_scope_runs": len(selected), "observed_execution_scopes": counts,
                      "meaning": "Observed job families for runs with unknown changed-path scope; not a reclassification of changed files."},
                     ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
