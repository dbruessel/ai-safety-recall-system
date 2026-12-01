import argparse
import os
import re
import time
from collections import defaultdict
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import quote

import pandas as pd
import requests
from dotenv import load_dotenv
from supabase import create_client

# Load environment variables from backend/.env
repo_root = Path(__file__).resolve().parents[2]
for env_path in [repo_root / "backend" / ".env", repo_root / ".env.local", repo_root / ".env"]:
    if env_path.exists():
        load_dotenv(dotenv_path=env_path, override=False)

SUPABASE_URL = os.getenv("SUPABASE_URL") or os.getenv("NEXT_PUBLIC_SUPABASE_URL")
SUPABASE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SUPABASE_KEY")
INSTANTLY_API_KEY = os.getenv("INSTANTLY_API_KEY")
MILLIONVERIFIER_API_KEY = os.getenv("MILLIONVERIFIER_API_KEY")

CAMPAIGN_B_ID = "9ae676a7-a882-4ac5-92b0-12b24b2974d9"

# Domain / Agency HQ State Backfill for National Brokers missing state
DOMAIN_STATE_MAP = {
    "brightinsuranceutah.com": "UT",
    "mahoneygroup.com": "AZ",
    "buckner.com": "UT",
    "crestins.com": "AZ",
    "gaslampinsurance.com": "CA",
    "mjai.com": "IN",
    "crcgroup.com": "AL",
    "marqueeig.com": "OH",
    "fairmontins.com": "NY",
    "valorbrokers.com": "TX",
    "indinsgrp.com": "IN",
    "nolasko.com": "CA",
    "trucking-ins.com": "CA",
    "jvrcinsurance.com": "CA",
    "elginsurance.com": "CA",
    "dibu.com": "CA",
    "hullco.com": "FL",
    "unicogroup.com": "NE",
    "jamesgparker.com": "CA",
    "c3insurance.com": "CA",
    "stahlinsurance.com": "FL",
    "blantongriffin.com": "FL",
    "ansay.com": "WI",
    "epbb.com": "OR",
    "gorstcompass.com": "CA",
    "burnsandwilcox.com": "MI",
    "rpsins.com": "IL",
    "ajg.com": "IL",
    "aon.com": "IL",
    "bbrown.com": "FL",
    "acrisure.com": "MI",
    "wtwco.com": "VA",
    "aleragroup.com": "IL",
    "lpins.net": "NV",
    "cragin-pike.com": "NV",
}

COMPANY_FIXES = {
    "Fairmont Insurance Brokers, L": "Fairmont Insurance Brokers, LLC",
    "Nolasko Insurance Advisors, Pllc": "Nolasko Insurance Advisors, PLLC",
    "Marquee Insurance Group (mig)": "Marquee Insurance Group",
}


def clean_person_name(val: Any) -> str:
    if pd.isna(val) or not str(val).strip():
        return ""
    s = str(val).strip()
    # Strip trailing credentials after comma (e.g., "Anderson, Clcs" or "Eldredge, Cic, Cris")
    s = s.split(",")[0].strip()
    # Strip emojis and non-standard punctuation while keeping hyphens/apostrophes
    s = re.sub(r"[^\w\s\-'.]", "", s, flags=re.UNICODE).strip()
    return s


def clean_company_name(val: Any) -> str:
    if pd.isna(val) or not str(val).strip():
        return "Commercial Insurance Agency"
    s = str(val).strip()
    return COMPANY_FIXES.get(s, s)


def resolve_broker_state(row: pd.Series) -> str:
    raw_state = str(row.get("state") or "").strip().upper()
    if len(raw_state) == 2 and raw_state.isalpha():
        return raw_state

    domain = str(row.get("company_domain") or "").strip().lower()
    if domain in DOMAIN_STATE_MAP:
        return DOMAIN_STATE_MAP[domain]

    company_lower = str(row.get("companyName") or "").lower()
    if "texas" in company_lower:
        return "TX"
    if "utah" in company_lower:
        return "UT"
    if "nevada" in company_lower:
        return "NV"
    if "california" in company_lower:
        return "CA"
    if "arizona" in company_lower:
        return "AZ"
    if "florida" in company_lower:
        return "FL"

    return "NV"


def fetch_recall_enriched_fleets(supabase) -> List[Dict[str, Any]]:
    """Pulls recall-enriched fleet_owner records from Supabase leads table."""
    res = (
        supabase.table("leads")
        .select("id, company_name, state, city, fleet_size, custom_variables")
        .eq("lead_type", "fleet_owner")
        .execute()
    )
    rows = res.data or []
    enriched = []
    for r in rows:
        cv = r.get("custom_variables") or {}
        dot = str(cv.get("dot_number") or "").strip()
        hook = str(cv.get("top_recall_hook") or "").strip()
        affected = int(cv.get("affected_vins_count") or 0)
        campaigns = int(cv.get("distinct_recall_campaigns") or 0)
        power_units = int(cv.get("power_units") or r.get("fleet_size") or 0)

        if dot and (hook or affected > 0 or campaigns > 0):
            enriched.append(
                {
                    "fleet_name": str(r.get("company_name") or "").strip().title(),
                    "state": str(r.get("state") or "NV").strip().upper(),
                    "dot_number": dot,
                    "power_units": power_units or 25,
                    "affected_vins": max(affected, 1),
                    "open_recalls": max(campaigns, affected, 1),
                    "top_recall_hook": hook or f"{max(campaigns, 1)} open federal NHTSA safety defect campaign(s)",
                }
            )
    return enriched


def verify_email_mv(email: str) -> str:
    if not MILLIONVERIFIER_API_KEY:
        return "skipped"
    url = f"https://api.millionverifier.com/api/v3/?api={MILLIONVERIFIER_API_KEY}&email={email}&timeout=10"
    try:
        resp = requests.get(url, timeout=12).json()
        return str(resp.get("result", "error"))
    except Exception:
        return "error"


def push_to_campaign_b(
    email: str,
    first_name: str,
    last_name: str,
    company_name: str,
    custom_vars: Dict[str, str],
) -> bool:
    url = "https://api.instantly.ai/api/v2/leads/add"
    headers = {
        "Authorization": f"Bearer {INSTANTLY_API_KEY}",
        "Content-Type": "application/json",
    }
    payload = {
        "campaign_id": CAMPAIGN_B_ID,
        "skip_if_in_workspace": False,
        "leads": [
            {
                "email": email,
                "first_name": first_name,
                "last_name": last_name,
                "company_name": company_name,
                "custom_variables": custom_vars,
            }
        ],
    }
    resp = requests.post(url, json=payload, headers=headers, timeout=15)
    return resp.status_code in (200, 201)


def main():
    parser = argparse.ArgumentParser(description="Enrich 231 Campaign B brokers with live fleet recall hooks.")
    parser.add_argument("--input", default="leads (8).csv", help="Path to Instantly exported broker CSV")
    parser.add_argument("--output", default="campaign_b_231_enriched.csv", help="Output enriched CSV path")
    parser.add_argument("--verify", action="store_true", help="Run MillionVerifier on rows with blank Verification Status")
    parser.add_argument("--push", action="store_true", help="Push enriched leads directly to Instantly Campaign B")
    args = parser.parse_args()

    if not SUPABASE_URL or not SUPABASE_KEY:
        raise ValueError("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in backend/.env")

    supabase = create_client(SUPABASE_URL, SUPABASE_KEY)
    fleets = fetch_recall_enriched_fleets(supabase)
    if not fleets:
        raise RuntimeError("No recall-enriched fleet_owner leads found in Supabase `leads` table.")

    # Group fleets by state (with national fallback pool sorted by severity)
    fleets_by_state: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for f in sorted(fleets, key=lambda x: x["open_recalls"], reverse=True):
        fleets_by_state[f["state"]].append(f)
    national_pool = sorted(fleets, key=lambda x: x["open_recalls"], reverse=True)

    df = pd.read_csv(args.input)
    print(f"Loaded {len(df)} broker rows from {args.input} | Available high-recall fleets: {len(fleets)}")

    agency_counters: Dict[str, int] = defaultdict(int)
    enriched_rows = []
    pushed_count = 0

    for _, row in df.iterrows():
        email = str(row.get("Email") or "").strip().lower()
        if not email or "@" not in email:
            continue

        first_name = clean_person_name(row.get("First Name"))
        last_name = clean_person_name(row.get("Last Name"))
        company = clean_company_name(row.get("companyName"))
        state = resolve_broker_state(row)
        ver_status = str(row.get("Verification Status") or "").strip()

        if args.verify and not ver_status:
            mv_res = verify_email_mv(email)
            ver_status = "Verified" if mv_res == "ok" else f"Excluded ({mv_res})"
            time.sleep(0.2)
            if mv_res != "ok":
                print(f"  [SKIPPED - {mv_res}] {email}")
                continue

        # Pick a state-matched fleet (rotating across contacts at the same agency)
        pool = fleets_by_state.get(state) or national_pool
        idx = agency_counters[company] % len(pool)
        agency_counters[company] += 1
        fleet = pool[idx]

        encoded_company = quote(company)
        encoded_sandbox_url = (
            f"https://recalllogic.ai/portal/broker?demo=true"
            f"&company={encoded_company}"
            f"&utm_source=instantly&utm_campaign=brokers_b_231"
        )
        exposure_dollars = fleet["affected_vins"] * 250000
        exposure_str = f"${exposure_dollars:,.0f}"

        custom_vars = {
            "state": state,
            "target_fleet_name": fleet["fleet_name"],
            "target_dot": fleet["dot_number"],
            "target_power_units": str(fleet["power_units"]),
            "open_recall_count": str(fleet["open_recalls"]),
            "affected_vins_count": str(fleet["affected_vins"]),
            "top_recall_hook": fleet["top_recall_hook"],
            "nuclear_exposure_est": exposure_str,
            "encoded_sandbox_url": encoded_sandbox_url,
        }

        enriched_rows.append(
            {
                "Email": email,
                "firstName": first_name,
                "lastName": last_name,
                "companyName": company,
                "jobTitle": str(row.get("jobTitle") or "Commercial Lines Producer").strip(),
                "Verification Status": ver_status or "Unverified",
                **custom_vars,
            }
        )

        if args.push:
            if not INSTANTLY_API_KEY:
                raise ValueError("Missing INSTANTLY_API_KEY in backend/.env")
            ok = push_to_campaign_b(email, first_name, last_name, company, custom_vars)
            if ok:
                pushed_count += 1
                print(f"  [PUSHED] {email} ({company} | {state}) -> {fleet['fleet_name']} (DOT #{fleet['dot_number']})")
            else:
                print(f"  [FAILED] {email}")
            time.sleep(0.15)

    out_df = pd.DataFrame(enriched_rows)
    out_df.to_csv(args.output, index=False)
    print(f"\nSaved {len(out_df)} enriched broker leads to {args.output}")
    if args.push:
        print(f"Successfully synced {pushed_count}/{len(out_df)} leads into Instantly Campaign B ({CAMPAIGN_B_ID}).")


if __name__ == "__main__":
    main()