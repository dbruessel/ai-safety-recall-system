import argparse
import json
import os
import re
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

import openpyxl
import pandas as pd
import requests
from dotenv import load_dotenv

# Search backend/.env, root/.env.local, root/.env, and cwd .env
repo_root = Path(__file__).resolve().parents[2]
for env_path in [
    repo_root / "backend" / ".env",
    repo_root / ".env.local",
    repo_root / ".env",
    Path(".env"),
]:
    if env_path.exists():
        load_dotenv(dotenv_path=env_path, override=False)

SUPABASE_URL = (
    os.getenv("SUPABASE_URL") or os.getenv("NEXT_PUBLIC_SUPABASE_URL") or ""
).rstrip("/")
SUPABASE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SUPABASE_KEY")

STATE_RE = re.compile(r"^[A-Z]{2}$")
BLOCKED_EMAILS = {"alerts@recalllogic.ai"}
BLOCKED_PREFIXES = ("noreply@", "no-reply@", "mailer-daemon@", "postmaster@")
LEGACY_ISPS = {
    "gmail.com", "yahoo.com", "aol.com", "hotmail.com", "outlook.com",
    "icloud.com", "comcast.net", "sbcglobal.net", "att.net", "verizon.net",
    "msn.com", "live.com", "bellsouth.net", "earthlink.net", "cox.net",
}
ALLOWED_LEAD_TYPES = {"fleet_owner", "commercial_broker", "mga", "cri"}


def discover_header_row(file_path: str) -> Optional[int]:
    """Scan the first 30 rows of an Excel sheet to locate the header row."""
    wb = openpyxl.load_workbook(file_path, read_only=True)
    sheet = wb.active
    for r_idx, row in enumerate(sheet.iter_rows(max_row=30, values_only=True)):
        vals = [str(c).strip().lower() if c is not None else "" for c in row]
        if "company name" in vals or "company_name" in vals:
            return r_idx
    return None


def read_input_df(file_path: str) -> pd.DataFrame:
    ext = Path(file_path).suffix.lower()
    if ext in (".xlsx", ".xlsm"):
        header_row = discover_header_row(file_path)
        if header_row is None:
            raise ValueError("Could not locate column headers in the first 30 rows.")
        df = pd.read_excel(file_path, header=header_row)
    elif ext == ".csv":
        df = pd.read_csv(file_path)
    elif ext == ".jsonl":
        records: List[Dict[str, Any]] = []
        with open(file_path, encoding="utf-8") as f:
            for line in f:
                if line.strip():
                    records.append(json.loads(line))
        df = pd.DataFrame(records)
    else:
        raise ValueError(f"Unsupported file format: {ext}")

    df.columns = [str(c).strip() for c in df.columns]
    return df


def _pick(row: Dict[str, Any], *keys: str) -> str:
    for k in keys:
        if k in row and row[k] is not None:
            val = str(row[k]).strip()
            if val and val.lower() != "nan":
                return val
    return ""


def _clean_email(email: str) -> Optional[str]:
    e = email.strip().lower()
    if not e or "@" not in e or e in BLOCKED_EMAILS or e.startswith(BLOCKED_PREFIXES):
        return None
    domain = e.split("@")[-1]
    if "." not in domain or domain in LEGACY_ISPS:
        return None
    return e


def _fetch_suppressed_emails(dnc_enum_value: str) -> Set[str]:
    if not SUPABASE_URL or not SUPABASE_KEY or not dnc_enum_value:
        return set()
    headers = {
        "apikey": SUPABASE_KEY,
        "Authorization": f"Bearer {SUPABASE_KEY}",
    }
    resp = requests.get(
        f"{SUPABASE_URL}/rest/v1/leads",
        params={"select": "email", "health_status": f"eq.{dnc_enum_value}"},
        headers=headers,
        timeout=30,
    )
    if not resp.ok:
        print(f"Warning: could not query suppressed emails ({resp.status_code}); continuing with static blocklist.")
        return set()
    return {
        (r.get("email") or "").strip().lower()
        for r in (resp.json() or [])
        if r.get("email")
    }


def normalize_leads(
    df: pd.DataFrame,
    lead_type: str,
    source: str,
    blocked_extra: Set[str],
    suppressed_db: Set[str],
    mga_qc_status: Optional[str] = None,
) -> Tuple[List[Dict[str, Any]], int]:
    if lead_type not in ALLOWED_LEAD_TYPES:
        raise ValueError(f"Invalid lead_type: {lead_type}")

    seen_emails: Set[str] = set()
    records: List[Dict[str, Any]] = []
    rejected = 0

    for _, raw in df.iterrows():
        row = raw.to_dict()
        email = _clean_email(_pick(row, "email", "contact_email", "Direct Corporate Email"))
        company = _pick(row, "company_name", "Company Name", "company")
        state = _pick(row, "state", "phy_state", "State").upper()

        if not email or not company or not STATE_RE.match(state):
            rejected += 1
            continue
        if email in blocked_extra or email in suppressed_db or email in seen_emails:
            rejected += 1
            continue
        seen_emails.add(email)

        dot_number = _pick(row, "dot_number", "usdot_number", "USDOT Number") or None
        raw_units = _pick(row, "power_units", "fleet_size", "estimated_fleet_size", "est_fleet_size", "Est. Fleet Size")
        try:
            power_units: Optional[int] = int(float(raw_units)) if raw_units else None
        except ValueError:
            power_units = None

        hook = _pick(row, "top_recall_hook", "localized_threat_hook", "Localized Threat Hook")
        full_name = _pick(row, "contact_name", "Primary Decision-Maker")
        first_name = _pick(row, "first_name") or (full_name.split()[0] if full_name else None)
        last_name = _pick(row, "last_name") or (
            " ".join(full_name.split()[1:]) if full_name and len(full_name.split()) > 1 else None
        )

        domain = email.split("@")[-1]
        city = _pick(row, "city", "phy_city", "City") or None
        phone = _pick(row, "phone", "contact_phone", "Direct Phone Line") or None
        job_title = _pick(row, "job_title", "title", "Title") or None
        linkedin_url = _pick(row, "linkedin_url", "LinkedIn", "linkedin") or None

        custom_vars: Dict[str, Any] = {"source": source}
        if hook:
            custom_vars["top_recall_hook"] = hook
        if dot_number:
            custom_vars["dot_number"] = dot_number
        if lead_type == "commercial_broker":
            custom_vars["broker_tier_eligible"] = True

        record: Dict[str, Any] = {
            "email": email,
            "domain": domain,
            "first_name": first_name,
            "last_name": last_name,
            "company_name": company,
            "city": city,
            "state": state,
            "phone": phone,
            "job_title": job_title,
            "linkedin_url": linkedin_url,
            "fleet_size": power_units if power_units is not None else 0,
            "estimated_fleet_size": power_units,
            "lead_type": lead_type,
            "pushed_to_instantly": False,
            "custom_variables": custom_vars,
        }
        if lead_type == "mga" and mga_qc_status:
            record["qc_status"] = mga_qc_status

        records.append(record)

    return records, rejected


def main() -> None:
    parser = argparse.ArgumentParser(description="Centralized Supabase leads seeder")
    parser.add_argument("--file", default="clark-county-leads-v4.xlsx")
    parser.add_argument(
        "--lead-type",
        required=True,
        choices=["fleet_owner", "commercial_broker", "mga", "cri"],
    )
    parser.add_argument("--source", default="central_ingest")
    parser.add_argument("--block-emails", default="", help="Comma-separated internal/QA emails")
    parser.add_argument("--dnc-status", default="do_not_contact", help="health_status enum label for DNC")
    parser.add_argument("--mga-qc-status", default="", help="Optional qc_status enum label for MGA rows")
    parser.add_argument("--batch-size", type=int, default=100)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    if not os.path.exists(args.file):
        print(f"Error: file not found: {args.file}")
        sys.exit(1)

    blocked_extra = {
        e.strip().lower() for e in args.block_emails.split(",") if e.strip()
    }
    suppressed_db = _fetch_suppressed_emails(args.dnc_status.strip())

    df = read_input_df(args.file)
    mga_qc = args.mga_qc_status.strip() or None
    records, rejected = normalize_leads(
        df,
        lead_type=args.lead_type,
        source=args.source,
        blocked_extra=blocked_extra,
        suppressed_db=suppressed_db,
        mga_qc_status=mga_qc,
    )
    print(f"Normalized {len(records)} {args.lead_type} rows ({rejected} rejected/deduped).")

    if args.dry_run or not SUPABASE_URL or not SUPABASE_KEY:
        print("Dry run (or missing Supabase credentials); no rows written.")
        for rec in records[:2]:
            print(rec)
        return

    url = f"{SUPABASE_URL}/rest/v1/leads?on_conflict=email"
    headers = {
        "apikey": SUPABASE_KEY,
        "Authorization": f"Bearer {SUPABASE_KEY}",
        "Content-Type": "application/json",
        "Prefer": "resolution=merge-duplicates",
    }

    total = len(records)
    for i in range(0, total, args.batch_size):
        chunk = records[i:i + args.batch_size]
        resp = requests.post(url, json=chunk, headers=headers, timeout=45)
        if resp.status_code not in (200, 201):
            print(f"Batch {i // args.batch_size + 1} failed ({resp.status_code}): {resp.text[:300]}")
            sys.exit(1)
        print(f"Synced {i + 1}..{min(i + args.batch_size, total)}")

    print("Centralized lead ingestion complete.")


if __name__ == "__main__":
    main()