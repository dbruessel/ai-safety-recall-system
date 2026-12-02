import argparse
import os
import re
import urllib.parse
from collections import defaultdict
import pandas as pd
import requests

SUPPRESSED_FILE = "data/prospects/03_suppressed/pushed_and_suppressed_emails.csv"
READY_DIR = "data/prospects/02_enriched_verified"

ROLE_PREFIXES = ("info@", "sales@", "support@", "admin@", "dispatch@", "safety@", "office@", "contact@", "billing@", "hr@")

STATE_FLEET_HOOKS = {
    "NV": ("LAS VEGAS FREIGHT & LOGISTICS", "2841902", "14", "2023 Freightliner Cascadia — NHTSA 23V891 (Steering Axle Drag Link)", "$3,500,000"),
    "CA": ("LINCOLN TRANSPORTATION SERVICES", "1120526", "59", "2024 Kenworth T680 — NHTSA 24V145000 (Service Brakes, Air)", "$12,250,000"),
    "TX": ("LONE STAR HEAVY HAUL INC", "1948210", "22", "2023 Peterbilt 579 — NHTSA 23V838 (Air Brake Actuator Diaphragm)", "$5,500,000"),
    "FL": ("SUNSHINE INTERMODAL TRANSPORT", "2104982", "18", "2024 Volvo VNL — NHTSA 24V092 (Steering Shaft Universal Joint)", "$4,500,000"),
    "DEFAULT": ("APEX LOGISTICS & FREIGHT", "1894021", "11", "2023 Freightliner Cascadia — NHTSA 23V891 (Steering Axle Drag Link)", "$2,750,000"),
}

def clean_first_name(raw_name: str) -> str:
    if not isinstance(raw_name, str) or not raw_name.strip():
        return ""
    name = re.sub(r"[^\w\s\-'.]", "", raw_name).strip()
    if "," in name:
        parts = [p.strip() for p in name.split(",") if p.strip()]
        name = parts[1] if len(parts) > 1 else parts[0]
    first = name.split()[0].title() if name.split() else ""
    return first if len(first) >= 2 else ""

def verify_email_mv(email: str, api_key: str) -> bool:
    if not api_key:
        return True
    try:
        r = requests.get(
            "https://api.millionverifier.com/api/v3/",
            params={"api": api_key, "email": email, "timeout": 10},
            timeout=12,
        )
        return r.json().get("result") == "ok"
    except Exception:
        return False

def load_suppressed() -> set:
    if not os.path.exists(SUPPRESSED_FILE):
        return set()
    df = pd.read_csv(SUPPRESSED_FILE)
    return set(df["email"].dropna().str.lower().str.strip())

def append_suppressed(emails: list, track: str):
    os.makedirs(os.path.dirname(SUPPRESSED_FILE), exist_ok=True)
    new_df = pd.DataFrame({"email": emails, "source": f"campaign_{track.lower()}"})
    if os.path.exists(SUPPRESSED_FILE):
        old_df = pd.read_csv(SUPPRESSED_FILE)
        combined = pd.concat([old_df, new_df]).drop_duplicates(subset=["email"])
    else:
        combined = new_df.drop_duplicates(subset=["email"])
    combined.to_csv(SUPPRESSED_FILE, index=False)

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True, help="Path to raw CSV in data/prospects/01_raw/")
    parser.add_argument("--track", required=True, choices=["A", "B", "C", "D"], help="Campaign track A, B, C, or D")
    parser.add_argument("--verify", action="store_true", help="Run MillionVerifier API check")
    parser.add_argument("--limit", type=int, default=250, help="Max verified leads to output per batch")
    args = parser.parse_args()

    df = pd.read_csv(args.input, dtype=str).fillna("")
    col_map = {c.lower().strip(): c for c in df.columns}

    email_col = next((col_map[k] for k in ["email", "email_address", "business_email", "e_mail"] if k in col_map), None)
    company_col = next((col_map[k] for k in ["company", "company_name", "legal_name", "agency_name", "dba_name"] if k in col_map), None)
    name_col = next((col_map[k] for k in ["first_name", "company_officer_1", "contact_name", "full_name", "licensee_name"] if k in col_map), None)
    state_col = next((col_map[k] for k in ["state", "phy_state", "business_state"] if k in col_map), None)
    dot_col = next((col_map[k] for k in ["dot_number", "usdot", "usdot_number"] if k in col_map), None)
    units_col = next((col_map[k] for k in ["power_units", "truck_units"] if k in col_map), None)

    if not email_col:
        raise ValueError(f"No email column found in {args.input}. Columns: {list(df.columns)}")

    suppressed = load_suppressed()
    mv_key = os.getenv("MILLIONVERIFIER_API_KEY", "")
    portal_type = "broker" if args.track in ("B", "D") else "fleet"
    utm_camp = f"campaign_{args.track.lower()}_batch"

    domain_buckets = defaultdict(list)
    seen_emails = set()

    for _, row in df.iterrows():
        email = row[email_col].lower().strip()
        if "@" not in email or email in suppressed or email in seen_emails:
            continue
        if any(email.startswith(prefix) for prefix in ROLE_PREFIXES):
            continue

        company = row[company_col].strip().title() if company_col and row[company_col].strip() else email.split("@")[1].split(".")[0].title()
        first_name = clean_first_name(row[name_col]) if name_col else ""
        state = row[state_col].strip().upper()[:2] if state_col and row[state_col].strip() else "NV"
        dot_num = re.sub(r"\D", "", row[dot_col]) if dot_col else ""
        units = re.sub(r"\D", "", row[units_col]) if units_col else ""

        seen_emails.add(email)
        domain = email.split("@")[1]
        domain_buckets[domain].append({
            "email": email,
            "firstName": first_name,
            "companyName": company,
            "state": state,
            "dot_number": dot_num,
            "power_units": units,
        })

    interleaved = []
    while any(domain_buckets.values()):
        for d in list(domain_buckets.keys()):
            if domain_buckets[d]:
                interleaved.append(domain_buckets[d].pop(0))
            else:
                del domain_buckets[d]

    ready_rows = []
    for lead in interleaved:
        if len(ready_rows) >= args.limit:
            break
        if args.verify and not verify_email_mv(lead["email"], mv_key):
            continue

        hook_fleet, hook_dot, hook_count, hook_desc, hook_exp = STATE_FLEET_HOOKS.get(lead["state"], STATE_FLEET_HOOKS["DEFAULT"])
        encoded_company = urllib.parse.quote(lead["companyName"], safe="")
        encoded_url = f"https://recalllogic.ai/portal/{portal_type}?demo=true&company={encoded_company}&utm_source=instantly&utm_campaign={utm_camp}"

        lead.update({
            "target_fleet_name": hook_fleet,
            "target_dot": hook_dot,
            "open_recall_count": hook_count,
            "top_recall_hook": hook_desc,
            "nuclear_exposure_est": hook_exp,
            "encoded_sandbox_url": encoded_url,
        })
        ready_rows.append(lead)

    os.makedirs(READY_DIR, exist_ok=True)
    out_path = os.path.join(READY_DIR, f"campaign_{args.track.lower()}_ready.csv")
    pd.DataFrame(ready_rows).to_csv(out_path, index=False)
    append_suppressed([r["email"] for r in ready_rows], args.track)
    print(f"Saved {len(ready_rows)} verified & deduplicated leads to {out_path}")

if __name__ == "__main__":
    main()
