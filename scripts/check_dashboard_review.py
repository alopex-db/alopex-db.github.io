"""Validate evidence fields for both design layers. Inspect evidence separately."""
import json
import sys
from pathlib import Path
import math

REQUIRED = {
    "dashboard": {
        "audience": ("type", "reader", "decision", "action", "situation_map"),
        "metrics": ("definitions", "goals", "issue_mapping"),
        "layout": ("panel_questions", "grid", "density", "desktop", "mobile"),
        "navigation": ("drilldown", "filters", "range_test", "axis_test"),
        "operations": ("freshness", "owner", "maintenance", "sprawl", "observe", "backfill", "reproduce"),
        "merge_card": ("question", "scope", "hierarchy", "controls"),
        "production": ("version", "url", "data_evidence", "selector", "source_ids", "display_ids"),
    },
    "elements": {
        "merge_card": ("current", "comparison", "missing", "priority", "desktop", "mobile", "before_desktop", "before_mobile", "verification"),
        "representation": ("question", "type", "relationship", "figure_evidence"),
        "kpi": ("value", "baseline", "period", "state", "verdict"),
        "comparison": ("before", "after", "counts", "change", "goal", "verdict"),
        "series": ("axis", "scale", "events", "threshold", "units"),
        "quality": ("missing", "partial", "format", "color", "accessibility", "desktop", "mobile"),
    },
}


def check(review):
    errors = []
    for layer, sections in REQUIRED.items():
        for section, fields in sections.items():
            values = review.get(layer, {}).get(section, {})
            for field in fields:
                if field not in values or values[field] is None or values[field] == "" or values[field] == []:
                    errors.append(f"{layer}.{section}.{field}")
    production = review.get("dashboard", {}).get("production", {})
    if set(production.get("source_ids", [])) != set(production.get("display_ids", [])):
        errors.append("dashboard.production: source/display mismatch")
    card = review.get("elements", {}).get("merge_card", {})
    proof = card.get("verification", {})
    windows = proof.get("windows", [])
    if len(windows) != 3 or windows[0] != windows[2]:
        errors.append("merge_card: current window mismatch")
    elif not all(isinstance(w.get("n"), int) and w["n"] > 0 and
                 isinstance(w.get("p50"), (int, float)) for w in windows):
        errors.append("merge_card: missing observations")
    elif windows[1]["p50"] <= 0 or not math.isclose(
            proof.get("reduction", float("nan")),
            100 * (windows[1]["p50"] - windows[2]["p50"]) / windows[1]["p50"]):
        errors.append("merge_card: reduction mismatch")
    for failure in review.get("failures", []):
        errors.append(f"review: {failure}")
    return errors


if __name__ == "__main__":
    with open(sys.argv[1], encoding="utf-8") as source:
        errors = check(json.load(source))
    card = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8")).get("elements", {}).get("merge_card", {})
    for field in ("desktop", "mobile", "before_desktop", "before_mobile"):
        if not (Path(sys.argv[1]).parent / card.get(field, "")).is_file():
            errors.append("merge_card: missing screenshot " + field)
    print(json.dumps(errors, ensure_ascii=False, indent=2))
    sys.exit(bool(errors))