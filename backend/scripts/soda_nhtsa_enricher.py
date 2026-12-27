import os
import re
import time
import requests
from pathlib import Path
from typing import Dict, List, Any
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry
from dotenv import load_dotenv
from supabase import create_client, Client

# Explicitly search backend/.env, root/.env, and root/.env.local
repo_root = Path(__file__).resolve().parents[2]
for env_path in [repo_root / "backend" / ".env", repo_root / ".env.local", repo_root / ".env"]:
    if env_path.exists():
        load_dotenv(dotenv_path=env_path, override=False)

# --- Configuration ---
SODA_BASE = "https://data.transportation.gov/resource"
SODA_APP_TOKEN = os.getenv("SODA_APP_TOKEN", "").strip()
SODA_MIN_INTERVAL_SEC = float(os.getenv("SODA_MIN_INTERVAL_SEC", "1.25"))
VPIC_BATCH_URL = "https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValuesBatch/"

SUPABASE_URL = os.getenv("SUPABASE_URL") or os.getenv("NEXT_PUBLIC_SUPABASE_URL")
SUPABASE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SUPABASE_KEY")

if not SUPABASE_URL or not SUPABASE_KEY:
    raise RuntimeError(
        "Missing SUPABASE_URL / NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env / .env.local"
    )

supabase: Client = create_client(SUPABASE_URL, SUPABASE_KEY)


# Persistent HTTP session: retry ONLY transient socket/SSL drops here so we do not
# multiply 429/503 bursts underneath caller retry loops.
def build_http_session() -> requests.Session:
    session = requests.Session()
    retry_strategy = Retry(
        total=3,
        connect=3,
        read=3,
        status=0,
        backoff_factor=1.0,
        allowed_methods=frozenset(["GET", "POST"]),
        raise_on_status=False,
    )
    adapter = HTTPAdapter(max_retries=retry_strategy, pool_connections=10, pool_maxsize=10)
    session.mount("https://", adapter)
    session.mount("http://", adapter)
    return session


http = build_http_session()
_last_soda_call_ts = 0.0

LEGACY_ISPS = {
    "gmail.com", "yahoo.com", "aol.com", "hotmail.com", "outlook.com",
    "icloud.com", "comcast.net", "sbcglobal.net", "att.net", "verizon.net",
    "msn.com", "live.com", "bellsouth.net", "earthlink.net", "cox.net"
}


def soda_get(dataset_id: str, params: Dict[str, Any], max_attempts: int = 3) -> List[Dict[str, Any]]:
    global _last_soda_call_ts
    token = (os.getenv("SODA_APP_TOKEN") or SODA_APP_TOKEN or "").strip()
    headers = {
        "Accept": "application/json",
        "User-Agent": "RecallLogic-Ingest/1.0",
    }
    if token:
        headers["X-App-Token"] = token

    backoff_schedule = [12.0, 25.0, 45.0]

    for attempt in range(max_attempts):
        elapsed = time.monotonic() - _last_soda_call_ts
        if elapsed < SODA_MIN_INTERVAL_SEC:
            time.sleep(SODA_MIN_INTERVAL_SEC - elapsed)

        _last_soda_call_ts = time.monotonic()
        resp = http.get(f"{SODA_BASE}/{dataset_id}.json", params=params, headers=headers, timeout=45)

        if resp.ok:
            return resp.json()

        if resp.status_code in (429, 502, 503, 504) and attempt < max_attempts - 1:
            retry_after = resp.headers.get("Retry-After", "").strip()
            if retry_after.isdigit():
                wait_sec = max(float(retry_after), backoff_schedule[attempt])
            else:
                wait_sec = backoff_schedule[attempt]
            print(
                f"   [SODA {dataset_id}] HTTP {resp.status_code} "
                f"(attempt {attempt + 1}/{max_attempts}) -> cooling down {wait_sec:.0f}s"
            )
            time.sleep(wait_sec)
            continue

        raise RuntimeError(f"SODA {dataset_id} HTTP {resp.status_code}: {resp.text[:240]}")

    raise RuntimeError(f"SODA {dataset_id} exhausted {max_attempts} attempts")


def sanitize_company(name: str) -> str:
    if not name:
        return ""
    cleaned = name.replace("&", "and")
    cleaned = re.sub(
        r"\b(LLC|L\.L\.C\.|INC|INC\.|CORP|CORP\.|LTD|LTD\.|CO|CO\.)\b",
        "",
        cleaned,
        flags=re.IGNORECASE,
    )
    return re.sub(r"\s+", " ", cleaned).strip(" ,.-").title()


def is_valid_corporate_email(email: str) -> bool:
    if not email or "@" not in email:
        return False
    domain = email.strip().lower().split("@")[-1]
    return domain not in LEGACY_ISPS and "." in domain


# 1. Pull active interstate fleets (15-150 power units) with corporate emails
def fetch_target_fleets(limit: int = 50, offset: int = 0) -> List[Dict[str, Any]]:
    where_clause = (
        "status_code = 'A' AND carrier_operation = 'A' "
        "AND power_units::number >= 15 AND power_units::number <= 150 "
        "AND email_address IS NOT NULL"
    )
    rows = soda_get("az4n-8mr2", {
        "$select": "dot_number,legal_name,dba_name,power_units,email_address,phy_city,phy_state,phone",
        "$where": where_clause,
        "$order": "power_units::number DESC",
        "$limit": limit,
        "$offset": offset,
    })

    existing = supabase.table("leads").select("email").execute()
    existing_emails = {r["email"].lower() for r in (existing.data or []) if r.get("email")}

    clean_fleets = []
    for r in rows:
        email = (r.get("email_address") or "").strip().lower()
        pu = int(float(r.get("power_units") or 0))
        if 15 <= pu <= 150 and is_valid_corporate_email(email) and email not in existing_emails:
            existing_emails.add(email)
            clean_fleets.append({
                "dot_number": str(r["dot_number"]).strip(),
                "company_name": sanitize_company(r.get("dba_name") or r.get("legal_name")),
                "email": email,
                "power_units": pu,
                "city": (r.get("phy_city") or "").title(),
                "state": (r.get("phy_state") or "").upper(),
            })
    return clean_fleets


# 2. Bridge DOT_NUMBER -> INSPECTION_ID (fx4q-ay7w) -> VINs (wt8s-2hbx)
def fetch_inspected_vins_for_dots(dot_numbers: List[str]) -> Dict[str, List[str]]:
    dot_to_vins: Dict[str, set] = {d: set() for d in dot_numbers}

    for i in range(0, len(dot_numbers), 40):
        chunk = dot_numbers[i:i + 40]
        in_list = ",".join(f"'{d}'" for d in chunk)
        inspections = soda_get("fx4q-ay7w", {
            "$select": "inspection_id,dot_number",
            "$where": f"dot_number IN ({in_list}) AND insp_date >= '20250101'",
            "$limit": 5000,
        })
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
            units = soda_get("wt8s-2hbx", {
                "$select": "inspection_id,insp_unit_vehicle_id_number",
                "$where": f"inspection_id IN ({id_in}) AND insp_unit_vehicle_id_number IS NOT NULL",
                "$limit": 5000,
            })
            for u in units:
                vin = (u.get("insp_unit_vehicle_id_number") or "").strip().upper()
                dot = insp_to_dot.get(str(u.get("inspection_id")))
                if dot and len(vin) == 17 and vin.isalnum() and len(dot_to_vins[dot]) < 40:
                    dot_to_vins[dot].add(vin)

    return {k: list(v) for k, v in dot_to_vins.items() if v}


# 3. Batch decode 17-char VINs via NHTSA vPIC (50 VINs per POST)
def decode_vins_batch(vins: List[str]) -> Dict[str, Dict[str, Any]]:
    decoded = {}
    for i in range(0, len(vins), 50):
        batch = ";".join(vins[i:i + 50])
        resp = http.post(VPIC_BATCH_URL, data={"format": "json", "data": batch}, timeout=45)
        resp.raise_for_status()
        for item in resp.json().get("Results", []):
            vin = (item.get("VIN") or "").strip().upper()
            make = (item.get("Make") or "").strip().upper()
            model = (item.get("Model") or "").strip().upper()
            year = str(item.get("ModelYear") or "").strip()
            if vin and make and model and year.isdigit():
                decoded[vin] = {"make": make, "model": model, "year": int(year)}
        time.sleep(0.25)
    return decoded


# 4. Match decoded (Make, Model, Year) against Supabase recall_definitions table
def match_nhtsa_recalls(make: str, model: str, year: int) -> List[Dict[str, Any]]:
    res = (
        supabase.table("recall_definitions")
        .select("campaign_number,component,summary,consequence,remedy,severity_score")
        .ilike("make", make)
        .ilike("model", f"%{model}%")
        .eq("year", str(year))
        .order("severity_score", desc=True)
        .limit(10)
        .execute()
    )
    return res.data or []


if __name__ == "__main__":
    print("1. Pulling active FMCSA fleets (dry run: limit=50)...")
    fleets = fetch_target_fleets(limit=50)
    print(f"   Found {len(fleets)} clean corporate-domain fleets.")

    print("2. Pulling roadside-inspected VINs from FMCSA SODA...")
    dot_vins = fetch_inspected_vins_for_dots([f["dot_number"] for f in fleets])
    all_vins = list({v for vlist in dot_vins.values() for v in vlist})
    print(f"   Matched {len(dot_vins)} fleets with {len(all_vins)} unique inspected VINs.")

    print("3. Batch decoding VINs via NHTSA vPIC...")
    vin_mmy = decode_vins_batch(all_vins)

    print("4. Matching against Supabase recall_definitions table...")
    enriched_leads = []
    for fleet in fleets:
        vins = dot_vins.get(fleet["dot_number"], [])
        if not vins:
            continue

        matched_recalls = []
        for v in vins:
            mmy = vin_mmy.get(v)
            if mmy:
                recalls = match_nhtsa_recalls(mmy["make"], mmy["model"], mmy["year"])
                for r in recalls:
                    matched_recalls.append((v, mmy, r))

        matched_recalls.sort(key=lambda item: item[2].get("severity_score") or 0, reverse=True)

        if matched_recalls:
            top_v, top_mmy, top_r = matched_recalls[0]
            top_hook = (
                f"{top_mmy['year']} {top_mmy['make'].title()} {top_mmy['model'].title()} - "
                f"NHTSA {top_r['campaign_number']} ({top_r['component']})"
            )
            enriched_leads.append({
                **fleet,
                "inspected_vins_count": len(vins),
                "open_recall_count": len(matched_recalls),
                "top_recall_hook": top_hook,
            })

    print(f"\nDONE: {len(enriched_leads)} high-intent fleets matched with open NHTSA recalls!")
    for lead in enriched_leads[:10]:
        print(
            f" - USDOT {lead['dot_number']} | {lead['company_name']} ({lead['email']}) "
            f"-> {lead['open_recall_count']} recalls | {lead['top_recall_hook']}"
        )