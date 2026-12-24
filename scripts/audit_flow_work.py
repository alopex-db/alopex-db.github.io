"""Audit public PR work evidence and published token joins using GitHub CLI."""
import argparse
import base64
from collections import Counter
from datetime import datetime, timezone
import json
import re
import subprocess
from flow_live_collect import work_outcome
from flow_work_evidence import validate_work_record

def api(path):
    return json.loads(subprocess.check_output(["gh", "api", path]))

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--since", required=True, help="UTC creation cutoff, inclusive")
    args = parser.parse_args()
    repo = "repos/alopex-db/alopex/"
    prs = []
    for page in range(1, 4):
        prs.extend(api(repo + f"pulls?state=all&sort=updated&direction=desc&per_page=100&page={page}"))
    records = []
    for pr in prs:
        fence = chr(96) * 3
        block = re.search(fence + r"flow-work-evidence\s*\n(.*?)\n" + fence, pr.get("body") or "", re.S)
        if not block:
            continue
        try:
            row = validate_work_record(dict(json.loads(block.group(1)), pr=pr["number"], sha=pr["head"]["sha"]))
        except (ValueError, TypeError):
            continue
        sha = pr["head"]["sha"]
        reviews = api(repo + f"pulls/{pr['number']}/reviews?per_page=100")
        checks = api(repo + f"commits/{sha}/check-runs?per_page=100")["check_runs"]
        row["outcome"] = work_outcome(pr, reviews, checks) if len(reviews) < 100 and len(checks) < 100 else "pending"
        records.append(row)
    doc = api("repos/alopex-db/alopex-db.github.io/contents/live/v2/tokens-1.json?ref=development-flow-data")
    tokens = json.loads(base64.b64decode(doc["content"]))["data"].get("commits", [])
    def matches_record(record, commit):
        shas = {record.get("sha"), record.get("merge_sha"), *(record.get("commit_shas") or [])}
        shas.discard(None)
        return (commit.get("sha") in shas) or (isinstance(commit.get("pr"), int) and record.get("pr") == commit["pr"])
    eligible = [c for c in tokens if c.get("repo") in (None, "alopex") and c.get("tier") == "confirmed"
                and isinstance(c.get("work"), (int, float))]
    allocated = [c for c in tokens if c.get("repo") in (None, "alopex") and c.get("tier") == "allocated"
                 and isinstance(c.get("work"), (int, float))]
    linked = sum(len([r for r in records if matches_record(r, c)]) == 1 for c in eligible)
    linked_allocated = sum(len([r for r in records if matches_record(r, c)]) == 1 for c in allocated)
    recent = [p for p in prs if p["created_at"] >= args.since]
    tiers = Counter(c.get("tier") or "unknown" for c in tokens)
    repo_commits = [c for c in tokens if c.get("repo") in (None, "alopex")]
    report = dict(observed_at=datetime.now(timezone.utc).isoformat(timespec="seconds"),
        cutoff=args.since, inventory="latest 300 PRs by update time", observed_prs=len(prs),
        created_since=len(recent), recorded_since=sum(r["pr"] in {p["number"] for p in recent} for r in records),
        recorded=len(records), outcomes=dict(Counter(r["outcome"] for r in records)),
        token_eligible_commits=len(eligible), uniquely_linked_commits=linked,
        allocated_eligible_commits=len(allocated), uniquely_linked_allocated_commits=linked_allocated,
        published_token_commits=len(tokens), token_tiers=dict(tiers),
        product_token_commits=len(repo_commits),
        linked_work_records=len({r["work_id"] for r in records if any(matches_record(r, c) for c in eligible)}),
        measurements={k: sum(r.get(k) is not None for r in records)
                      for k in ("tokens", "elapsed_seconds", "cost", "interventions")},
        note="Merge + latest successful checks is operational acceptance; review and first pass remain separate.")
    print(json.dumps(report, ensure_ascii=False, indent=2))

if __name__ == "__main__":
    main()
