"""Validate evidence fields for both design layers. Inspect evidence separately."""
import json
import sys

REQUIRED = {
    "dashboard": {
        "audience": ("type", "reader", "decision", "action", "situation_map"),
        "metrics": ("definitions", "goals", "issue_mapping"),
        "layout": ("panel_questions", "grid", "density", "desktop", "mobile"),
        "navigation": ("drilldown", "filters", "range_test", "axis_test"),
        "operations": ("freshness", "owner", "maintenance", "sprawl", "observe", "backfill", "reproduce"),
        "production": ("version", "url", "data_evidence", "selector", "source_ids", "display_ids"),
    },
    "elements": {
        "chart_encoding": ("mark_source", "connect", "aggregation", "series_count", "series_legend", "title_unit", "title_observation"),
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
    encoding = review.get("elements", {}).get("chart_encoding", {})
    if encoding.get("mark_source") not in ("raw", "aggregate"):
        errors.append("chart_encoding: invalid source")
    if encoding.get("mark_source") == "raw" and encoding.get("connect") is not False:
        errors.append("chart_encoding: raw observations connected")
    if encoding.get("connect") and not encoding.get("aggregation"):
        errors.append("chart_encoding: missing aggregation")
    if encoding.get("series_count") == 1 and encoding.get("series_legend") is not False:
        errors.append("chart_encoding: duplicate legend")
    for failure in review.get("failures", []):
        errors.append(f"review: {failure}")
    return errors


if __name__ == "__main__":
    with open(sys.argv[1], encoding="utf-8") as source:
        errors = check(json.load(source))
    print(json.dumps(errors, ensure_ascii=False, indent=2))
    sys.exit(bool(errors))