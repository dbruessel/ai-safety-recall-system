#!/usr/bin/env python3
"""
5-Second VIN Recall CSV Exporter for RecallLogic Outbound Replies.
Imports the exact FMCSA SODA + vPIC + NHTSA functions from soda_nhtsa_enricher.py
and stage_enriched_leads.py so exported CSV counts match outbound email metrics 1:1.

Usage:
  Single fleet (Campaign A):  python backend/scripts/export_lead_vins.py --dot 2184122
  Broker batch (Campaign B):  python backend/scripts/export_lead_vins.py --dot 2184122 123456 789012
"""

import argparse
import csv
import os
import re
import sys
from datetime import datetime
from pathlib import Path
from dotenv import load_dotenv
from supabase import create_client

# Ensure backend/scripts is on sys.path regardless of current working directory
SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

env_path = SCRIPTS_DIR.parent / ".env"
load_dotenv(env_path if env_path.exists() else None)

from soda_nhtsa_enricher import (
    decode_vins_batch,
    fetch_inspected_vins_for_dots,
    match_nhtsa_recalls,
)
from stage_enriched_leads import (
    format_clean_component,
    is_substantive_safety_recall,
)

sb = create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SERVICE_ROLE_KEY"])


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


def export_csv(dot_numbers: list[str], out_dir: str = "exports") -> Path:
    Path(out_dir).mkdir(parents=True, exist_ok=True)
    clean_dots = [re.sub(r"\D", "", str(d)) for d in dot_numbers if re.sub(r"\D", "", str(d))]

    print(f"Fetching inspected VINs via FMCSA SODA for {len(clean_dots)} DOT(s)...")
    dot_to_vins = fetch_inspected_vins_for_dots(clean_dots)

    all_rows = []
    for dot_clean in clean_dots:
        lead = fetch_lead_from_supabase(dot_clean)
        company_name = lead.get("company_name", "")
        vins = dot_to_vins.get(dot_clean, [])
        print(f"  DOT #{dot_clean} ({company_name or 'Carrier'}): {len(vins)} inspected VINs found")

        if not vins:
            continue

        decoded_map = decode_vins_batch(vins)
        ym_cache = {}
        affected_vins = set()
        campaigns = set()

        for vin in vins:
            info = decoded_map.get(vin) or {}
            make = (info.get("make") or "").strip()
            model = (info.get("model") or "").strip()
            year = info.get("year")
            if not (make and model and year):
                continue

            cache_key = (make.upper(), model.upper(), int(year))
            if cache_key not in ym_cache:
                raw_recalls = match_nhtsa_recalls(make, model, int(year))
                ym_cache[cache_key] = [r for r in raw_recalls if is_substantive_safety_recall(r)]

            for rec in ym_cache[cache_key]:
                camp_id = (
                    rec.get("nhtsa_campaign_number")
                    or rec.get("campaign_number")
                    or rec.get("NHTSACampaignNumber")
                    or ""
                )
                raw_comp = rec.get("component") or rec.get("Component") or ""
                consequence = (rec.get("consequence") or rec.get("Consequence") or "").strip()
                remedy = (rec.get("remedy") or rec.get("Remedy") or "").strip()

                affected_vins.add(vin)
                if camp_id:
                    campaigns.add(camp_id)
                all_rows.append(
                    {
                        "dot_number": dot_clean,
                        "carrier_name": company_name,
                        "vin": vin,
                        "model_year": year,
                        "make": make,
                        "model": model,
                        "nhtsa_campaign_number": camp_id,
                        "component": format_clean_component(raw_comp),
                        "consequence": consequence,
                        "remedy": remedy,
                    }
                )

        print(
            f"  -> Matched {len(affected_vins)} affected VINs across {len(campaigns)} substantive NHTSA campaigns"
        )

    stamp = datetime.now().strftime("%Y%m%d_%H%M")
    tag = f"DOT_{clean_dots[0]}" if len(clean_dots) == 1 else f"Broker_Batch_{len(clean_dots)}_DOTs"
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