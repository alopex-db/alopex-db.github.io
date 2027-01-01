"""Join explicit public attempt usage to verified work, never provider totals."""
from collections import Counter
from copy import deepcopy
from datetime import datetime, timezone
import json
import math
from pathlib import Path
import re

try:
    from . import t3_usage_ingest as t3
    from .flow_work_history import work_history
except ImportError:
    import t3_usage_ingest as t3
    from flow_work_history import work_history

PRODUCT = "alopex-db/alopex"
IDENTITY = ("work_id", "attempt_id", "agent_id", "repository")
MEASUREMENTS = ("tokens", "cost", "currency", "cost_basis", "unpriced_ratio",
                "unpriced_tokens", "priced_turns", "unpriced_turns", "elapsed_seconds")


def instant(value):
    if not isinstance(value, str):
        raise ValueError("Usage time must be explicit")
    result = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if not result.tzinfo:
        raise ValueError("Usage time requires timezone")
    return result.astimezone(timezone.utc)


def validate_usage(document):
    """Return allowlisted records; private binding metadata is never propagated."""
    if not isinstance(document, dict) or document.get("schema") != "flow-work-usage-v1":
        raise ValueError("Unsupported usage schema")
    repository = document.get("repository")
    if not isinstance(repository, str) or not re.fullmatch(r"[\w.-]+/[\w.-]+", repository):
        raise ValueError("Explicit repository required")
    instant(document.get("generated_at"))
    if not isinstance(document.get("records"), list):
        raise ValueError("Usage records required")
    result, identities = [], set()
    for row in document["records"]:
        if not isinstance(row, dict) or any(not isinstance(row.get(k), str) or not row[k] for k in IDENTITY):
            raise ValueError("Explicit work identity required")
        key = tuple(row[k] for k in IDENTITY)
        if key in identities or row["repository"] != repository:
            raise ValueError("Duplicate or foreign usage identity")
        identities.add(key)
        if type(row.get("pr")) is not int or row["pr"] <= 0:
            raise ValueError("Explicit PR required")
        shas = row.get("commit_shas")
        if not isinstance(shas, list) or not shas or any(not isinstance(s, str) or not re.fullmatch(r"[a-fA-F0-9]{40}", s) for s in shas):
            raise ValueError("Complete commit SHA required")
        if len(set(s.lower() for s in shas)) != len(shas):
            raise ValueError("Duplicate SHA")
        start, end = instant(row.get("started_at")), instant(row.get("ended_at"))
        if end < start:
            raise ValueError("Invalid work interval")
        for field in ("tokens", "cost", "elapsed_seconds", "unpriced_tokens", "priced_turns", "unpriced_turns"):
            if field in row and (type(row[field]) not in (int, float) or not math.isfinite(row[field]) or row[field] < 0):
                raise ValueError("Invalid measured value")
        if any(k in row and type(row[k]) is not int for k in ("tokens", "unpriced_tokens", "priced_turns", "unpriced_turns")):
            raise ValueError("Usage counts must be integers")
        elapsed = row.get("elapsed_seconds")
        if type(elapsed) not in (int, float) or abs(elapsed - (end - start).total_seconds()) > 0.001:
            raise ValueError("Elapsed time disagrees with scope")
        ratio = row.get("unpriced_ratio")
        if ratio is not None and (type(ratio) not in (int, float) or not math.isfinite(ratio) or not 0 <= ratio <= 1):
            raise ValueError("Invalid unpriced ratio")
        if row.get("cost") is not None and (row.get("currency") != "USD" or row.get("cost_basis") != "api_estimate" or not row.get("priced_turns")):
            raise ValueError("Cost requires priced API estimate evidence")
        if "tokens" in row and (row.get("usage_source") != "t3_session" or row.get("cost_basis") != "api_estimate"):
            raise ValueError("Usage source required")
        public = {k: row[k] for k in (*IDENTITY, "pr", "started_at", "ended_at", *MEASUREMENTS, "usage_source") if k in row}
        public["commit_shas"] = [s.lower() for s in shas]
        result.append(public)
    return result


def merge_usage(records, usage, repository=PRODUCT):
    """Require one exact identity/PR/SHA/scope match and reject conflicting values."""
    output = deepcopy(records)
    indexes = {}
    for index, row in enumerate(output):
        key = tuple(row.get(k, repository if k == "repository" else None) for k in IDENTITY)
        indexes.setdefault(key, []).append(index)
    counts = Counter()
    for measured in usage:
        candidates = indexes.get(tuple(measured[k] for k in IDENTITY), [])
        if len(candidates) != 1:
            counts["ambiguous" if candidates else "no_work_record"] += 1
            continue
        row = output[candidates[0]]
        shas = {s.lower() for s in [row.get("sha"), row.get("merge_sha"), *(row.get("commit_shas") or [])]
                if isinstance(s, str) and re.fullmatch(r"[a-fA-F0-9]{40}", s)}
        if row.get("pr") != measured["pr"] or not shas.intersection(measured["commit_shas"]):
            counts["pr_or_sha_mismatch"] += 1
            continue
        try:
            if any(instant(row.get(k)) != instant(measured[k]) for k in ("started_at", "ended_at")):
                raise ValueError("scope mismatch")
        except (TypeError, ValueError):
            counts["scope_mismatch"] += 1
            continue
        if any(row.get(k) is not None and row[k] != measured[k] for k in MEASUREMENTS if k in measured):
            counts["conflict"] += 1
            continue
        if "tokens" not in measured:
            counts["unmeasured"] += 1
            continue
        for key in (*MEASUREMENTS, "usage_source"):
            if key in measured:
                row[key] = measured[key]
        row["repository"] = measured["repository"]
        counts["linked"] += 1
    return output, dict(counts)


def refresh_local_data(data, previous, now, userdata_dir=None, usage_file=None, scan_t3=True):
    """Enrich local stream; failures retain each independent last good source."""
    data = deepcopy(data)
    attempted = now.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    states = {}
    userdata = t3.locate_t3_userdata(userdata_dir)
    old_cost = previous.get("cost_estimate")
    if old_cost:
        data["cost_estimate"] = old_cost
    if scan_t3 and (userdata_dir is not None or t3.find_usage_scan_cache(userdata)):
        try:
            snapshot = t3.build_public_snapshot(userdata)
            if not snapshot.get("daily") or not snapshot.get("source_updated_at"):
                raise ValueError("No observations")
            if old_cost and (old_cost.get("source_updated_at") or "") > snapshot["source_updated_at"]:
                raise ValueError("Older observations")
            snapshot["ingested_at"] = attempted
            data["cost_estimate"] = snapshot
            states["cost"] = {"status": "ok", "attempted_at": attempted,
                              "source_updated_at": snapshot["source_updated_at"]}
        except (OSError, ValueError, TypeError, KeyError, OverflowError):
            states["cost"] = {"status": "retained" if old_cost else "unavailable", "attempted_at": attempted}
    work = data.get("work_evidence") or {}
    # Restore identity-checked values before considering a new import, so a
    # refreshed GitHub record without usage cannot hide a measurement conflict.
    old_records = (previous.get("work_evidence") or {}).get("records") or []
    retained = []
    for row in old_records:
        if row.get("usage_source") != "t3_session":
            continue
        try:
            retained.extend(validate_usage({"schema": "flow-work-usage-v1", "repository": PRODUCT,
                                            "generated_at": attempted, "records": [row]}))
        except (ValueError, TypeError, KeyError):
            pass
    if work.get("records") and retained:
        work["records"], _ = merge_usage(work["records"], retained)
    if usage_file is not None:
        try:
            document = json.loads(Path(usage_file).read_text(encoding="utf-8"))
            usage = validate_usage(document)
            if document["repository"] != PRODUCT:
                raise ValueError("Foreign repository")
            records, counts = merge_usage(work.get("records") or [], usage)
            work["records"] = records
            states["work"] = {"status": "ok", "attempted_at": attempted,
                              "source_updated_at": document["generated_at"], "counts": counts}
        except (OSError, ValueError, TypeError, KeyError):
            states["work"] = {"status": "retained", "attempted_at": attempted}
    if work.get("history"):
        prs = [{"number": int(k), "created_at": r["created_at"]} for k, r in work["history"].items()]
        work["history"], work["periods"] = work_history(work["history"], prs, work.get("records") or [], now)
    if work:
        data["work_evidence"] = work
    data["usage_ingestion"] = states or previous.get("usage_ingestion", {})
    return data

