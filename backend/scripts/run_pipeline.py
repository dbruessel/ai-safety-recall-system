import argparse
import sys
import time
import subprocess
from pathlib import Path
from typing import Dict, List, Set

from adapters.broker_doi_nv import extract as extract_nv_brokers
from verifier import verify_single_email
from db import stage_leads, supabase

DAILY_VERIFICATION_CAP = 30
SCRIPTS_DIR = Path(__file__).resolve().parent


def fetch_all_existing_emails(page_size: int = 1000) -> Set[str]:
    """Paginate past Supabase's 1,000-row limit across both leads and broker_leads."""
    seen: Set[str] = set()

    for table_name in ("leads", "broker_leads"):
        start = 0
        while True:
            try:
                res = (
                    supabase.table(table_name)
                    .select("email")
                    .order("email")
                    .range(start, start + page_size - 1)
                    .execute()
                )
                rows = res.data or []
            except Exception as exc:
                print(f"[!] Note: Could not paginate {table_name} ({exc})")
                break

            for row in rows:
                em = (row.get("email") or "").strip().lower()
                if em and "@" in em:
                    seen.add(em)

            if len(rows) < page_size:
                break
            start += page_size

    return seen


def run_nevada_pipeline(cap: int = DAILY_VERIFICATION_CAP, dry_run: bool = False) -> None:
    print("==================================================")
    print("      RECALL-LOGIC: NEVADA BROKER PIPELINE        ")
    print("==================================================")

    # 1. Extract and normalize brokers from the local DOI sheet
    raw_leads = extract_nv_brokers() or []
    print(f"[*] Total target brokers parsed from sheet: {len(raw_leads)}")

    if not raw_leads:
        print("[!] No leads found. Verify the DOI source file is present.")
        return

    # Deduplicate raw_leads by lowercase email while preserving order
    deduped_raw: List[Dict] = []
    seen_in_file: Set[str] = set()
    for lead in raw_leads:
        em = (lead.get("email") or "").strip().lower()
        if not em or "@" not in em or em in seen_in_file:
            continue
        seen_in_file.add(em)
        lead["email"] = em
        deduped_raw.append(lead)

    # 2. Query Supabase (paginated) to skip previously ingested leads & warm clickers
    print("\n[*] Querying Supabase (leads + broker_leads) to avoid duplicate verifications...")
    existing_emails = fetch_all_existing_emails()
    print(f"[*] Found {len(existing_emails)} unique emails already recorded in Supabase.")

    # 3. Identify unseen leads
    fresh_leads = [lead for lead in deduped_raw if lead["email"] not in existing_emails]
    print(f"[+] Fresh, unprocessed commercial brokers remaining: {len(fresh_leads)}")

    if not fresh_leads:
        print("[*] All commercial brokers in this DOI file have been processed.")
        print("[*] Proceeding directly to campaign dispatch check.")
    elif dry_run:
        batch = fresh_leads[:cap]
        print(f"\n[DRY-RUN] Would verify {len(batch)} emails via MillionVerifier (first 5):")
        for sample in batch[:5]:
            print(f"    - {sample['email']} ({sample.get('company_name', 'Unknown Agency')})")
        return
    else:
        batch = fresh_leads[:cap]
        print(f"\n[*] Gating next batch of {len(batch)} brokers through MillionVerifier...")

        verified_records: List[Dict] = []
        skipped_errors = 0

        for lead in batch:
            email = lead["email"]
            try:
                mv_data = verify_single_email(email) or {}
                mv_result = str(mv_data.get("result", "error")).lower().strip()
            except Exception as exc:
                print(f"    - {email} -> verifier exception ({exc}), skipping so it retries next run")
                skipped_errors += 1
                continue

            if mv_result in {"error", "unknown", ""}:
                print(f"    - {email} -> transient '{mv_result}', not staging so it can retry")
                skipped_errors += 1
                continue

            lead["mv_result"] = mv_result
            print(f"    - {email} -> {mv_result}")
            verified_records.append(lead)
            time.sleep(0.12)

        # 4. Stage into Supabase with strict enums
        if verified_records:
            print(f"\n[*] Staging {len(verified_records)} verified records into Supabase leads table...")
            stage_leads(verified_records, segment="commercial_broker")
        if skipped_errors:
            print(f"[*] Skipped {skipped_errors} transient verification error(s) for future retry.")

    # 5. Hand off to Instantly using absolute script path & active virtualenv Python
    push_script = SCRIPTS_DIR / "push_clean_cohorts.py"
    print(f"\n[*] Checking for {push_script.name} to fill Instantly queue...")
    if push_script.exists():
        try:
            subprocess.run([sys.executable, str(push_script)], cwd=str(SCRIPTS_DIR), check=True)
            print("[✓] Instantly dispatch completed successfully.")
        except subprocess.CalledProcessError as exc:
            print(f"[!] Push execution failed with exit code {exc.returncode}: {exc}")
    else:
        print(f"[!] {push_script} not found.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Run Nevada DOI Broker Verification & Dispatch Pipeline")
    parser.add_argument("--cap", type=int, default=DAILY_VERIFICATION_CAP, help="Max emails to verify this run")
    parser.add_argument("--dry-run", action="store_true", help="Preview unseen leads without calling MillionVerifier")
    args = parser.parse_args()
    run_nevada_pipeline(cap=args.cap, dry_run=args.dry_run)