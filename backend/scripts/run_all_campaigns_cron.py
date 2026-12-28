import argparse
import hashlib
import inspect
import json
import os
import random
import re
import sys
import time
import urllib.parse
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

import requests
from dotenv import load_dotenv
from supabase import Client, create_client

# Ensure backend/scripts is importable regardless of current working directory
SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

# Load environment variables from backend/.env, .env.local, or .env
repo_root = Path(__file__).resolve().parents[2]
for env_path in [repo_root / "backend" / ".env", repo_root / ".env.local", repo_root / ".env"]:
    if env_path.exists():
        load_dotenv(dotenv_path=env_path, override=False)

from soda_cooldown import (
    clear_soda_cooldown,
    get_soda_cooldown_remaining,
    load_cron_state,
    record_soda_cooldown,
    save_cron_state,
)
from soda_nhtsa_enricher import (
    decode_vins_batch,
    fetch_inspected_vins_for_dots,
    http,
    is_valid_corporate_email,
    match_nhtsa_recalls,
    sanitize_company,
    soda_get,
)

SUPABASE_URL = os.getenv("SUPABASE_URL") or os.getenv("NEXT_PUBLIC_SUPABASE_URL")
SUPABASE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SUPABASE_KEY")
MILLIONVERIFIER_API_KEY = os.getenv("MILLIONVERIFIER_API_KEY", "").strip()
INSTANTLY_API_KEY = os.getenv("INSTANTLY_API_KEY", "").strip()
RESEND_API_KEY = os.getenv("RESEND_API_KEY", "").strip()
DIGEST_TO_EMAIL = os.getenv("RESEND_REPLY_TO", "dennis@recalllogic.ai")

PAUSE_CAMPAIGN_A = os.getenv("PAUSE_CAMPAIGN_A", "true").strip().lower() in {"1", "true", "yes"}
ENABLED_CAMPAIGNS = {
    c.strip().upper()
    for c in os.getenv("ENABLED_CAMPAIGNS", "A,B,C,D").split(",")
    if c.strip()
}
INSPECTION_MIN_DATE = os.getenv("INSPECTION_MIN_DATE", "20210101").strip()
ALLOW_RECALL_FALLBACK = os.getenv("ALLOW_RECALL_FALLBACK", "true").strip().lower() in {"1", "true", "yes"}

SECONDARY_CONTACT_MIN_UNITS = int(os.getenv("SECONDARY_CONTACT_MIN_UNITS", "50"))
SECONDARY_CONTACT_MAX_PER_DOT = int(os.getenv("SECONDARY_CONTACT_MAX_PER_DOT", "2"))
SECONDARY_CONTACT_COOLDOWN_DAYS = int(os.getenv("SECONDARY_CONTACT_COOLDOWN_DAYS", "30"))

CRON_STATE_TABLE = os.getenv("CRON_STATE_TABLE", "cron_state").strip()
SODA_CURSOR_STATE_KEY = os.getenv("SODA_CURSOR_STATE_KEY", "soda_offsets_v1").strip()
DEFAULT_CURSOR_PATH = Path(__file__).resolve().parent.parent / ".soda_cursor.json"
SODA_CURSOR_PATH = Path(os.getenv("SODA_CURSOR_PATH", str(DEFAULT_CURSOR_PATH)))

if not SUPABASE_URL or not SUPABASE_KEY:
    raise RuntimeError("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in environment.")
if not INSTANTLY_API_KEY:
    raise RuntimeError("Missing INSTANTLY_API_KEY in environment.")
if not MILLIONVERIFIER_API_KEY:
    raise RuntimeError("Missing MILLIONVERIFIER_API_KEY in environment.")

supabase: Client = create_client(SUPABASE_URL, SUPABASE_KEY)

CAMPAIGN_IDS = {
    "A": os.getenv("INSTANTLY_CAMPAIGN_A_ID", "0a1d7fef-9ad5-4b2f-983e-866e04dea218").strip(),
    "B": os.getenv("INSTANTLY_CAMPAIGN_B_ID", "9ae676a7-a882-4ac5-92b0-12b24b2974d9").strip(),
    "C": os.getenv("INSTANTLY_CAMPAIGN_C_ID", "92d0c185-8436-4600-be9c-94576839782d").strip(),
    "D": os.getenv("INSTANTLY_CAMPAIGN_D_ID", "1ee7edf4-45f1-4827-9bf2-3db987d86b19").strip(),
}

EXCLUDED_COMPONENT_KEYWORDS = ("LABEL", "PLACARD", "OWNER'S MANUAL", "INFORMATIONAL")

NON_PC_BROKER_REGEX = re.compile(
    r"\b("
    r"benefit|benefits|multicare|medicare|medicaid|health|healthcare|dental|vision|"
    r"life\s+ins|family\s+life|supplemental|annuit|wealth|retirement|pension|financial\s+planning|"
    r"title\s+agency|escrow|realty|mortgage|bail\s+bond|bail\s+bonds|pet\s+ins|travel\s+ins"
    r")",
    re.IGNORECASE,
)

GENERIC_INBOXES = {
    "admin", "dispatch", "accounting", "accounts", "info", "ap", "acctg",
    "apinvoices", "contact", "order", "orders", "purchasing", "sales",
    "office", "officemngr", "truckshop", "fleet", "pallets", "hotshot",
    "inquiries", "billing", "service", "support", "help", "operations",
    "ops", "quote", "hr", "compliance", "staff", "maintenance", "hq",
    "towing", "safety", "mcs", "dot", "fmcsa", "permits", "dispatching",
    "underwriting", "submissions", "programs", "mga", "claims", "loss",
}

GENERIC_ROLE_TYPO_REGEX = re.compile(
    r"^(dispacth|disptach|saftey|safty|acounting|accouting|supprot|suppport|admn|offce|complience|bililng|operatons|logisitcs)[._-]?.*@",
    re.IGNORECASE,
)

COMMON_SHORT_NAMES = {
    "mike", "carrie", "jennifer", "tom", "ryan", "sandra", "scott", "todd",
    "ron", "pat", "moe", "edwin", "jeff", "amber", "donnie", "ken", "chris",
    "paul", "rigo", "joe", "ray", "tyler", "debbie", "brent", "sara", "dani",
    "elisa", "jenny", "kevin", "tanya", "john", "becky", "tina", "dain", "wes",
    "natasia", "brian", "chad", "dave", "dan", "steve", "mark", "greg", "lisa",
    "katelin", "leo", "laurent", "beth", "dustin", "collin", "amy", "nicole",
    "margie", "manuel", "linda", "emily", "martin", "michael", "max", "glenna",
    "jodi", "tara", "glenn", "jim", "randy", "mary", "ashley", "karen",
    "william", "kaitlyn", "haley", "moti", "nancy", "katie", "marybeth",
    "tanner", "joann", "david", "troy", "meghan", "laurie", "ed", "adrienne",
    "justin", "shawna", "cortney", "wayne", "eric", "benji", "pamela", "rick",
    "sol", "phil", "goran", "ronen", "melissa",
}

NICKNAMES = {
    "thomas": ["tom", "tommy"],
    "william": ["will", "bill", "billy"],
    "robert": ["rob", "bob", "bobby"],
    "richard": ["rick", "rich", "dick"],
    "james": ["jim", "jimmy", "jamie"],
    "joseph": ["joe", "joey"],
    "michael": ["mike"],
    "edward": ["ed", "eddie"],
    "charles": ["charlie", "chuck"],
    "christopher": ["chris"],
    "daniel": ["dan", "danny"],
    "matthew": ["matt"],
    "anthony": ["tony"],
    "stephen": ["steve"],
    "steven": ["steve"],
    "kenneth": ["ken", "kenny"],
    "timothy": ["tim"],
    "jeffrey": ["jeff"],
    "gregory": ["greg"],
    "ronald": ["ron"],
    "donald": ["don"],
    "douglas": ["doug"],
    "lawrence": ["larry"],
    "phillip": ["phil"],
    "patrick": ["pat"],
    "benjamin": ["ben"],
    "jonathan": ["jon"],
    "katherine": ["katie", "kathy", "kate"],
    "elizabeth": ["beth", "liz"],
    "margaret": ["margie", "meg", "peggy"],
    "susan": ["sue", "susie"],
    "patricia": ["pat", "patty", "trish"],
    "jennifer": ["jen", "jenny"],
}

RECALL_CACHE: Dict[Tuple[str, str, int], List[Dict[str, Any]]] = {}


def _parse_iso_dt(value: Any) -> Optional[datetime]:
    if not value:
        return None
    s = str(value).strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except Exception:
        return None


def _load_local_cursors() -> Dict[str, int]:
    try:
        if SODA_CURSOR_PATH.exists():
            data = json.loads(SODA_CURSOR_PATH.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return {str(k): max(0, int(v)) for k, v in data.items()}
    except Exception:
        pass
    return {}


def _save_local_cursors(cursors: Dict[str, int]) -> None:
    try:
        SODA_CURSOR_PATH.parent.mkdir(parents=True, exist_ok=True)
        SODA_CURSOR_PATH.write_text(json.dumps(cursors, indent=2), encoding="utf-8")
    except Exception as exc:
        print(f"   [CURSOR WARN] Could not save local cursor {SODA_CURSOR_PATH}: {exc}")


def load_soda_cursors() -> Dict[str, int]:
    local_cursors = _load_local_cursors()
    try:
        res = (
            supabase.table(CRON_STATE_TABLE)
            .select("value_json")
            .eq("key", SODA_CURSOR_STATE_KEY)
            .limit(1)
            .execute()
        )
        rows = res.data or []
        if rows:
            raw = rows[0].get("value_json") or {}
            if isinstance(raw, str):
                raw = json.loads(raw)
            if isinstance(raw, dict):
                remote_cursors = {str(k): max(0, int(v)) for k, v in raw.items()}
                merged = {**local_cursors, **remote_cursors}
                for k, v in local_cursors.items():
                    merged[k] = max(merged.get(k, 0), v)
                return merged
    except Exception as exc:
        print(f"   [CURSOR INFO] Supabase {CRON_STATE_TABLE} read fallback to local: {str(exc)[:140]}")
    return local_cursors


def save_soda_cursors(cursors: Dict[str, int]) -> None:
    clean_cursors = {str(k): max(0, int(v)) for k, v in cursors.items()}
    _save_local_cursors(clean_cursors)
    try:
        supabase.table(CRON_STATE_TABLE).upsert(
            {
                "key": SODA_CURSOR_STATE_KEY,
                "value_json": clean_cursors,
                "updated_at": datetime.now(timezone.utc).isoformat(),
            },
            on_conflict="key",
        ).execute()
        print(f"   [CURSOR OK] Saved {CRON_STATE_TABLE}:{SODA_CURSOR_STATE_KEY} -> {clean_cursors}")
    except Exception as exc:
        print(f"   [CURSOR WARN] Supabase {CRON_STATE_TABLE} write failed (kept local): {str(exc)[:140]}")


def clean_email(raw_email: str) -> str:
    if not raw_email:
        return ""
    first_candidate = str(raw_email).replace(";", "/").replace(",", "/").split("/")[0].strip()
    cleaned = first_candidate.rstrip(".;, ").lower()
    if not re.match(r"^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$", cleaned):
        return ""
    if re.search(r"@(?:gmail|yahoo|hotmail|outlook)\.co$", cleaned, re.IGNORECASE):
        return ""
    return cleaned


def is_generic_role_email(email: str) -> bool:
    if not email or "@" not in email:
        return True
    normalized = email.strip().lower()
    if GENERIC_ROLE_TYPO_REGEX.match(normalized):
        return True
    local = normalized.split("@")[0].strip()
    if local in GENERIC_INBOXES:
        return True
    if re.search(
        r"transport|dispatch|safety|trucking|info|office|admin|fleet|logistics|accounting|billing|compliance|apinvoices|acctg|underwriting|submissions",
        local,
    ):
        return True
    return False


def is_non_pc_broker(company_name: str, email: str) -> bool:
    domain_root = email.split("@")[-1].split(".")[0] if "@" in email else ""
    return bool(NON_PC_BROKER_REGEX.search(f"{company_name or ''} {domain_root}"))


def clean_company_name(name: str, email: str = "") -> str:
    s = ""
    if name and str(name).strip().lower() != "nan":
        s = sanitize_company(str(name))
        s = re.sub(r"'S\b", "'s", s)
        for pat, rep in [
            (r"\bLlc\b", "LLC"),
            (r"\bUsa\b", "USA"),
            (r"\bLp\b", "LP"),
            (r"\bLlp\b", "LLP"),
            (r"\bPllc\b", "PLLC"),
            (r"\bMga\b", "MGA"),
        ]:
            s = re.sub(pat, rep, s)
    if not s and name and str(name).strip().lower() != "nan":
        s = re.sub(r"\s+", " ", str(name)).strip(" ,.-").title()
    if not s and email and "@" in email:
        s = email.split("@")[-1].split(".")[0].replace("-", " ").replace("_", " ").title()
    return s


def extract_aligned_names(raw_first: str, raw_last: str, email: str) -> Tuple[str, str]:
    if not email or "@" not in email or is_generic_role_email(email):
        return "", ""
    local = email.split("@")[0].lower().strip()
    fn = (raw_first or "").strip().split(",")[0].strip().title()
    ln = (raw_last or "").strip().split(",")[0].strip().title()
    if ln.lower() == "nan":
        ln = ""

    if fn and fn.lower() != "nan":
        fn_lower = fn.lower()
        if fn_lower in local or (len(fn_lower) >= 3 and fn_lower[:3] in local):
            return fn, ln
        for full_n, nicks in NICKNAMES.items():
            if fn_lower == full_n and any(nk in local for nk in nicks):
                return fn, ln
            if fn_lower in nicks and (full_n in local or any(nk in local for nk in nicks)):
                return fn, ln

    for sep in [".", "_", "-"]:
        if sep in local:
            parts = local.split(sep)
            if len(parts) >= 2 and parts[0].isalpha() and parts[1].isalpha():
                if len(parts[0]) == 1:
                    return "", parts[1].title()
                return parts[0].title(), parts[1].title()

    first_token = re.split(r"[._\-0-9]", local)[0]
    if first_token in COMMON_SHORT_NAMES:
        return first_token.title(), ""
    return "", ""


def verify_email_mv(email: str) -> str:
    try:
        resp = http.get(
            "https://api.millionverifier.com/api/v3/",
            params={"api": MILLIONVERIFIER_API_KEY, "email": email, "timeout": 10},
            timeout=15,
        )
        return str(resp.json().get("result", "unknown")).strip().lower()
    except Exception:
        return "error"


def push_to_instantly_v2(
    campaign_id: str,
    email: str,
    first_name: str,
    last_name: str,
    company_name: str,
    custom_vars: Dict[str, str],
) -> Optional[str]:
    if not campaign_id:
        return None
    payload = {
        "campaign": campaign_id,
        "email": email,
        "first_name": first_name,
        "last_name": last_name,
        "company_name": company_name,
        "skip_if_in_workspace": True,
        "custom_variables": custom_vars,
    }
    for attempt in range(3):
        resp = http.post(
            "https://api.instantly.ai/api/v2/leads",
            headers={
                "Authorization": f"Bearer {INSTANTLY_API_KEY}",
                "Content-Type": "application/json",
            },
            json=payload,
            timeout=20,
        )
        if resp.ok:
            return resp.json().get("id") or "pushed"
        if resp.status_code == 429 and attempt < 2:
            time.sleep(2 ** (attempt + 1))
            continue
        print(f"   [INSTANTLY ERROR {resp.status_code}] {email}: {resp.text[:160]}")
        return None
    return None


def get_existing_supabase_keys(
    page_size: int = 1000,
) -> Tuple[Set[str], Dict[str, int], Dict[str, datetime]]:
    suppressed_emails: Set[str] = set()
    dot_contact_counts: Dict[str, int] = {}
    dot_last_contacted: Dict[str, datetime] = {}

    start = 0
    while True:
        res = (
            supabase.table("leads")
            .select("email,pushed_to_instantly,health_status,last_contacted_at,created_at,custom_variables")
            .order("id")
            .range(start, start + page_size - 1)
            .execute()
        )
        batch = res.data or []
        for r in batch:
            email = (r.get("email") or "").strip().lower()
            pushed = bool(r.get("pushed_to_instantly"))
            health = (r.get("health_status") or "").strip().lower()
            dot = str((r.get("custom_variables") or {}).get("dot_number") or "").strip()

            if pushed or health == "do_not_contact":
                if email:
                    suppressed_emails.add(email)
                if dot:
                    dot_contact_counts[dot] = dot_contact_counts.get(dot, 0) + 1
                    dt = _parse_iso_dt(r.get("last_contacted_at")) or _parse_iso_dt(r.get("created_at"))
                    if dt and (dot not in dot_last_contacted or dt > dot_last_contacted[dot]):
                        dot_last_contacted[dot] = dt
        if len(batch) < page_size:
            break
        start += page_size

    return suppressed_emails, dot_contact_counts, dot_last_contacted


def can_add_dot_contact(
    dot: str,
    power_units: int,
    dot_contact_counts: Dict[str, int],
    dot_last_contacted: Dict[str, datetime],
    now_utc: datetime,
) -> Tuple[bool, str]:
    count = dot_contact_counts.get(dot, 0)
    if count == 0:
        return True, "new_dot"
    if power_units < SECONDARY_CONTACT_MIN_UNITS:
        return False, "dot_below_secondary_min_units"
    if count >= SECONDARY_CONTACT_MAX_PER_DOT:
        return False, "dot_max_contacts_reached"
    last_dt = dot_last_contacted.get(dot)
    if last_dt and (now_utc - last_dt) < timedelta(days=SECONDARY_CONTACT_COOLDOWN_DAYS):
        return False, "dot_cooldown_active"
    return True, "secondary_contact_allowed"


def fetch_inspected_vins_with_lookback(dot_numbers: List[str], min_date: str) -> Dict[str, List[str]]:
    sig = inspect.signature(fetch_inspected_vins_for_dots)
    if "min_date" in sig.parameters:
        return fetch_inspected_vins_for_dots(dot_numbers, min_date=min_date)  # type: ignore[call-arg]

    dot_to_vins: Dict[str, Set[str]] = {d: set() for d in dot_numbers}
    for i in range(0, len(dot_numbers), 40):
        chunk = dot_numbers[i:i + 40]
        in_list = ",".join(f"'{d}'" for d in chunk)
        try:
            inspections = soda_get(
                "fx4q-ay7w",
                {
                    "$select": "inspection_id,dot_number",
                    "$where": f"dot_number IN ({in_list}) AND insp_date >= '{min_date}'",
                    "$limit": 5000,
                },
            )
        except Exception as exc:
            print(f"   [INSPECTION LOOKBACK WARN] {str(exc)[:120]}")
            continue

        insp_to_dot = {
            str(row["inspection_id"]): str(row["dot_number"])
            for row in inspections
            if row.get("inspection_id")
        }
        if not insp_to_dot:
            continue

        insp_ids = list(insp_to_dot.keys())
        for j in range(0, len(insp_ids), 80):
            id_chunk = insp_ids[j:j + 80]
            id_in = ",".join(f"'{iid}'" for iid in id_chunk)
            units = soda_get(
                "wt8s-2hbx",
                {
                    "$select": "inspection_id,insp_unit_vehicle_id_number",
                    "$where": f"inspection_id IN ({id_in}) AND insp_unit_vehicle_id_number IS NOT NULL",
                    "$limit": 5000,
                },
            )
            for u in units:
                vin = (u.get("insp_unit_vehicle_id_number") or "").strip().upper()
                dot = insp_to_dot.get(str(u.get("inspection_id")))
                if dot and len(vin) == 17 and vin.isalnum() and len(dot_to_vins[dot]) < 40:
                    dot_to_vins[dot].add(vin)

    return {k: list(v) for k, v in dot_to_vins.items() if v}


def get_cached_recalls(make: str, model: str, year: int) -> List[Dict[str, Any]]:
    key = (make, model, year)
    if key not in RECALL_CACHE:
        raw_recalls = match_nhtsa_recalls(*key)
        RECALL_CACHE[key] = [
            r
            for r in raw_recalls
            if not any(bad in (r.get("component") or "").upper() for bad in EXCLUDED_COMPONENT_KEYWORDS)
        ]
    return RECALL_CACHE[key]


def _extract_retry_after_sec(err_str: str) -> Optional[float]:
    match = re.search(r"retry[_ -]?after[^0-9]*([0-9]+(?:\.[0-9]+)?)", err_str, re.IGNORECASE)
    if not match:
        return None
    try:
        return float(match.group(1))
    except ValueError:
        return None


def fetch_fmcsa_segment(
    track_key: str,
    min_units: int,
    max_units: int,
    target_candidates: int,
    suppressed_emails: Set[str],
    dot_contact_counts: Dict[str, int],
    dot_last_contacted: Dict[str, datetime],
    cursors: Dict[str, int],
    cron_state: Dict[str, Any],
    ignore_soda_cooldown: bool = False,
    page_size: int = 150,
    max_pages: int = 4,
) -> Tuple[List[Dict[str, Any]], str]:
    collected: List[Dict[str, Any]] = []
    offset = cursors.get(track_key, 0)
    now_utc = datetime.now(timezone.utc)

    rem_cooldown = None if ignore_soda_cooldown else get_soda_cooldown_remaining(cron_state)
    if rem_cooldown is not None:
        reason = cron_state.get("soda_cooldown_reason") or "persisted SODA cooldown"
        msg = f"SODA cooldown active ({rem_cooldown / 60:.1f}m left) | next_offset={offset} | {reason}"
        print(f"   [SODA COOLDOWN SKIP] {track_key} offset={offset}: {msg}")
        return [], msg

    if (max_units - min_units) <= 25:
        unit_literals = ",".join(f"'{u}'" for u in range(min_units, max_units + 1))
        unit_predicate = f"power_units IN ({unit_literals})"
    else:
        unit_predicate = f"power_units::number >= {min_units} AND power_units::number <= {max_units}"

    where_clause = (
        f"status_code = 'A' AND carrier_operation = 'A' "
        f"AND {unit_predicate} AND email_address IS NOT NULL"
    )

    skipped_email = 0
    skipped_dot = 0
    secondary_added = 0
    status_note = "ok"
    wrapped = False
    hit_cooldown_error = False
    got_successful_page = False

    for page_idx in range(max_pages):
        if len(collected) >= target_candidates:
            break

        if page_idx > 0:
            time.sleep(2.5 + random.uniform(0.5, 2.5))

        try:
            rows = soda_get(
                "az4n-8mr2",
                {
                    "$select": "dot_number,legal_name,dba_name,power_units,email_address,phy_city,phy_state,phone",
                    "$where": where_clause,
                    "$order": "dot_number DESC",
                    "$limit": page_size,
                    "$offset": offset,
                },
            )
            got_successful_page = True
        except Exception as exc:
            err_str = str(exc)
            status_note = f"SODA throttled/error ({err_str[:75]})"
            print(f"   [SODA CIRCUIT BREAK] {track_key} offset={offset}: {err_str[:120]}")
            if any(code in err_str for code in ("429", "502", "503", "504")):
                hit_cooldown_error = True
                retry_after = getattr(exc, "retry_after_sec", None)
                if retry_after is None:
                    retry_after = _extract_retry_after_sec(err_str)
                record_soda_cooldown(cron_state, f"{track_key} offset={offset}: {err_str}", retry_after_sec=retry_after)
                save_cron_state(cron_state)
                time.sleep(8.0 + random.uniform(1.0, 4.0))
            break

        if not rows:
            if offset > 0 and not wrapped:
                offset = 0
                wrapped = True
                continue
            offset = 0
            break

        for r in rows:
            email = clean_email(r.get("email_address") or "")
            dot = str(r.get("dot_number") or "").strip()
            try:
                pu = int(float(r.get("power_units") or 0))
            except (ValueError, TypeError):
                continue

            if not email or not dot or not (min_units <= pu <= max_units):
                continue
            if email in suppressed_emails:
                skipped_email += 1
                continue
            if not is_valid_corporate_email(email) or is_generic_role_email(email):
                continue

            allowed, reason = can_add_dot_contact(dot, pu, dot_contact_counts, dot_last_contacted, now_utc)
            if not allowed:
                skipped_dot += 1
                continue

            if reason == "secondary_contact_allowed":
                secondary_added += 1

            suppressed_emails.add(email)
            dot_contact_counts[dot] = dot_contact_counts.get(dot, 0) + 1
            dot_last_contacted[dot] = now_utc

            state_raw = (r.get("phy_state") or "").strip().upper()
            city_raw = (r.get("phy_city") or "").strip().title()
            collected.append(
                {
                    "dot_number": dot,
                    "company_name": clean_company_name(r.get("dba_name") or r.get("legal_name"), email),
                    "email": email,
                    "power_units": pu,
                    "city": city_raw or None,
                    "state": state_raw if len(state_raw) == 2 else None,
                    "phone": (r.get("phone") or "").strip(),
                    "contact_tier": "secondary" if reason == "secondary_contact_allowed" else "primary",
                }
            )
            if len(collected) >= target_candidates:
                break

        offset += page_size

    if got_successful_page and not hit_cooldown_error:
        clear_soda_cooldown(cron_state)
        save_cron_state(cron_state)
        cursors[track_key] = offset
    else:
        # Preserve cursor on circuit break so failed pages are not skipped
        cursors[track_key] = cursors.get(track_key, 0)

    attrition = (
        f"skip_email={skipped_email}, skip_dot={skipped_dot}, "
        f"secondary_added={secondary_added}, next_offset={cursors[track_key]}"
    )
    if collected:
        status_note = f"{len(collected)} candidates ({attrition})"
    elif status_note == "ok":
        status_note = f"0 net-new candidates ({attrition})"
    else:
        status_note = f"{status_note} | {attrition}"
    return collected, status_note


def enrich_and_push_fleet_track(
    track_label: str,
    campaign_id: str,
    fleets: List[Dict[str, Any]],
    daily_cap: int,
    dry_run: bool = False,
    allow_fallback: bool = ALLOW_RECALL_FALLBACK,
    inspection_min_date: str = INSPECTION_MIN_DATE,
) -> Tuple[int, str]:
    if not fleets:
        print(f"[Campaign {track_label}] 0 net-new candidate fleets found.")
        return 0, "0 net-new FMCSA candidates"
    if not campaign_id:
        print(f"[Campaign {track_label}] Skipped: Campaign ID not set.")
        return 0, "Missing campaign ID"

    dot_vins = fetch_inspected_vins_with_lookback([f["dot_number"] for f in fleets], inspection_min_date)
    all_vins = list({v for vlist in dot_vins.values() for v in vlist})
    if not all_vins:
        return 0, f"no_inspected_vins across {len(fleets)} fleets (since {inspection_min_date})"

    vin_mmy = decode_vins_batch(all_vins)
    for mmy in vin_mmy.values():
        get_cached_recalls(mmy["make"], mmy["model"], mmy["year"])

    pushed_count = 0
    mv_rejected = 0
    mv_transient = 0
    no_vin_count = 0
    no_recall_match_count = 0
    fallback_used_count = 0
    utm_camp = f"campaign_{track_label.lower()}_cron"

    for fleet in fleets:
        if pushed_count >= daily_cap:
            break

        vins = dot_vins.get(fleet["dot_number"], [])
        if not vins:
            no_vin_count += 1
            continue

        seen_vc = set()
        matched = []
        distinct_camps = set()
        affected_vins = set()

        for v in vins:
            mmy = vin_mmy.get(v)
            if not mmy:
                continue
            for r in get_cached_recalls(mmy["make"], mmy["model"], mmy["year"]):
                camp = r["campaign_number"]
                if (v, camp) in seen_vc:
                    continue
                seen_vc.add((v, camp))
                matched.append((v, mmy, r))
                distinct_camps.add(camp)
                affected_vins.add(v)

        company = fleet["company_name"]
        state_val = fleet["state"]

        if matched:
            matched.sort(key=lambda item: (item[2].get("severity_score") or 0, item[1]["year"]), reverse=True)
            _, top_mmy, top_r = matched[0]
            comp_clean = (top_r.get("component") or "Safety Component").split(":")[0].strip().title()
            top_hook = (
                f"{top_mmy['year']} {top_mmy['make'].title()} {top_mmy['model'].title()} - "
                f"NHTSA {top_r['campaign_number']} ({comp_clean})"
            )
            hook_mode = "matched_recall"
        else:
            no_recall_match_count += 1
            if not allow_fallback:
                continue
            fallback_used_count += 1
            top_hook = (
                f"{fleet['power_units']}-Unit Fleet ({state_val or 'US'}) - "
                f"FMCSA Inspection & Recall Custody Audit"
            )
            hook_mode = "fallback_audit"

        first_name, last_name = extract_aligned_names("", "", fleet["email"])

        if dry_run:
            print(
                f"   [DRY-RUN {track_label}:{hook_mode}:{fleet.get('contact_tier', 'primary')}] {company} "
                f"({fleet['email']} | {state_val or 'NULL'} | {fleet['power_units']}u) -> {top_hook}"
            )
            pushed_count += 1
            continue

        mv_res = verify_email_mv(fleet["email"])
        if mv_res in {"error", "unknown", ""}:
            mv_transient += 1
            continue

        is_ok = mv_res == "ok"
        if not is_ok:
            mv_rejected += 1

        encoded_company = urllib.parse.quote(company, safe="")
        encoded_email = urllib.parse.quote(fleet["email"], safe="")
        sandbox_url = (
            f"https://recalllogic.ai/fleet?demo=true&org={encoded_company}&company={encoded_company}"
            f"&email={encoded_email}&utm_source=instantly&utm_medium=email&utm_campaign={utm_camp}"
        )

        custom_vars = {
            "dot_number": fleet["dot_number"],
            "power_units": str(fleet["power_units"]),
            "state": state_val or "US",
            "inspected_vins_count": str(len(vins)),
            "affected_vins_count": str(len(affected_vins)),
            "distinct_recall_campaigns": str(len(distinct_camps)),
            "top_recall_hook": top_hook,
            "recall_hook_mode": hook_mode,
            "contact_tier": fleet.get("contact_tier", "primary"),
            "encoded_sandbox_url": sandbox_url,
        }

        instantly_id = (
            push_to_instantly_v2(campaign_id, fleet["email"], first_name, last_name, company, custom_vars)
            if is_ok
            else None
        )

        now_iso = datetime.now(timezone.utc).isoformat()
        supabase.table("leads").upsert(
            {
                "email": fleet["email"],
                "first_name": first_name or None,
                "last_name": last_name or None,
                "company_name": company,
                "domain": fleet["email"].split("@")[-1],
                "fleet_size": fleet["power_units"],
                "city": fleet["city"] or None,
                "state": state_val or None,
                "phone": fleet["phone"] or None,
                "lead_type": "fleet_owner",
                "mv_result": mv_res,
                "mv_verified_at": now_iso,
                "last_contacted_at": now_iso if instantly_id else None,
                "qc_status": "approved" if is_ok else "rejected",
                "health_status": "ready_to_contact" if is_ok else "do_not_contact",
                "campaign_status": "in_campaign" if instantly_id else ("staged" if is_ok else "unqualified"),
                "deal_stage": "prospect",
                "pushed_to_instantly": bool(instantly_id),
                "instantly_lead_id": instantly_id,
                "instantly_campaign_id": campaign_id if instantly_id else None,
                "custom_variables": custom_vars,
            },
            on_conflict="email",
        ).execute()

        if instantly_id:
            pushed_count += 1
        time.sleep(0.15)

    diag = (
        f"pushed={pushed_count}, fallback={fallback_used_count}, no_vin={no_vin_count}, "
        f"no_recall_match={no_recall_match_count}, mv_rejected={mv_rejected}, mv_transient={mv_transient}"
    )
    return pushed_count, diag


def build_national_fleet_pool() -> List[Dict[str, Any]]:
    res = (
        supabase.table("leads")
        .select("company_name,state,fleet_size,custom_variables")
        .eq("lead_type", "fleet_owner")
        .eq("qc_status", "approved")
        .limit(400)
        .execute()
    )
    pool: List[Dict[str, Any]] = []
    seen_names: Set[str] = set()
    for r in res.data or []:
        cv = r.get("custom_variables") or {}
        dot = str(cv.get("dot_number") or "").strip()
        hook = str(cv.get("top_recall_hook") or "").replace("—", "-").strip()
        affected = int(cv.get("affected_vins_count") or 1)
        campaigns = int(cv.get("distinct_recall_campaigns") or 1)
        pu = int(cv.get("power_units") or r.get("fleet_size") or 25)
        st = str(r.get("state") or "US").strip().upper() or "US"
        fleet_name = clean_company_name(r.get("company_name") or "US Carrier")
        if dot and hook and fleet_name.upper() not in seen_names:
            seen_names.add(fleet_name.upper())
            pool.append(
                {
                    "fleet_name": fleet_name,
                    "state": st,
                    "dot_number": dot,
                    "power_units": pu,
                    "affected_vins": max(affected, 1),
                    "open_recalls": max(campaigns, affected, 1),
                    "top_recall_hook": hook,
                }
            )
    pool.sort(key=lambda x: x["open_recalls"], reverse=True)
    return pool


def drain_staged_intermediary_track(
    track_label: str,
    lead_types: List[str],
    campaign_id: str,
    daily_cap: int,
    national_pool: List[Dict[str, Any]],
    dry_run: bool = False,
) -> Tuple[int, str]:
    if not campaign_id:
        return 0, "Missing campaign ID"

    candidates = []
    for lt in lead_types:
        res = (
            supabase.table("leads")
            .select("*")
            .eq("lead_type", lt)
            .not_.eq("pushed_to_instantly", True)
            .or_("health_status.is.null,health_status.neq.do_not_contact")
            .order("id")
            .limit(daily_cap * 4)
            .execute()
        )
        candidates.extend(res.data or [])

    if not candidates:
        try:
            total_res = (
                supabase.table("leads")
                .select("id", count="exact")
                .in_("lead_type", lead_types)
                .execute()
            )
            total_rows = total_res.count or 0
        except Exception:
            total_rows = -1
        return 0, f"Staging queue empty for {lead_types} (total rows in DB={total_rows}, all pushed/DNC or 0)"

    fallback_pool = national_pool[:20] or [
        {
            "fleet_name": "Interstate Freight & Logistics",
            "state": "US",
            "dot_number": "2841902",
            "power_units": 38,
            "affected_vins": 7,
            "open_recalls": 4,
            "top_recall_hook": "2023 Freightliner Cascadia - NHTSA 23V891 (Steering Axle Drag Link)",
        }
    ]

    pushed_count = 0
    icp_filtered = 0
    mv_rejected = 0
    utm_camp = f"campaign_{track_label.lower()}_cron"

    for idx_lead, lead in enumerate(candidates):
        if pushed_count >= daily_cap:
            break

        email = clean_email(lead.get("email") or "")
        if not email or is_generic_role_email(email):
            if not dry_run:
                supabase.table("leads").update(
                    {"health_status": "do_not_contact", "campaign_status": "unqualified"}
                ).eq("id", lead["id"]).execute()
            continue

        company = clean_company_name(lead.get("company_name") or "", email)
        if track_label == "B" and is_non_pc_broker(company, email):
            icp_filtered += 1
            if not dry_run:
                supabase.table("leads").update(
                    {"qc_status": "rejected", "health_status": "do_not_contact", "campaign_status": "unqualified"}
                ).eq("id", lead["id"]).execute()
            continue

        first_name, last_name = extract_aligned_names(lead.get("first_name") or "", lead.get("last_name") or "", email)
        state_raw = str(lead.get("state") or "").strip().upper()
        state = state_raw[:2] if len(state_raw) >= 2 else "US"

        seed = int(hashlib.md5(f"{company}:{email}".encode("utf-8")).hexdigest()[:6], 16)
        fleet = fallback_pool[(seed + idx_lead) % len(fallback_pool)]

        exposure_str = f"${fleet['affected_vins'] * 250000:,.0f}"
        encoded_company = urllib.parse.quote(company, safe="")
        encoded_email = urllib.parse.quote(email, safe="")
        sandbox_url = (
            f"https://recalllogic.ai/broker?company={encoded_company}"
            f"&email={encoded_email}&utm_source=instantly&utm_medium=email&utm_campaign={utm_camp}"
        )

        custom_vars = {
            "state": state,
            "target_fleet_name": fleet["fleet_name"],
            "target_dot": fleet["dot_number"],
            "target_power_units": str(fleet["power_units"]),
            "open_recall_count": str(fleet["open_recalls"]),
            "affected_vins_count": str(fleet["affected_vins"]),
            "top_recall_hook": fleet["top_recall_hook"],
            "nuclear_exposure_est": exposure_str,
            "encoded_sandbox_url": sandbox_url,
        }

        if dry_run:
            print(f"   [DRY-RUN {track_label}] {company} ({email} | {state}) -> {fleet['fleet_name']}")
            pushed_count += 1
            continue

        mv_res = (lead.get("mv_result") or "").strip().lower()
        if not mv_res or mv_res in {"error", "unknown"}:
            mv_res = verify_email_mv(email)
            time.sleep(0.15)
        if mv_res in {"error", "unknown", ""}:
            continue
        if mv_res != "ok":
            mv_rejected += 1
            supabase.table("leads").update(
                {"mv_result": mv_res, "qc_status": "rejected", "health_status": "do_not_contact", "campaign_status": "unqualified"}
            ).eq("id", lead["id"]).execute()
            continue

        instantly_id = push_to_instantly_v2(campaign_id, email, first_name, last_name, company, custom_vars)
        if instantly_id:
            supabase.table("leads").update(
                {
                    "mv_result": "ok",
                    "qc_status": "approved",
                    "health_status": "ready_to_contact",
                    "pushed_to_instantly": True,
                    "instantly_lead_id": instantly_id,
                    "instantly_campaign_id": campaign_id,
                    "campaign_status": "in_campaign",
                    "last_contacted_at": datetime.now(timezone.utc).isoformat(),
                    "first_name": first_name or None,
                    "last_name": last_name or None,
                    "company_name": company,
                    "custom_variables": {**(lead.get("custom_variables") or {}), **custom_vars},
                }
            ).eq("id", lead["id"]).execute()
            pushed_count += 1
        time.sleep(0.15)

    return pushed_count, f"pushed={pushed_count}, non_pc_filtered={icp_filtered}, mv_rejected={mv_rejected}"


def send_resend_digest(summary: Dict[str, int], diagnostics: Dict[str, str], dry_run: bool = False):
    if dry_run or not RESEND_API_KEY:
        return
    total = sum(summary.values())
    rows_html = "".join(
        f"<tr><td style='padding:8px 12px;border-bottom:1px solid #1e293b;'><strong>Campaign {k}</strong></td>"
        f"<td style='padding:8px 12px;border-bottom:1px solid #1e293b;'>{v} pushed</td>"
        f"<td style='padding:8px 12px;border-bottom:1px solid #1e293b;color:#94a3b8;font-size:12px;'>{diagnostics.get(k, '')}</td></tr>"
        for k, v in summary.items()
    )
    html = f"""
    <div style="font-family:sans-serif;background:#060911;color:#e2e8f0;padding:24px;border-radius:8px;">
      <h2 style="color:#38bdf8;margin-top:0;">RecallLogic Daily Outbound Sync Complete</h2>
      <p>Pushed <strong>{total}</strong> verified leads across enabled campaigns:</p>
      <table style="border-collapse:collapse;width:100%;max-width:680px;background:#0c1220;border:1px solid #1e293b;">{rows_html}</table>
    </div>
    """
    try:
        requests.post(
            "https://api.resend.com/emails",
            headers={"Authorization": f"Bearer {RESEND_API_KEY}", "Content-Type": "application/json"},
            json={
                "from": os.getenv("RESEND_FROM_EMAIL", "RecallLogic Automation <dennis@recalllogic.ai>"),
                "to": [DIGEST_TO_EMAIL],
                "subject": f"[RecallLogic Cron] {total} Net-New Leads Pushed Across Campaigns A-D",
                "html": html,
            },
            timeout=15,
        )
    except Exception as e:
        print(f"Resend digest warning: {e}")


def run_all_campaigns(
    cap_a: int = 15,
    cap_b: int = 15,
    cap_c: int = 15,
    cap_d: int = 20,
    dry_run: bool = False,
    allow_fallback: bool = ALLOW_RECALL_FALLBACK,
    inspection_min_date: str = INSPECTION_MIN_DATE,
    ignore_soda_cooldown: bool = False,
):
    print(
        f"=== RECALLLOGIC US OUTBOUND FEEDER (ENABLED={sorted(ENABLED_CAMPAIGNS)}, "
        f"PAUSE_A={PAUSE_CAMPAIGN_A}, MIN_INSP_DATE={inspection_min_date}, FALLBACK={allow_fallback}) ==="
    )
    suppressed_emails, dot_contact_counts, dot_last_contacted = get_existing_supabase_keys()
    cursors = load_soda_cursors()
    cron_state = load_cron_state()
    diagnostics: Dict[str, str] = {}

    if "A" not in ENABLED_CAMPAIGNS or PAUSE_CAMPAIGN_A or cap_a <= 0:
        pushed_a = 0
        diagnostics["A"] = "Paused (PAUSE_CAMPAIGN_A=true or disabled)"
    else:
        fleets_a, fetch_a = fetch_fmcsa_segment(
            "A",
            25,
            500,
            cap_a * 3,
            suppressed_emails,
            dot_contact_counts,
            dot_last_contacted,
            cursors,
            cron_state,
            ignore_soda_cooldown=ignore_soda_cooldown,
        )
        pushed_a, push_a = enrich_and_push_fleet_track(
            "A",
            CAMPAIGN_IDS["A"],
            fleets_a,
            cap_a,
            dry_run=dry_run,
            allow_fallback=allow_fallback,
            inspection_min_date=inspection_min_date,
        )
        diagnostics["A"] = f"{fetch_a} | {push_a}"
        time.sleep(5.0)

    if "D" not in ENABLED_CAMPAIGNS or cap_d <= 0:
        pushed_d = 0
        diagnostics["D"] = "Disabled"
    else:
        fleets_d, fetch_d = fetch_fmcsa_segment(
            "D",
            5,
            24,
            cap_d * 3,
            suppressed_emails,
            dot_contact_counts,
            dot_last_contacted,
            cursors,
            cron_state,
            ignore_soda_cooldown=ignore_soda_cooldown,
        )
        pushed_d, push_d = enrich_and_push_fleet_track(
            "D",
            CAMPAIGN_IDS["D"],
            fleets_d,
            cap_d,
            dry_run=dry_run,
            allow_fallback=allow_fallback,
            inspection_min_date=inspection_min_date,
        )
        diagnostics["D"] = f"{fetch_d} | {push_d}"

    if not dry_run:
        save_soda_cursors(cursors)
    save_cron_state(cron_state)

    national_pool = build_national_fleet_pool()

    if "B" not in ENABLED_CAMPAIGNS or cap_b <= 0:
        pushed_b = 0
        diagnostics["B"] = "Disabled"
    else:
        pushed_b, diagnostics["B"] = drain_staged_intermediary_track(
            "B", ["commercial_broker"], CAMPAIGN_IDS["B"], cap_b, national_pool, dry_run=dry_run
        )

    if "C" not in ENABLED_CAMPAIGNS or cap_c <= 0:
        pushed_c = 0
        diagnostics["C"] = "Disabled"
    else:
        pushed_c, diagnostics["C"] = drain_staged_intermediary_track(
            "C", ["mga"], CAMPAIGN_IDS["C"], cap_c, national_pool, dry_run=dry_run
        )

    summary = {"A": pushed_a, "B": pushed_b, "C": pushed_c, "D": pushed_d}
    print(f"\n=== DAILY SUMMARY: {summary} ===")
    for k, diag in diagnostics.items():
        print(f"   Campaign {k}: {diag}")
    send_resend_digest(summary, diagnostics, dry_run=dry_run)
    return summary


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Unified 4-Campaign US Outbound Feeder (A, B, C, D).")
    parser.add_argument("--cap-a", type=int, default=15)
    parser.add_argument("--cap-b", type=int, default=15)
    parser.add_argument("--cap-c", type=int, default=15)
    parser.add_argument("--cap-d", type=int, default=20)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--inspection-min-date", type=str, default=INSPECTION_MIN_DATE)
    parser.add_argument("--no-recall-fallback", action="store_true")
    parser.add_argument("--ignore-soda-cooldown", action="store_true")
    args = parser.parse_args()
    run_all_campaigns(
        args.cap_a,
        args.cap_b,
        args.cap_c,
        args.cap_d,
        dry_run=args.dry_run,
        allow_fallback=not args.no_recall_fallback,
        inspection_min_date=args.inspection_min_date,
        ignore_soda_cooldown=args.ignore_soda_cooldown,
    )