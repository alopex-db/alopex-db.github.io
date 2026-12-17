"""Review queue context from explicit release metadata and review requests."""
import argparse
import base64
from datetime import datetime, timezone
import html
import http.client
import json
from pathlib import Path
import re
import time
import tomllib

try:
    from .flow_improvement_rate import copy
except ImportError:
    from flow_improvement_rate import copy

VERSION = re.compile(r"(?<![\w.])v(\d+\.\d+(?:\.\d+)?)(?![\w.])", re.I)
TRACKER = re.compile(r"\b(?:release\s+)?tracker\s*:\s*#(\d+)\b", re.I)
ERRORS = (RuntimeError, OSError, ValueError, KeyError, TypeError, http.client.HTTPException)
REPO = "https://github.com/alopex-db/alopex"


def version(text):
    matches = set(VERSION.findall(text or ""))
    return next(iter(matches)) if len(matches) == 1 else None


def series(value):
    if not isinstance(value, str) or not re.fullmatch(r"\d+\.\d+(?:\.\d+)?", value):
        return None
    return tuple(map(int, value.split(".")[:2]))


def workspace_version(fetch):
    try:
        payload = fetch("contents/Cargo.toml?ref=main")
        content = base64.b64decode(payload["content"]).decode("utf-8")
        value = tomllib.loads(content)["workspace"]["package"]["version"]
        return value if series(value) else None
    except ERRORS:
        return None


def target(pr, fetch, cache):
    """Only explicit milestones, a named tracker, or a unique title version."""
    milestone = pr.get("milestone")
    source, tracker = "milestone", None
    if not isinstance(milestone, dict) or not version(milestone.get("title")):
        match = TRACKER.search(pr.get("body") or "")
        if match:
            tracker = int(match.group(1))
            if tracker not in cache:
                try:
                    cache[tracker] = fetch(f"issues/{tracker}")
                except ERRORS:
                    cache[tracker] = {}
            issue = cache[tracker]
            milestone = issue.get("milestone")
            if isinstance(milestone, dict) and version(milestone.get("title")):
                source = "tracker"
            else:
                milestone = None
                source = "tracker"
                found = version(issue.get("title"))
                if found:
                    return {"version": found, "source": source, "tracker": tracker, "due": None}
        if not isinstance(milestone, dict) or not version(milestone.get("title")):
            found = version(pr.get("title"))
            return {"version": found, "source": "title" if found else None, "tracker": None, "due": None}
    due = (milestone.get("due_on") or "")[:10] or None
    if due and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", due):
        due = None
    return {"version": version(milestone.get("title")), "source": source, "tracker": tracker, "due": due}


def collect_context(observation, fetch, now=None):
    """Enrich the observed queue. A failed lookup remains unknown."""
    now = now or datetime.now(timezone.utc)
    queue = observation.get("pr_review") or {}
    waiting = queue.get("waiting", queue.get("oldest", [])) or []
    workspace = workspace_version(fetch)
    cache, items = {}, {}
    deadline, failures = time.monotonic() + 120, 0
    for row in waiting[:200]:
        if time.monotonic() >= deadline or failures >= 3:
            break
        number = row.get("number")
        if not isinstance(number, int) or isinstance(number, bool) or number <= 0:
            continue
        try:
            pr = fetch(f"pulls/{number}")
            info = target(pr, fetch, cache)
            target_series, current_series = series(info["version"]), series(workspace)
            relation = ("unknown" if not target_series or not current_series else
                        "current" if target_series == current_series else
                        "future" if target_series > current_series else "earlier")
            requested = None
            if isinstance(pr.get("requested_reviewers"), list) or isinstance(pr.get("requested_teams"), list):
                requested = bool(pr.get("requested_reviewers") or pr.get("requested_teams"))
            state = pr.get("state")
            items[str(number)] = {**info, "relation": relation, "requested": requested,
                                  "open": state == "open" if state in ("open", "closed") else None}
            failures = 0
        except ERRORS:
            failures += 1
            continue
    return {"observed_at": observation.get("observed_at"), "collected_at": now.isoformat(),
            "workspace": workspace, "items": items}


def render_queue(queue, context, observed_at):
    """Group by release series. Creation age never establishes lateness."""
    if not context or context.get("observed_at") != observed_at:
        context = {}
    items = context.get("items") or {}
    waiting = queue.get("waiting", queue.get("oldest", [])) or []
    groups = {key: [] for key in ("current", "future", "unknown", "earlier", "changed")}
    for row in waiting:
        number = row.get("number")
        if not isinstance(number, int) or isinstance(number, bool) or number <= 0:
            continue
        info = items.get(str(number)) or {}
        group = ("changed" if info.get("open") is False else info.get("relation", "unknown"))
        groups[group if group in groups else "unknown"].append((number, row, info))
    if not any(groups.values()):
        return ""
    labels = {
        "current": ("Workspace version series", "作業中の版と同系列"),
        "unknown": ("Target version unknown", "対象版不明"),
        "future": ("Future version series", "将来版"),
        "earlier": ("Earlier version series", "以前の版"),
        "changed": ("Closed since snapshot", "観測後に終了"),
    }
    out = ['<div class="flow-review-context">']
    if context.get("workspace"):
        out.append('<p class="flow-review-reference">' + copy("Workspace", "main の作業版") +
                   ' · v' + html.escape(context["workspace"]) + '</p>')
    shown = sum(map(len, groups.values()))
    if shown < queue.get("awaiting_first_review", shown):
        out.append('<p class="flow-review-reference">' + copy(
            f"{shown} of {queue['awaiting_first_review']} observed PRs listed",
            f"観測した {queue['awaiting_first_review']} 件のうち {shown} 件を表示") + '</p>')
    for key, group in groups.items():
        if not group:
            continue
        collapsed = key in ("unknown", "earlier", "changed")
        out.append('<section class="flow-review-group">' +
                   ('<details><summary>' + copy(*labels[key]) + f' · {len(group)}</summary>' if collapsed else
                    '<h3>' + copy(*labels[key]) + f' · {len(group)}</h3>') + '<ul>')
        for index, (number, row, info) in enumerate(sorted(group, key=lambda x: x[0])):
            if index == 6:
                out.append('</ul><details><summary>' + copy("More", "さらに表示") +
                           f' · {len(group) - 6}</summary><ul>')
            out.append(f'<li><a href="{REPO}/pull/{number}">#{number}</a>')
            if info.get("version"):
                target_label = 'v' + html.escape(info["version"])
                if info.get("tracker"):
                    target_label += f' · <a href="{REPO}/issues/{int(info["tracker"])}">#{int(info["tracker"])}</a>'
                out.append(' <span>' + target_label + '</span>')
                if info.get("source") == "title":
                    out.append(' <small>' + copy("Title", "タイトル") + '</small>')
            if info.get("requested") is True:
                out.append(' <small>' + copy("Review requested", "レビュー依頼あり") + '</small>')
            elif info.get("requested") is False:
                out.append(' <small>' + copy("No active review request", "レビュー依頼なし") + '</small>')
            if info.get("due"):
                past = info["due"] < (context.get("collected_at") or "")[:10]
                out.append(' <small class="' + ("flow-outcome-bad" if past else "") + '">' +
                           (copy("Milestone date passed", "マイルストーン期限経過") if past else
                            copy("Milestone due", "マイルストーン期限")) +
                           ' ' + html.escape(info["due"]) + '</small>')
            age = row.get("age_hours")
            if isinstance(age, (int, float)) and not isinstance(age, bool) and age >= 0:
                age_text = f"{int(age // 24)}d" if age >= 24 else f"{int(age)}h"
                out.append(' <small>' + copy("Since creation", "作成から") + ' ' + age_text + '</small>')
            out.append('</li>')
        out.append('</ul>' + ('</details>' if len(group) > 6 else '') +
                   ('</details>' if collapsed else '') + '</section>')
    out.append('</div>')
    return "".join(out)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--data-dir", type=Path, required=True)
    args = parser.parse_args()
    try:
        from .development_flow import GitHubClient, load_observations
    except ImportError:
        from development_flow import GitHubClient, load_observations
    observations = load_observations(args.data_dir)
    if observations:
        client = GitHubClient(timeout=8)
        try:
            context = collect_context(observations[-1], client)
        finally:
            client.close()
        (args.data_dir / "review-context.json").write_text(json.dumps(context), encoding="utf-8")


if __name__ == "__main__":
    main()
