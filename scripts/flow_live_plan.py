"""Choose independently scheduled dashboard streams without evaluating user input."""
import json
import os

try:
    from .flow_live_collect import STREAMS
except ImportError:
    from flow_live_collect import STREAMS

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
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as out:
        out.write("matrix=" + json.dumps({"stream": selected}, separators=(",", ":")) + "\n")
