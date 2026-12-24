"""Persist observed PR cohorts across the collector's bounded inventory scans."""
from datetime import datetime, timedelta, timezone


def work_history(previous, prs, records, now):
    """Keep only public identifiers and measured facts; a missing record is not zero usage."""
    today = now.astimezone(timezone.utc).date()
    first = today - timedelta(days=89)
    history = {}
    for key, row in (previous or {}).items():
        try:
            day = datetime.fromisoformat(row["created_at"].replace("Z", "+00:00")).date()
            if first <= day <= today:
                history[str(key)] = row
        except (KeyError, TypeError, ValueError):
            continue
    by_pr = {r["pr"]: r for r in records if isinstance(r.get("pr"), int)}
    for pr in prs:
        try:
            created = datetime.fromisoformat(pr["created_at"].replace("Z", "+00:00"))
            number = int(pr["number"])
            if not first <= created.astimezone(timezone.utc).date() <= today:
                continue
        except (KeyError, TypeError, ValueError):
            continue
        record = by_pr.get(number)
        item = {"created_at": pr["created_at"], "observed_at": now.isoformat(),
                "recorded": record is not None}
        if record:
            item["result"] = record.get("acceptance_result", "pending")
            item["attempt_index"] = record.get("attempt_index")
            item["acceptance_basis"] = record.get("acceptance_basis", "unknown")
            item["human_review_submissions"] = record.get("human_review_submissions")
            if isinstance(record.get("interventions"), list):
                item["interventions_observed"] = len(record["interventions"])
            for field in ("tokens", "elapsed_seconds", "cost", "currency", "cost_basis", "unpriced_ratio"):
                if record.get(field) is not None:
                    item[field] = record[field]
        history[str(number)] = item
    periods = {}
    for days in (1, 7, 30, 90):
        start = today - timedelta(days=days - 1)
        rows = [r for r in history.values()
                if start.isoformat() <= r["created_at"][:10] <= today.isoformat()]
        recorded = [r for r in rows if r["recorded"]]
        resolved = [r for r in recorded if r.get("result") in ("accepted", "rejected")]
        periods[str(days)] = {
            "observed_prs": len(rows), "recorded": len(recorded), "resolved": len(resolved),
            "accepted": sum(r.get("result") == "accepted" for r in resolved),
            "pending": len(recorded) - len(resolved),
            "acceptance_basis_counts": {basis: sum(r.get("acceptance_basis", "unknown") == basis for r in recorded)
                for basis in ("merged_ci", "closed_unmerged", "pending_evidence", "unknown")},
            "review_observed": sum(type(r.get("human_review_submissions")) is int for r in recorded),
            "first_attempt_resolved": sum(r.get("attempt_index") == 1 for r in resolved),
            "first_attempt_accepted": sum(r.get("attempt_index") == 1 and r.get("result") == "accepted"
                                          for r in resolved),
            "token_records": sum(r.get("tokens") is not None for r in recorded),
            "time_records": sum(r.get("elapsed_seconds") is not None for r in recorded),
            "cost_records": sum(r.get("cost") is not None and bool(r.get("currency")) for r in recorded),
            "api_estimated_cost_records": sum(
                r.get("cost") is not None and bool(r.get("currency")) and r.get("cost_basis") == "api_estimate"
                for r in recorded),
            "reported_cost_records": sum(
                r.get("cost") is not None and bool(r.get("currency")) and r.get("cost_basis") != "api_estimate"
                for r in recorded),
            "intervention_records": sum(type(r.get("interventions_observed")) is int for r in recorded),
        }
    return history, periods
