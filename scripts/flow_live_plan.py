"""Choose independently scheduled dashboard streams without evaluating user input."""
import http.client
import json
import os
from datetime import datetime, timezone
from urllib.error import URLError
from urllib.request import Request, urlopen

try:
    from .flow_live_collect import STREAMS
    from . import flow_stream_contracts as contracts
except ImportError:
    from flow_live_collect import STREAMS
    import flow_stream_contracts as contracts


INTERVAL_MINUTES = {
    "ci": 15, "prs": 30, "reviews": 30, "routing": 60, "interventions": 60,
    "dependencies": 180, "lifecycle": 180, "owners": 120, "resources": 360, "local": 360,
}


def local_is_fresh(document, stream, now):
    if (not contracts.compatible(document, stream) or document.get("retained") or document.get("collector") != "local" or
            document.get("status") not in ("ok", "partial")):
        return False
    try:
        attempted = datetime.fromisoformat(document["attempted_at"].replace("Z", "+00:00"))
        age = (now - attempted).total_seconds()
    except (KeyError, TypeError, ValueError):
        return False
    return -120 <= age <= (2 * INTERVAL_MINUTES[stream] + 5) * 60


def local_owner_active(stream, now):
    # A failed check always permits the scheduled fallback.
    url = ("https://api.github.com/repos/alopex-db/alopex-db.github.io/contents/"
           f"live/v2/{contracts.filename(stream)}?ref=development-flow-data")
    headers = {"Accept": "application/vnd.github.raw+json", "User-Agent": "alopex-flow-plan"}
    token = os.getenv("FLOW_READ_TOKEN")
    if token:
        headers["Authorization"] = "Bearer " + token
    try:
        with urlopen(Request(url, headers=headers), timeout=12) as response:
            data = response.read(32 * 1024 * 1024 + 1)
        if len(data) > 32 * 1024 * 1024:
            return False
        return local_is_fresh(json.loads(data), stream, now)
    except (OSError, URLError, ValueError, http.client.HTTPException):
        return False

SCHEDULES = {
    "7,22,37,52 * * * *": "ci",
    "11,41 * * * *": "prs",
    "13,43 * * * *": "reviews",
    "17 * * * *": "routing",
    "29 * * * *": "interventions",
    "37 */3 * * *": "dependencies",
    "47 */6 * * *": "resources",
    "53 */6 * * *": "local",
    "23 */2 * * *": "owners",
    "31 */3 * * *": "lifecycle",
}


def plan(event, schedule="", requested="all"):
    if event == "schedule":
        name = SCHEDULES.get(schedule)
        if not name:
            raise ValueError("Unknown schedule")
        return [name]
    if event == "push":
        return list(STREAMS)
    if event in ("workflow_dispatch", "repository_dispatch"):
        if requested in ("", "all"):
            return list(STREAMS)
        if requested in STREAMS:
            return [requested]
    raise ValueError("Unsupported event or stream")


if __name__ == "__main__":
    selected = plan(os.environ["GITHUB_EVENT_NAME"], os.getenv("FLOW_SCHEDULE", ""),
                    os.getenv("FLOW_STREAM", "all"))
    if os.environ["GITHUB_EVENT_NAME"] == "schedule":
        selected = [name for name in selected if not local_owner_active(name, datetime.now(timezone.utc))]
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as out:
        out.write("enabled=" + ("true" if selected else "false") + "\n")
        out.write("matrix=" + json.dumps({"stream": selected or ["noop"]}, separators=(",", ":")) + "\n")
