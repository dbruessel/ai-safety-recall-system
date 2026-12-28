import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, Optional

DEFAULT_STATE_PATH = Path(__file__).resolve().parent / ".cron_state.json"


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def load_cron_state(path: Path = DEFAULT_STATE_PATH) -> Dict[str, Any]:
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def save_cron_state(state: Dict[str, Any], path: Path = DEFAULT_STATE_PATH) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, indent=2, sort_keys=True), encoding="utf-8")
    tmp.replace(path)


def get_soda_cooldown_remaining(state: Dict[str, Any]) -> Optional[float]:
    raw_until = state.get("soda_cooldown_until")
    if not raw_until:
        return None
    try:
        until = datetime.fromisoformat(str(raw_until))
        if until.tzinfo is None:
            until = until.replace(tzinfo=timezone.utc)
        rem = (until - _utc_now()).total_seconds()
        return rem if rem > 0 else None
    except Exception:
        return None


def record_soda_cooldown(
    state: Dict[str, Any],
    reason: str,
    retry_after_sec: Optional[float] = None,
    base_minutes: float = 30.0,
    max_minutes: float = 180.0,
) -> Dict[str, Any]:
    failures = int(state.get("soda_consecutive_failures") or 0) + 1
    scaled_sec = min(base_minutes * (2 ** min(failures - 1, 3)) * 60.0, max_minutes * 60.0)
    cooldown_sec = max(scaled_sec, float(retry_after_sec or 0.0))
    until = _utc_now() + timedelta(seconds=cooldown_sec)

    state["soda_consecutive_failures"] = failures
    state["soda_cooldown_until"] = until.isoformat()
    state["soda_cooldown_reason"] = reason[:240]
    return state


def clear_soda_cooldown(state: Dict[str, Any]) -> Dict[str, Any]:
    state["soda_consecutive_failures"] = 0
    state.pop("soda_cooldown_until", None)
    state.pop("soda_cooldown_reason", None)
    return state