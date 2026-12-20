"""Collect public issue evidence for the local review preview using GitHub CLI."""
from datetime import datetime, timezone
from functools import lru_cache
import json
from pathlib import Path
import subprocess

import flow_live_collect as live


@lru_cache(maxsize=None)
def fetch(path):
    result = subprocess.check_output(["gh", "api", "repos/alopex-db/alopex/" + path], stderr=subprocess.PIPE)
    return json.loads(result)


def build_issue_preview(root, site):
    rows, complete = live.inventory(fetch, "issues?state=all&labels=development-process")
    if not complete:
        raise ValueError("Incomplete development process issue inventory")
    tracked = []
    for issue in rows:
        if "pull_request" in issue:
            continue
        number = issue["number"]
        body = issue.get("body") or ""
        tracked.append({"number": number, "title": (issue.get("title") or "")[:160],
                        "summary": live.issue_summary(body), "reported_tables": live.reported_tables(body),
                        "url": f"https://github.com/alopex-db/alopex/issues/{number}"})
    plans = json.loads((root / "scripts/flow-issue-measures.json").read_text(encoding="utf-8"))["issues"]
    for issue in tracked:
        issue["measurement_plan"] = plans.get(str(issue["number"]))
    evidence = live.issue_evidence.collect(fetch, {}, datetime.now(timezone.utc), live.inventory)
    targets = json.loads((root / "scripts/flow-intervention-targets.json").read_text(encoding="utf-8"))["issues"]
    events = live.enrich_issue_changes(fetch, tracked, [], targets)
    now = live.stamp(datetime.now(timezone.utc))
    envelope = {"schema": live.contracts.SCHEMA, "stream": "interventions",
                "definition": live.contracts.definition("interventions"), "status": "ok",
                "attempted_at": now, "last_success_at": now,
                "data": {"events": events, "tracked_issues": tracked, "issue_evidence": evidence, "through": now}}
    (site / "preview-interventions.json").write_text(json.dumps(envelope, ensure_ascii=False), encoding="utf-8")
    asset = site / "assets/javascripts/flow-live.js"
    script = asset.read_text(encoding="utf-8")
    original = "source + core.filename(name) + query"
    if original not in script:
        raise ValueError("Preview fetch hook not found")
    asset.write_text(script.replace(original, '(name === "interventions" ? "/preview-interventions.json" : ' +
                                    original + ')'), encoding="utf-8")
