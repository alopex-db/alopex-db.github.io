"""Validate explicit work evidence before publication; absent evidence stays unknown."""
from datetime import datetime
import math

def validate_work_record(row):
    required = ("work_id", "attempt_id", "agent_id", "kind", "difficulty", "risk",
                "started_at", "acceptance_conditions", "acceptance_result")
    if not isinstance(row, dict) or any(not row.get(k) for k in required):
        raise ValueError("Missing work identity or acceptance evidence")
    if row["acceptance_result"] not in ("accepted", "rejected", "pending"):
        raise ValueError("Invalid acceptance result")
    datetime.fromisoformat(row["started_at"].replace("Z", "+00:00"))
    for field in ("interventions", "followup"):
        if field in row and not isinstance(row[field], list):
            raise ValueError("Invalid " + field)
    for field in ("tokens", "cost", "elapsed_seconds"):
        if row.get(field) is not None and (type(row[field]) not in (int, float) or
                                           not math.isfinite(row[field]) or row[field] < 0):
            raise ValueError("Invalid " + field)
    if row.get("cost") is not None and not row.get("currency"):
        raise ValueError("Cost requires currency")
    for event in row.get("interventions") or []:
        if not isinstance(event, dict) or event.get("kind") not in ("review", "correction", "return", "other") or event.get("weight") not in ("minor", "major", "unknown"):
            raise ValueError("Invalid intervention")
    # Publish only the explicitly supported fields. Free-form event bodies and
    # private metadata must remain in the source repository.
    allowed = required + ("tokens", "cost", "currency", "elapsed_seconds", "review_rounds",
                          "interventions", "followup", "ended_at", "attempt_index", "pr", "sha")
    return {k: row[k] for k in allowed if k in row}
