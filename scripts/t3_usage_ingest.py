"""Ingest T3 Code's accumulated local usage data into a sanitized public snapshot.

Locates `<t3-home>/userdata/usage-scan-cache-v*.json`, any newer raw Codex rollout
JSONL turns, and `usage-model-rates.json` (plus optional custom USD per 1M token
overrides). Emits aggregate UTC daily buckets, provider totals, token-type USD
API-equivalent estimates, and explicit Unpriced percentages without exposing
filesystem paths, session IDs, prompts, or hostnames.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import re
import tempfile


CACHE_PATTERN = re.compile(r"^usage-scan-cache-v(\d+)\.json$")
PROVIDER_PREFIXES = ("openai/", "anthropic/", "google/", "xai/", "meta/", "x-ai/")
SUPPORTED_PROVIDERS = ("codex", "claude", "gemini", "grok", "muse")


def locate_t3_userdata(explicit: str | Path | None = None) -> Path:
    if explicit:
        return Path(explicit)
    env_home = os.environ.get("T3CODE_HOME")
    if env_home:
        candidate = Path(env_home)
        return candidate / "userdata" if (candidate / "userdata").is_dir() else candidate
    return Path.home() / ".t3" / "userdata"


def find_usage_scan_cache(userdata_dir: Path) -> Path | None:
    if not userdata_dir.is_dir():
        return None
    matches: list[tuple[int, Path]] = []
    for entry in userdata_dir.iterdir():
        match = CACHE_PATTERN.match(entry.name)
        if match and entry.is_file():
            matches.append((int(match.group(1)), entry))
    if not matches:
        return None
    matches.sort(key=lambda item: item[0], reverse=True)
    return matches[0][1]


def _valid_rate(value: object) -> bool:
    return type(value) in (int, float) and math.isfinite(value) and value >= 0


def load_model_rates(userdata_dir: Path, custom_rates_path: str | Path | None = None) -> tuple[dict[str, dict], str | None]:
    rates: dict[str, dict] = {}
    pricing_updated_at: str | None = None
    rates_file = userdata_dir / "usage-model-rates.json"
    if rates_file.is_file():
        raw = json.loads(rates_file.read_text(encoding="utf-8"))
        fetched_ms = raw.get("fetchedAtMs")
        if type(fetched_ms) in (int, float) and math.isfinite(fetched_ms):
            pricing_updated_at = datetime.fromtimestamp(fetched_ms / 1000, tz=timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
        document = raw.get("document")
        if isinstance(document, dict):
            rates.update(document)
    if custom_rates_path:
        custom = json.loads(Path(custom_rates_path).read_text(encoding="utf-8"))
        if isinstance(custom, dict):
            for model_id, entry in custom.items():
                if not isinstance(entry, dict):
                    continue
                converted: dict[str, float] = {}
                for src, dst in (
                    ("input_per_1m", "input_cost_per_token"),
                    ("output_per_1m", "output_cost_per_token"),
                    ("cache_read_per_1m", "cache_read_input_token_cost"),
                    ("cache_write_per_1m", "cache_creation_input_token_cost"),
                ):
                    if src in entry and _valid_rate(entry[src]):
                        converted[dst] = float(entry[src]) / 1_000_000.0
                    elif dst in entry and _valid_rate(entry[dst]):
                        converted[dst] = float(entry[dst])
                if "input_cost_per_token" in converted and "output_cost_per_token" in converted:
                    rates[str(model_id)] = converted
    return rates, pricing_updated_at


def lookup_rate(rates: dict[str, dict], model_name: str | None) -> dict | None:
    if not model_name or not isinstance(model_name, str):
        return None
    entry = rates.get(model_name)
    if not entry:
        for prefix in PROVIDER_PREFIXES:
            if prefix + model_name in rates:
                entry = rates[prefix + model_name]
                break
    if not entry:
        suffix = "/" + model_name
        for key, value in rates.items():
            if key.endswith(suffix):
                entry = value
                break
    if not isinstance(entry, dict):
        return None
    if not (_valid_rate(entry.get("input_cost_per_token")) and _valid_rate(entry.get("output_cost_per_token"))):
        return None
    return entry


def _parse_iso_ms(value: str | None) -> int | None:
    if not value or not isinstance(value, str):
        return None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            return None
        return int(dt.timestamp() * 1000)
    except ValueError:
        return None


def _scan_codex_jsonl_tail(file_path: Path, after_ts_ms: int, seen_keys: set[str], session_id: str | None = None) -> list[dict]:
    turns: list[dict] = []
    current_model: str | None = None
    cumulative_seen: set[str] = set()
    try:
        with file_path.open(encoding="utf-8", errors="replace") as handle:
            for line in handle:
                if "turn_context" not in line and "token_count" not in line:
                    continue
                try:
                    obj = json.loads(line)
                except ValueError:
                    continue
                kind = obj.get("type")
                payload = obj.get("payload") or {}
                if kind == "turn_context" and isinstance(payload.get("model"), str):
                    current_model = payload["model"]
                elif kind == "event_msg" and payload.get("type") == "token_count":
                    ts_ms = _parse_iso_ms(obj.get("timestamp"))
                    if ts_ms is None:
                        continue
                    info = payload.get("info") or {}
                    cumulative = info.get("total_token_usage")
                    if isinstance(cumulative, dict):
                        counter = json.dumps(cumulative, sort_keys=True)
                        if counter in cumulative_seen:
                            continue
                        cumulative_seen.add(counter)
                    # Observe counters before the watermark too: a later repeated
                    # event must not duplicate a turn already present in the cache.
                    if ts_ms <= after_ts_ms:
                        continue
                    last = info.get("last_token_usage")
                    if not isinstance(last, dict):
                        continue
                    raw_input = int(last.get("input_tokens") or 0)
                    cache_read = int(last.get("cached_input_tokens") or 0)
                    cache_write = int(last.get("cache_write_input_tokens") or 0)
                    output = int(last.get("output_tokens") or 0)
                    non_cached_input = max(0, raw_input - cache_read)
                    dedup_key = f"codex:{file_path.name}:{ts_ms}:{non_cached_input}:{cache_read}:{output}"
                    if dedup_key in seen_keys:
                        continue
                    seen_keys.add(dedup_key)
                    turns.append({
                        "ts_ms": ts_ms,
                        "provider": "codex",
                        "model": current_model,
                        "session_id": session_id,
                        "input": non_cached_input,
                        "cache_read": cache_read,
                        "cache_write": cache_write,
                        "output": output,
                    })
    except OSError:
        return []
    return turns


def collect_turns(userdata_dir: Path, include_live_logs: bool = True) -> list[dict]:
    cache_path = find_usage_scan_cache(userdata_dir)
    if not cache_path:
        return []
    cache = json.loads(cache_path.read_text(encoding="utf-8"))
    models = cache.get("models") if isinstance(cache.get("models"), list) else []
    sessions = cache.get("sessions") if isinstance(cache.get("sessions"), list) else []
    files = cache.get("files") if isinstance(cache.get("files"), dict) else {}
    turns: list[dict] = []
    seen_keys: set[str] = set()

    for fpath, fdata in files.items():
        if not isinstance(fdata, dict):
            continue
        provider = str(fdata.get("p") or "unknown").lower()
        max_ts = 0
        file_session: str | None = None
        for rec in fdata.get("r") or []:
            if not isinstance(rec, list) or len(rec) < 8:
                continue
            ts_ms = rec[0]
            if type(ts_ms) not in (int, float) or not math.isfinite(ts_ms):
                continue
            ts_int = int(ts_ms)
            if ts_int > max_ts:
                max_ts = ts_int
            midx = rec[1]
            sidx = rec[2] if len(rec) > 2 else None
            model = models[midx] if isinstance(midx, int) and 0 <= midx < len(models) else None
            session_id = sessions[sidx] if isinstance(sidx, int) and 0 <= sidx < len(sessions) else None
            if session_id:
                file_session = session_id
            inp = max(0, int(rec[3] or 0))
            cr = max(0, int(rec[4] or 0))
            cw = max(0, int(rec[5] or 0))
            out = max(0, int(rec[6] or 0))
            # Equal usage at the same time in different sessions is not a duplicate.
            dedup = f"{provider}:{rec[8]}" if len(rec) > 8 and rec[8] else f"{provider}:{fpath}:{ts_int}:{inp}:{cr}:{cw}:{out}"
            if dedup in seen_keys:
                continue
            seen_keys.add(dedup)
            turns.append({
                "ts_ms": ts_int,
                "provider": provider,
                "model": model,
                "session_id": session_id,
                "input": inp,
                "cache_read": cr,
                "cache_write": cw,
                "output": out,
            })
        if include_live_logs and provider == "codex" and fpath.endswith(".jsonl"):
            path_obj = Path(fpath)
            cached_size = fdata.get("s")
            try:
                if path_obj.is_file() and (not isinstance(cached_size, int) or path_obj.stat().st_size > cached_size):
                    turns.extend(_scan_codex_jsonl_tail(path_obj, max_ts, seen_keys, file_session))
            except OSError:
                pass
    return turns


def build_public_snapshot(
    userdata_dir: Path,
    custom_rates_path: str | Path | None = None,
    include_live_logs: bool = True,
    max_days: int = 92,
) -> dict:
    """Build a privacy-safe aggregate snapshot from T3's accumulated local data."""
    turns = collect_turns(userdata_dir, include_live_logs=include_live_logs)
    rates, pricing_updated_at = load_model_rates(userdata_dir, custom_rates_path)

    daily_map: dict[str, dict] = {}
    model_map: dict[tuple[str, str], dict] = {}
    session_turns: dict[str, list[dict]] = defaultdict(list)
    newest_ts = 0

    for turn in turns:
        ts_ms = turn["ts_ms"]
        if ts_ms > newest_ts:
            newest_ts = ts_ms
        date = datetime.fromtimestamp(ts_ms / 1000, tz=timezone.utc).strftime("%Y-%m-%d")
        provider = turn["provider"] if turn["provider"] in SUPPORTED_PROVIDERS else "other"
        model = str(turn["model"] or "unknown")
        inp, cr, cw, out = turn["input"], turn["cache_read"], turn["cache_write"], turn["output"]
        total_tok = inp + cr + cw + out
        work_tok = inp + out
        session_turns[provider].append({"date": date, "session_id": turn.get("session_id")})

        bucket = daily_map.setdefault(date, {
            "date": date,
            "api_estimate_usd": 0.0,
            "input_usd": 0.0,
            "output_usd": 0.0,
            "cache_read_usd": 0.0,
            "cache_write_usd": 0.0,
            "priced_tokens": 0,
            "unpriced_tokens": 0,
            "total_tokens": 0,
            "work_tokens": 0,
            "priced_turns": 0,
            "unpriced_turns": 0,
            "providers": {},
            "unpriced_models": defaultdict(int),
        })
        p_bucket = bucket["providers"].setdefault(provider, {
            "api_estimate_usd": 0.0,
            "priced_tokens": 0,
            "unpriced_tokens": 0,
            "work_tokens": 0,
            "priced_turns": 0,
            "unpriced_turns": 0,
        })
        m_entry = model_map.setdefault((provider, model), {
            "provider": provider,
            "model": model,
            "priced": False,
            "api_estimate_usd": 0.0,
            "total_tokens": 0,
            "work_tokens": 0,
            "turns": 0,
        })

        bucket["total_tokens"] += total_tok
        bucket["work_tokens"] += work_tok
        p_bucket["work_tokens"] += work_tok
        m_entry["total_tokens"] += total_tok
        m_entry["work_tokens"] += work_tok
        m_entry["turns"] += 1

        rate = lookup_rate(rates, model)
        # A missing cache price is unknown, not the regular input price.
        if rate and ((cr and not _valid_rate(rate.get("cache_read_input_token_cost"))) or
                     (cw and not _valid_rate(rate.get("cache_creation_input_token_cost")))):
            rate = None
        if rate is not None:
            in_r = float(rate["input_cost_per_token"])
            out_r = float(rate["output_cost_per_token"])
            cr_r = float(rate.get("cache_read_input_token_cost") or 0)
            cw_r = float(rate.get("cache_creation_input_token_cost") or 0)
            in_usd = inp * in_r
            out_usd = out * out_r
            cr_usd = cr * cr_r
            cw_usd = cw * cw_r
            usd = in_usd + out_usd + cr_usd + cw_usd

            bucket["api_estimate_usd"] += usd
            bucket["input_usd"] += in_usd
            bucket["output_usd"] += out_usd
            bucket["cache_read_usd"] += cr_usd
            bucket["cache_write_usd"] += cw_usd
            bucket["priced_tokens"] += total_tok
            bucket["priced_turns"] += 1

            p_bucket["api_estimate_usd"] += usd
            p_bucket["priced_tokens"] += total_tok
            p_bucket["priced_turns"] += 1

            m_entry["priced"] = True
            m_entry["api_estimate_usd"] += usd
            m_entry["input_per_1m"] = round(in_r * 1_000_000, 6)
            m_entry["output_per_1m"] = round(out_r * 1_000_000, 6)
            m_entry["cache_read_per_1m"] = round(cr_r * 1_000_000, 6)
            m_entry["cache_write_per_1m"] = round(cw_r * 1_000_000, 6)
        else:
            bucket["unpriced_tokens"] += total_tok
            bucket["unpriced_turns"] += 1
            bucket["unpriced_models"][model] += total_tok
            p_bucket["unpriced_tokens"] += total_tok
            p_bucket["unpriced_turns"] += 1

    sorted_dates = sorted(daily_map.keys())
    if max_days and len(sorted_dates) > max_days:
        sorted_dates = sorted_dates[-max_days:]

    daily_out = []
    for date in sorted_dates:
        row = daily_map[date]
        daily_out.append({
            "date": date,
            "api_estimate_usd": round(row["api_estimate_usd"], 4),
            "input_usd": round(row["input_usd"], 4),
            "output_usd": round(row["output_usd"], 4),
            "cache_read_usd": round(row["cache_read_usd"], 4),
            "cache_write_usd": round(row["cache_write_usd"], 4),
            "priced_tokens": row["priced_tokens"],
            "unpriced_tokens": row["unpriced_tokens"],
            "total_tokens": row["total_tokens"],
            "work_tokens": row["work_tokens"],
            "priced_turns": row["priced_turns"],
            "unpriced_turns": row["unpriced_turns"],
            "providers": {
                prov: {
                    "api_estimate_usd": round(vals["api_estimate_usd"], 4),
                    "priced_tokens": vals["priced_tokens"],
                    "unpriced_tokens": vals["unpriced_tokens"],
                    "work_tokens": vals["work_tokens"],
                    "priced_turns": vals["priced_turns"],
                    "unpriced_turns": vals["unpriced_turns"],
                }
                for prov, vals in sorted(row["providers"].items())
            },
            "unpriced_models": dict(sorted(row["unpriced_models"].items())),
        })

    models_out = []
    for (_, _), entry in sorted(model_map.items(), key=lambda kv: (-kv[1]["api_estimate_usd"], -kv[1]["total_tokens"], kv[0])):
        item = dict(entry)
        item["api_estimate_usd"] = round(item["api_estimate_usd"], 4)
        models_out.append(item)

    source_updated_at = (
        datetime.fromtimestamp(newest_ts / 1000, tz=timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
        if newest_ts > 0 else None
    )
    session_counts: dict[str, dict[str, int | None]] = {}
    session_counts_as_of = datetime.fromtimestamp(newest_ts / 1000, tz=timezone.utc).strftime("%Y-%m-%d") if newest_ts else None
    if session_counts_as_of:
        end_day = datetime.fromisoformat(session_counts_as_of).date()
        for window_days in (1, 7, 30, 90):
            start_day = end_day.fromordinal(end_day.toordinal() - window_days + 1).isoformat()
            counts: dict[str, int | None] = {}
            for provider, rows in session_turns.items():
                in_window = [row for row in rows if start_day <= row["date"] <= session_counts_as_of]
                if not in_window:
                    continue
                ids = {row["session_id"] for row in in_window if row["session_id"]}
                counts[provider] = None if any(not row["session_id"] for row in in_window) else len(ids)
            session_counts[str(window_days)] = counts
    return {
        "schema": "flow-t3-usage-v1",
        "source": "t3_userdata_cache",
        "scope": "local_t3_all_sessions",
        "cost_basis": "api_estimate",
        "currency": "USD",
        "source_updated_at": source_updated_at,
        "session_counts_as_of": session_counts_as_of,
        "provider_session_counts": session_counts,
        "pricing_updated_at": pricing_updated_at,
        "custom_rates_applied": bool(custom_rates_path),
        "daily": daily_out,
        "models": models_out,
    }


def refresh_snapshot(output: Path, userdata_dir: Path, *, now=None, **options) -> dict:
    """Atomically publish a valid observation; a failed/empty scan leaves old bytes.

    ingested_at is the refresh time; source_updated_at remains the last observed
    usage event and must never advance simply because a timer ran.
    """
    snapshot = build_public_snapshot(userdata_dir, **options)
    if not snapshot.get("daily") or not snapshot.get("source_updated_at"):
        raise ValueError("No usage observations; previous snapshot retained")
    previous = None
    if output.exists():
        previous = json.loads(output.read_text(encoding="utf-8"))
        if (previous.get("schema") == "flow-t3-usage-v1" and
                (previous.get("source_updated_at") or "") > snapshot["source_updated_at"]):
            raise ValueError("Older usage observations; previous snapshot retained")
    snapshot["ingested_at"] = (now or datetime.now(timezone.utc)).astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    # Repeating an identical collection does not fabricate a new source version.
    if previous and {k: v for k, v in previous.items() if k != "ingested_at"} == {k: v for k, v in snapshot.items() if k != "ingested_at"}:
        return previous
    output.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=".t3-usage-", dir=output.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(snapshot, handle, indent=2, ensure_ascii=False, allow_nan=False)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, output)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)
    return snapshot


def main() -> int:
    parser = argparse.ArgumentParser(description="Export sanitized public API-estimate usage snapshot from T3 userdata.")
    parser.add_argument("--t3-userdata-dir", type=Path, default=None)
    parser.add_argument("--custom-rates", type=Path, default=None)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--no-live-logs", action="store_true")
    parser.add_argument("--max-days", type=int, default=92)
    args = parser.parse_args()
    snapshot = refresh_snapshot(
        args.output,
        userdata_dir=locate_t3_userdata(args.t3_userdata_dir),
        custom_rates_path=args.custom_rates,
        include_live_logs=not args.no_live_logs,
        max_days=args.max_days,
    )
    print(json.dumps({"status": "ok", "source_updated_at": snapshot["source_updated_at"],
                      "days": len(snapshot["daily"])}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())


