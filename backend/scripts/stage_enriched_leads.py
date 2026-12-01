import argparse
import os
import re
from datetime import datetime, timezone
from pathlib import Path
from dotenv import load_dotenv

# Ensure backend/.env is loaded regardless of current working directory
env_path = Path(__file__).resolve().parents[1] / ".env"
load_dotenv(env_path if env_path.exists() else None)

from soda_nhtsa_enricher import (
    fetch_target_fleets,
    fetch_inspected_vins_for_dots,
    decode_vins_batch,
    match_nhtsa_recalls,
    supabase,
    http,
)

MV_API_KEY = os.environ["MILLIONVERIFIER_API_KEY"]

EXCLUDED_COMPONENT_KEYWORDS = ("LABEL", "PLACARD", "OWNER'S MANUAL", "INFORMATIONAL")


def clean_display_company(name: str) -> str:
    if not name:
        return ""
    cleaned = re.split(
        r"\b(Part Of|A Division Of|Subsidiary Of|D/?B/?A)\b",
        name,
        flags=re.IGNORECASE,
    )[0]
    cleaned = re.sub(
        r"\b(Incorporated|Corporation|Company|Limited|LLC|L\.L\.C\.|INC|INC\.|CORP|CORP\.|LTD|LTD\.|CO|CO\.)\b",
        "",
        cleaned,
        flags=re.IGNORECASE,
    )
    cleaned = cleaned.replace("&", "and")
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" ,.-").title()
    cleaned = re.sub(r"'([A-Z])\b", lambda m: f"'{m.group(1).lower()}", cleaned)
    return cleaned


def is_substantive_safety_recall(recall: dict) -> bool:
    comp = (recall.get("component") or "").upper()
    return not any(bad in comp for bad in EXCLUDED_COMPONENT_KEYWORDS)


def format_clean_component(raw_component: str) -> str:
    primary = (raw_component or "Safety Component").split(":")[0].strip()
    return primary.title()


def verify_email_mv(email: str) -> str:
    resp = http.get(
        "https://api.millionverifier.com/api/v3/",
        params={"api": MV_API_KEY, "email": email, "timeout": 10},
        timeout=20,
    )
    resp.raise_for_status()
    return resp.json().get("result", "unknown")


def stage_batch(
    limit: int = 100,
    offset: int = 0,
    dry_run: bool = False,
    auto_approve: bool = False,
):
    print(f"1. Fetching FMCSA target fleets (limit={limit}, offset={offset})...")
    fleets = fetch_target_fleets(limit=limit, offset=offset)
    print(f"   {len(fleets)} clean corporate-domain fleets.")

    print("2. Pulling inspected VINs from SODA...")
    dot_vins = fetch_inspected_vins_for_dots([f["dot_number"] for f in fleets])
    all_vins = list({v for vlist in dot_vins.values() for v in vlist})
    print(f"   {len(dot_vins)} fleets matched with {len(all_vins)} unique VINs.")

    print("3. Batch decoding VINs via vPIC...")
    vin_mmy = decode_vins_batch(all_vins)

    mmy_cache = {}
    for mmy in vin_mmy.values():
        key = (mmy["make"], mmy["model"], mmy["year"])
        if key not in mmy_cache:
            raw_recalls = match_nhtsa_recalls(*key)
            mmy_cache[key] = [r for r in raw_recalls if is_substantive_safety_recall(r)]

    print("4. Deduplicating campaigns & cleaning company names before MillionVerifier...")
    prepped_leads = []

    for fleet in fleets:
        vins = dot_vins.get(fleet["dot_number"], [])
        if not vins:
            continue

        seen_vin_campaigns = set()
        matched_items = []
        distinct_campaigns = set()
        affected_vins = set()

        for v in vins:
            mmy = vin_mmy.get(v)
            if not mmy:
                continue
            for r in mmy_cache.get((mmy["make"], mmy["model"], mmy["year"]), []):
                camp = r["campaign_number"]
                if (v, camp) in seen_vin_campaigns:
                    continue
                seen_vin_campaigns.add((v, camp))
                matched_items.append((v, mmy, r))
                distinct_campaigns.add(camp)
                affected_vins.add(v)

        if not matched_items:
            continue

        matched_items.sort(
            key=lambda item: (item[2].get("severity_score") or 0, item[1]["year"]),
            reverse=True,
        )
        _, top_mmy, top_r = matched_items[0]

        clean_name = clean_display_company(fleet["company_name"])
        clean_comp = format_clean_component(top_r.get("component"))
        top_hook = (
            f"{top_mmy['year']} {top_mmy['make'].title()} {top_mmy['model'].title()} — "
            f"NHTSA {top_r['campaign_number']} ({clean_comp})"
        )

        prepped_leads.append({
            **fleet,
            "clean_company_name": clean_name,
            "inspected_vins_count": len(vins),
            "affected_vins_count": len(affected_vins),
            "distinct_recall_campaigns": len(distinct_campaigns),
            "top_recall_hook": top_hook,
        })

    print(f"   {len(prepped_leads)} fleets passed pre-MV cleanup (substantive recalls + deduplicated campaigns).")

    if dry_run:
        for lead in prepped_leads[:10]:
            print(
                f"   [PREVIEW] {lead['clean_company_name']} ({lead['email']}) -> "
                f"{lead['distinct_recall_campaigns']} campaigns across {lead['affected_vins_count']} VINs | {lead['top_recall_hook']}"
            )
        return

    print("5. Running MillionVerifier hygiene gate & staging into Supabase...")
    staged_ok = 0
    suppressed = 0
    target_qc = "approved" if auto_approve else "pending"

    for lead in prepped_leads:
        mv_result = verify_email_mv(lead["email"])
        is_ok = mv_result == "ok"

        lead_row = {
            "email": lead["email"],
            "company_name": lead["clean_company_name"],
            "domain": lead["email"].split("@")[-1],
            "fleet_size": lead["power_units"],
            "city": lead["city"] or None,
            "state": lead["state"] or None,
            "lead_type": "fleet_owner",
            "mv_result": mv_result,
            "mv_verified_at": datetime.now(timezone.utc).isoformat(),
            "qc_status": target_qc if is_ok else "rejected",
            "health_status": "ready_to_contact" if is_ok else "do_not_contact",
            "campaign_status": "staged",
            "deal_stage": "prospect",
            "pushed_to_instantly": False,
            "vin_audit_sent": False,
            "custom_variables": {
                "dot_number": lead["dot_number"],
                "power_units": lead["power_units"],
                "inspected_vins_count": lead["inspected_vins_count"],
                "affected_vins_count": lead["affected_vins_count"],
                "distinct_recall_campaigns": lead["distinct_recall_campaigns"],
                "top_recall_hook": lead["top_recall_hook"],
            },
        }

        supabase.table("leads").upsert(lead_row, on_conflict="email").execute()
        if is_ok:
            staged_ok += 1
            print(
                f"   [OK] {lead['clean_company_name']} ({lead['email']}) -> "
                f"{lead['distinct_recall_campaigns']} campaigns | {lead['top_recall_hook']}"
            )
        else:
            suppressed += 1
            print(f"   [SUPPRESSED:{mv_result}] {lead['clean_company_name']} ({lead['email']})")

    print(f"\nCOMPLETE: {staged_ok} verified 'ok' leads staged (qc_status='{target_qc}'), {suppressed} suppressed.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Stage recall-enriched FMCSA fleets into Supabase.")
    parser.add_argument("--limit", type=int, default=100, help="Number of FMCSA fleets to fetch")
    parser.add_argument("--offset", type=int, default=0, help="FMCSA pagination offset")
    parser.add_argument("--dry-run", action="store_true", help="Run without writing to Supabase")
    parser.add_argument(
        "--auto-approve",
        action="store_true",
        help="Automatically set qc_status='approved' for MillionVerifier 'ok' leads",
    )
    args = parser.parse_args()

    stage_batch(
        limit=args.limit,
        offset=args.offset,
        dry_run=args.dry_run,
        auto_approve=args.auto_approve,
    )