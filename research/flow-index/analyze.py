"""Reproduce the descriptive mean decomposition in observations.json."""
import json
import statistics
from collections import defaultdict
from pathlib import Path


def decompose(rows):
    layers = [defaultdict(list), defaultdict(list)]
    for period, layer, value in rows:
        layers[period][layer].append(value)
    common = set(layers[0]) & set(layers[1])
    counts = [sum(len(layer[g]) for g in common) for layer in layers]
    if not all(counts):
        raise ValueError("No common strata")
    means = [{g: statistics.mean(layer[g]) for g in common} for layer in layers]
    weights = [{g: len(layer[g]) / n for g in common} for layer, n in zip(layers, counts)]
    before = sum(weights[0][g] * means[0][g] for g in common)
    after = sum(weights[1][g] * means[1][g] for g in common)
    standard = sum(weights[0][g] * means[1][g] for g in common)
    return dict(n=counts, before=before, after=after, standardized=standard,
                within=standard-before, composition=after-standard,
                excluded=[sum(map(len, layer.values()))-n for layer,n in zip(layers,counts)])


def analyze(data):
    period = lambda date: int(date[:10] >= data["period_boundary"])
    from datetime import datetime
    hours = lambda p: (datetime.fromisoformat(p["merged"].replace("Z","+00:00")) -
                       datetime.fromisoformat(p["created"].replace("Z","+00:00"))).total_seconds()/3600
    rows = {"merge_hours": [], "job_hours": [], "failure_percent": [], "wait_minutes": []}
    for p in data["prs"]:
        size = p["additions"] + p["deletions"]
        layer = "0-50" if size <= 50 else "51-300" if size <= 300 else "301+"
        rows["merge_hours"].append((period(p["merged"]),layer,hours(p)))
    for r in data["ci"]:
        p, scope = period(r["created"]), r["scope"] or "unknown"
        if r["job_minutes"] is not None:
            rows["job_hours"].append((p,scope,r["job_minutes"]/60))
        if r["conclusion"] in ("success","failure","timed_out","startup_failure"):
            rows["failure_percent"].append((p,scope,0 if r["conclusion"] == "success" else 100))
        for os, values in (r["wait_by_os"] or {}).items():
            rows["wait_minutes"].extend((p,scope+"/"+os,v) for v in values.get("values", []))
    return {key: decompose(values) for key,values in rows.items()}


if __name__ == "__main__":
    data = json.loads(Path(__file__).with_name("observations.json").read_text(encoding="utf-8"))
    print(json.dumps(analyze(data), indent=2))
