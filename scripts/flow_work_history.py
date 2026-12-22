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
            for field in ("tokens", "elapsed_seconds", "cost", "currency"):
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
            "first_attempt_resolved": sum(r.get("attempt_index") == 1 for r in resolved),
            "first_attempt_accepted": sum(r.get("attempt_index") == 1 and r.get("result") == "accepted"
                                          for r in resolved),
            "token_records": sum(r.get("tokens") is not None for r in recorded),
            "time_records": sum(r.get("elapsed_seconds") is not None for r in recorded),
            "cost_records": sum(r.get("cost") is not None and bool(r.get("currency")) for r in recorded),
            "intervention_records": sum(isinstance(r.get("interventions"), list) for r in recorded),
        }
    return history, periods
