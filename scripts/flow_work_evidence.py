"""Validate explicit work evidence before publication; absent evidence stays unknown."""
from datetime import datetime
import math
import re


def _parse_aware_iso(value, field):
    dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if dt.tzinfo is None:
        raise ValueError(field + " requires timezone")
    return dt


def validate_work_record(row):
    required = ("work_id", "attempt_id", "agent_id", "kind", "difficulty", "risk",
                "started_at", "acceptance_conditions", "acceptance_result")
    if not isinstance(row, dict) or any(not row.get(k) for k in required):
        raise ValueError("Missing work identity or acceptance evidence")
    if row["acceptance_result"] not in ("accepted", "rejected", "pending"):
        raise ValueError("Invalid acceptance result")
    if row.get("repository") is not None and (not isinstance(row["repository"], str) or
            not re.fullmatch(r"[\w.-]+/[\w.-]+", row["repository"])):
        raise ValueError("Invalid repository")
    if row.get("usage_source") is not None and row["usage_source"] != "t3_session":
        raise ValueError("Invalid usage_source")
    start_dt = _parse_aware_iso(row["started_at"], "started_at")
    end_dt = _parse_aware_iso(row["ended_at"], "ended_at") if row.get("ended_at") else None
    if end_dt is not None and end_dt < start_dt:
        raise ValueError("ended_at precedes started_at")
    for field in ("interventions", "followup"):
        if field in row and not isinstance(row[field], list):
            raise ValueError("Invalid " + field)
    for field in ("tokens", "cost", "elapsed_seconds", "unpriced_tokens"):
        if row.get(field) is not None and (type(row[field]) not in (int, float) or
                                           not math.isfinite(row[field]) or row[field] < 0):
            raise ValueError("Invalid " + field)
    if row.get("cost") is not None and not row.get("currency"):
        raise ValueError("Cost requires currency")
    if row.get("cost_basis") is not None and row["cost_basis"] not in ("api_estimate", "reported"):
        raise ValueError("Invalid cost_basis")
    if row.get("unpriced_ratio") is not None and (
            type(row["unpriced_ratio"]) not in (int, float) or
            not math.isfinite(row["unpriced_ratio"]) or not 0 <= row["unpriced_ratio"] <= 1):
        raise ValueError("Invalid unpriced_ratio")
    for field in ("priced_turns", "unpriced_turns"):
        if row.get(field) is not None and (type(row[field]) is not int or row[field] < 0):
            raise ValueError("Invalid " + field)
    if row.get("commit_shas") is not None:
        if not isinstance(row["commit_shas"], list) or any(
                not isinstance(sha, str) or not re.fullmatch(r"[0-9a-fA-F]{7,40}", sha)
                for sha in row["commit_shas"]):
            raise ValueError("Invalid commit_shas")
    for event in row.get("interventions") or []:
        if not isinstance(event, dict) or event.get("kind") not in ("review", "correction", "return", "other") or event.get("weight") not in ("minor", "major", "unknown"):
            raise ValueError("Invalid intervention")
    # Publish only the explicitly supported fields. Free-form event bodies and
    # private metadata must remain in the source repository.
    allowed = required + ("tokens", "cost", "currency", "cost_basis", "unpriced_ratio",
                          "unpriced_tokens", "priced_turns", "unpriced_turns",
                          "elapsed_seconds", "review_rounds", "interventions",
                          "followup", "ended_at", "attempt_index", "pr", "sha", "commit_shas",
                          "repository", "usage_source")
    result = {k: row[k] for k in allowed if k in row}
    # Derive elapsed execution time strictly from explicit work boundaries.
    if result.get("elapsed_seconds") is None and end_dt is not None:
        result["elapsed_seconds"] = round((end_dt - start_dt).total_seconds(), 3)
    return result

