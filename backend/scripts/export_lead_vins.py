#!/usr/bin/env python3
"""
5-Second VIN Recall CSV Exporter for RecallLogic Outbound Replies.
Usage:
  Single fleet (Campaign A):  python backend/scripts/export_lead_vins.py --dot 2184122
  Broker batch (Campaign B):  python backend/scripts/export_lead_vins.py --dot 2184122 123456 789012
"""

import argparse
import csv
import os
import re
from datetime import datetime
from pathlib import Path
import requests
from dotenv import load_dotenv
from supabase import create_client

env_path = Path(__file__).resolve().parents[1] / ".env"
load_dotenv(env_path if env_path.exists() else None)

sb = create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SERVICE_ROLE_KEY"])

SODA_INSPECTIONS_URL = "https://data.transportation.gov/resource/fx47-lz6m.json"
VPIC_DECODE_BATCH_URL = "https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVINValuesBatch/"
NHTSA_RECALLS_URL = "https://api.nhtsa.gov/recalls/recallsByVehicle"


def fetch_lead_from_supabase(dot_clean: str) -> dict:
    """Look up company_name and custom_variables in Supabase leads table by dot_number."""
    try:
        res = (
            sb.table("leads")
            .select("id, company_name, custom_variables")
            .eq("custom_variables->>dot_number", dot_clean)
            .limit(1)
            .execute()
        )
        if res.data:
            return res.data[0]
    except Exception:
        pass
    return {}


def resolve_vins_and_recalls(dot_clean: str, company_name: str = "", max_vins: int = 500) -> list[dict]:
    """Pull inspected VINs from FMCSA SODA, batch-decode via vPIC, and match open NHTSA recalls."""
    print(f"  Querying FMCSA roadside inspections for DOT #{dot_clean} ({company_name or 'Carrier'})...")
    resp = requests.get(
        SODA_INSPECTIONS_URL,
        params={"dot_number": dot_clean, "$limit": 1000, "$order": "insp_date DESC"},
        timeout=25,
    )
    resp.raise_for_status()
    inspections = resp.json()

    vin_dates = {}
    for row in inspections:
        for v_key in ("vin", "unit_vin", "vehicle_id_number"):
            vin = (row.get(v_key) or "").strip().upper()
            if len(vin) == 17 and vin not in vin_dates:
                vin_dates[vin] = (row.get("insp_date") or "")[:10]

    vins = list(vin_dates.keys())[:max_vins]
    if not vins:
        return []

    # Batch decode Year/Make/Model via NHTSA vPIC (50 VINs per call)
    decoded = {}
    for i in range(0, len(vins), 50):
        chunk = ";".join(vins[i : i + 50])
        d_resp = requests.post(
            VPIC_DECODE_BATCH_URL,
            data={"DATA": chunk, "format": "json"},
            timeout=25,
        )
        if d_resp.ok:
            for item in d_resp.json().get("Results", []):
                v = (item.get("VIN") or "").strip().upper()
                decoded[v] = {
                    "year": item.get("ModelYear", ""),
                    "make": item.get("Make", ""),
                    "model": item.get("Model", ""),
                }

    # Match open NHTSA recalls per unique Year/Make/Model
    ym_cache = {}
    results = []
    for vin in vins:
        info = decoded.get(vin, {})
        yr, mk, md = info.get("year", ""), info.get("make", ""), info.get("model", "")
        if not (yr and mk and md):
            continue
        cache_key = (yr, mk.upper(), md.upper())
        if cache_key not in ym_cache:
            r_resp = requests.get(
                NHTSA_RECALLS_URL,
                params={"make": mk, "model": md, "modelYear": yr},
                timeout=15,
            )
            ym_cache[cache_key] = r_resp.json().get("results", []) if r_resp.ok else []

        for rec in ym_cache[cache_key]:
            results.append(
                {
                    "dot_number": dot_clean,
                    "carrier_name": company_name,
                    "vin": vin,
                    "model_year": yr,
                    "make": mk,
                    "model": md,
                    "nhtsa_campaign_number": rec.get("NHTSACampaignNumber", ""),
                    "component": rec.get("Component", ""),
                    "consequence": rec.get("Consequence", ""),
                    "remedy": rec.get("Remedy", ""),
                    "last_fmcsa_inspection_date": vin_dates.get(vin, ""),
                }
            )
    return results


def export_csv(dot_numbers: list[str], out_dir: str = "exports") -> Path:
    Path(out_dir).mkdir(parents=True, exist_ok=True)
    all_rows = []

    for dot in dot_numbers:
        dot_clean = re.sub(r"\D", "", str(dot))
        lead = fetch_lead_from_supabase(dot_clean)
        company_name = lead.get("company_name", "")
        rows = resolve_vins_and_recalls(dot_clean, company_name=company_name)
        print(f"[Resolved] DOT #{dot_clean} ({company_name or 'N/A'}): {len(rows)} recall-VIN matches")
        all_rows.extend(rows)

    stamp = datetime.now().strftime("%Y%m%d_%H%M")
    tag = f"DOT_{dot_numbers[0]}" if len(dot_numbers) == 1 else f"Broker_Batch_{len(dot_numbers)}_DOTs"
    out_path = Path(out_dir) / f"RecallLogic_NHTSA_Audit_{tag}_{stamp}.csv"

    fieldnames = [
        "dot_number",
        "carrier_name",
        "vin",
        "model_year",
        "make",
        "model",
        "nhtsa_campaign_number",
        "component",
        "consequence",
        "remedy",
        "last_fmcsa_inspection_date",
    ]

    with open(out_path, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(all_rows)

    print(f"\nSaved {len(all_rows)} rows -> {out_path}")
    return out_path


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Export VIN-level NHTSA recall CSV by DOT number.")
    parser.add_argument("--dot", nargs="+", required=True, help="One or more USDOT numbers")
    args = parser.parse_args()
    export_csv(args.dot)