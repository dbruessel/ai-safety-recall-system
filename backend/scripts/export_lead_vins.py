#!/usr/bin/env python3
"""
5-Second VIN Recall CSV Exporter for RecallLogic Outbound Replies.
Usage:
  Single fleet (Campaign A):  python backend/scripts/export_lead_vins.py --dot 123456
  Broker batch (Campaign B):  python backend/scripts/export_lead_vins.py --dot 123456 654321 987654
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

load_dotenv("backend/.env")

SUPABASE_URL = os.environ["SUPABASE_URL"]
SUPABASE_KEY = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
sb = create_client(SUPABASE_URL, SUPABASE_KEY)

SODA_INSPECTIONS_URL = "https://data.transportation.gov/resource/fx47-lz6m.json"
VPIC_DECODE_BATCH_URL = "https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVINValuesBatch/"
NHTSA_RECALLS_URL = "https://api.nhtsa.gov/recalls/recallsByVehicle"


def fetch_from_supabase(dot_number: str) -> list[dict]:
    """Check Supabase lead_vins / leads table first for instant (<1s) export."""
    dot_clean = re.sub(r"\D", "", str(dot_number))
    # 1. Try dedicated VIN recall table if present
    for table_name in ("lead_vins", "fleet_vin_recalls", "vin_recalls"):
        try:
            res = sb.table(table_name).select("*").eq("dot_number", dot_clean).execute()
            if res.data:
                return res.data
        except Exception:
            pass

    # 2. Try JSONB column on leads table (e.g., affected_vins / recall_details)
    try:
        res = sb.table("leads").select("*").eq("dot_number", dot_clean).limit(1).execute()
        if res.data:
            row = res.data[0]
            for json_col in ("affected_vins", "recall_details", "vin_breakdown", "enrichment_data"):
                if isinstance(row.get(json_col), list) and row[json_col]:
                    return row[json_col]
    except Exception:
        pass

    return []


def live_fmcsa_nhtsa_lookup(dot_number: str, max_vins: int = 150) -> list[dict]:
    """Fallback for brand-new DOT numbers sent by Campaign B brokers."""
    dot_clean = re.sub(r"\D", "", str(dot_number))
    print(f"  [Live Lookup] Querying FMCSA inspections for DOT #{dot_clean}...")
    resp = requests.get(
        SODA_INSPECTIONS_URL,
        params={"dot_number": dot_clean, "$limit": 500, "$order": "insp_date DESC"},
        timeout=20,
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

    # Batch decode Year/Make/Model via NHTSA vPIC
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

    # Check open NHTSA recalls per unique Year/Make/Model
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
                    "vin": vin,
                    "model_year": yr,
                    "make": mk,
                    "model": md,
                    "nhtsa_campaign_number": rec.get("NHTSACampaignNumber", ""),
                    "component": rec.get("Component", ""),
                    "summary": rec.get("Summary", ""),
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
        rows = fetch_from_supabase(dot_clean)
        if rows:
            print(f"[Supabase Hit] DOT #{dot_clean}: {len(rows)} recall-VIN matches")
        else:
            rows = live_fmcsa_nhtsa_lookup(dot_clean)
            print(f"[Live FMCSA/NHTSA] DOT #{dot_clean}: {len(rows)} recall-VIN matches")
        all_rows.extend(rows)

    stamp = datetime.now().strftime("%Y%m%d_%H%M")
    tag = f"DOT_{dot_numbers[0]}" if len(dot_numbers) == 1 else f"Broker_Batch_{len(dot_numbers)}_DOTs"
    out_path = Path(out_dir) / f"RecallLogic_NHTSA_Audit_{tag}_{stamp}.csv"

    fieldnames = [
        "dot_number",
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
        for r in all_rows:
            normalized = {
                "dot_number": r.get("dot_number", ""),
                "vin": r.get("vin", ""),
                "model_year": r.get("model_year") or r.get("year", ""),
                "make": r.get("make", ""),
                "model": r.get("model", ""),
                "nhtsa_campaign_number": r.get("nhtsa_campaign_number") or r.get("campaign_number", ""),
                "component": r.get("component", ""),
                "consequence": r.get("consequence", ""),
                "remedy": r.get("remedy", ""),
                "last_fmcsa_inspection_date": r.get("last_fmcsa_inspection_date") or r.get("inspection_date", ""),
            }
            writer.writerow(normalized)

    print(f"\nSaved {len(all_rows)} rows -> {out_path}")
    return out_path


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Export VIN-level NHTSA recall CSV by DOT number.")
    parser.add_argument("--dot", nargs="+", required=True, help="One or more USDOT numbers")
    args = parser.parse_args()
    export_csv(args.dot)