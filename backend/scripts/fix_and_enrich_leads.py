import argparse
import glob
import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional

import pandas as pd
from dotenv import load_dotenv
from supabase import create_client

load_dotenv()

SUPABASE_URL = os.environ.get("SUPABASE_URL")
SUPABASE_KEY = os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
if not SUPABASE_URL or not SUPABASE_KEY:
    raise RuntimeError("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in environment.")

supabase = create_client(SUPABASE_URL, SUPABASE_KEY)

BASE_DIR = Path(__file__).resolve().parent.parent.parent
SIRCON_URL = (
    "https://docs.google.com/spreadsheets/d/"
    "1Gv4IxaeNNcmTZaxhhd65E3ND7Q12SkRJxlnp0L2KIsU/export?format=csv"
)

LEGAL_SUFFIX_RE = re.compile(
    r"\b(INC|INCORPORATED|LLC|L\.L\.C\.|LTD|CO|COMPANY|CORP|CORPORATION|GROUP|HOLDINGS)\b",
    re.IGNORECASE,
)


def normalize_company_name(name: Optional[str]) -> str:
    if not name:
        return ""
    cleaned = LEGAL_SUFFIX_RE.sub(" ", name.upper())
    cleaned = re.sub(r"[^A-Z0-9]+", " ", cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()


def normalize_phone(raw: Optional[str]) -> str:
    if not raw:
        return ""
    digits = re.sub(r"\D+", "", str(raw))
    if len(digits) == 11 and digits.startswith("1"):
        digits = digits[1:]
    return digits if len(digits) == 10 else ""


def clean_name_part(raw: Optional[str]) -> str:
    if not raw:
        return ""
    val = str(raw).strip()
    if not val or val.lower() in {"nan", "none", "null", "n/a"}:
        return ""
    return val.title()


def find_file(pattern: str) -> Optional[str]:
    search_path = os.path.join(BASE_DIR, "data", "raw", pattern)
    matches = sorted(glob.glob(search_path))
    return matches[0] if matches else None


def fix_and_enrich_leads(apply_changes: bool = False, allow_guessed_email: bool = False) -> None:
    officer_file = find_file("*CrprtOffc*")
    corp_file = find_file("*Crprtn*")

    if not officer_file or not corp_file:
        print("Error: Raw SOS files not found in data/raw/")
        return

    print("1/4. Fetching broker records from Supabase...")
    res = (
        supabase.table("leads")
        .select("id, company_name, domain, email, first_name, last_name, phone")
        .eq("type", "broker")
        .execute()
    )
    leads: List[Dict] = res.data or []
    if not leads:
        print("No broker leads found in Supabase.")
        return

    target_by_norm: Dict[str, List[Dict]] = {}
    for lead in leads:
        norm = normalize_company_name(lead.get("company_name"))
        if norm:
            target_by_norm.setdefault(norm, []).append(lead)

    print(f"Targeting {len(leads)} broker rows across {len(target_by_norm)} normalized agencies...")

    print("2/4. Indexing Nevada Corporations file...")
    df_corp = pd.read_csv(
        corp_file,
        header=None,
        dtype=str,
        encoding="latin1",
        on_bad_lines="skip",
    )
    df_corp["corp_id"] = df_corp[0].fillna("").str.strip()
    df_corp["norm_name"] = df_corp[6].fillna("").map(normalize_company_name)

    corp_id_to_norms: Dict[str, List[str]] = {}
    matched_rows = df_corp[df_corp["norm_name"].isin(target_by_norm.keys())]
    for cid, norm in zip(matched_rows["corp_id"], matched_rows["norm_name"]):
        if cid:
            corp_id_to_norms.setdefault(cid, [])
            if norm not in corp_id_to_norms[cid]:
                corp_id_to_norms[cid].append(norm)

    print("3/4. Parsing Officer Names (Swapping Last -> First) & Phones...")
    matched_corp_ids = set(corp_id_to_norms.keys())
    name_map: Dict[str, Dict[str, str]] = {}

    for chunk in pd.read_csv(
        officer_file,
        header=None,
        dtype=str,
        encoding="latin1",
        chunksize=100_000,
        on_bad_lines="skip",
    ):
        chunk[0] = chunk[0].fillna("").str.strip()
        matched_chunk = chunk[chunk[0].isin(matched_corp_ids)]

        for _, row in matched_chunk.iterrows():
            cid = row[0]
            last = clean_name_part(row[3] if len(row) > 3 else "")
            first = clean_name_part(row[4] if len(row) > 4 else "")
            if not first:
                continue

            phone_val = ""
            for idx in range(8, len(row)):
                candidate = normalize_phone(row[idx])
                if candidate:
                    phone_val = candidate
                    break

            for norm in corp_id_to_norms.get(cid, []):
                existing = name_map.get(norm)
                if not existing:
                    name_map[norm] = {
                        "first_name": first,
                        "last_name": last,
                        "phone": phone_val,
                    }
                elif not existing.get("phone") and phone_val:
                    existing["phone"] = phone_val

    print(f"   Mapped officer records for {len(name_map)} normalized agencies.")

    sircon_map: Dict[str, Dict[str, str]] = {}
    try:
        df_sircon = pd.read_csv(SIRCON_URL, storage_options={"User-Agent": "Mozilla/5.0"})
        df_sircon.columns = [c.strip().lower() for c in df_sircon.columns]
        comp_col = next((c for c in df_sircon.columns if "name" in c), df_sircon.columns[0])
        email_col = next((c for c in df_sircon.columns if "email" in c), None)
        phone_col = next((c for c in df_sircon.columns if "phone" in c), None)

        for _, row in df_sircon.iterrows():
            norm = normalize_company_name(row.get(comp_col))
            if not norm:
                continue
            em = str(row.get(email_col, "") or "").strip().lower() if email_col else ""
            ph = normalize_phone(row.get(phone_col)) if phone_col else ""
            dom = em.split("@")[-1] if "@" in em else ""

            entry = sircon_map.setdefault(norm, {"domain": "", "phone": "", "email": ""})
            if dom and not entry["domain"]:
                entry["domain"] = dom
            if ph and not entry["phone"]:
                entry["phone"] = ph
            if "@" in em and not entry["email"]:
                entry["email"] = em
    except Exception as exc:
        print(f"Sircon fetch note: {exc}")

    print("4/4. Building enrichment diff...")
    audit_entries = []
    updated_count = 0

    for norm, lead_rows in target_by_norm.items():
        officer = name_map.get(norm, {})
        s_info = sircon_map.get(norm, {})

        first = officer.get("first_name", "")
        last = officer.get("last_name", "")
        phone = officer.get("phone", "") or s_info.get("phone", "")
        sircon_email = s_info.get("email", "")
        domain = s_info.get("domain", "")

        for lead in lead_rows:
            existing_domain = (lead.get("domain") or "").strip().lower()
            resolved_domain = existing_domain or domain
            updates: Dict[str, str] = {}

            if first and first != (lead.get("first_name") or ""):
                updates["first_name"] = first
            if last and last != (lead.get("last_name") or ""):
                updates["last_name"] = last
            if phone and phone != normalize_phone(lead.get("phone")):
                updates["phone"] = phone
            if resolved_domain and resolved_domain != existing_domain:
                updates["domain"] = resolved_domain

            existing_email = (lead.get("email") or "").strip().lower()
            if sircon_email and not existing_email:
                updates["email"] = sircon_email
            elif allow_guessed_email and resolved_domain and first and not existing_email:
                fn = re.sub(r"[^a-z0-9]+", "", first.lower())
                ln = re.sub(r"[^a-z0-9]+", "", last.lower())
                guessed = f"{fn}.{ln}@{resolved_domain}" if fn and ln else f"{fn}@{resolved_domain}"
                updates["email"] = guessed

            if not updates:
                continue

            audit_entries.append(
                {
                    "lead_id": lead["id"],
                    "company_name": lead.get("company_name"),
                    "updates": updates,
                }
            )

            if apply_changes:
                resp = supabase.table("leads").update(updates).eq("id", lead["id"]).execute()
                if getattr(resp, "data", None):
                    updated_count += 1
                else:
                    print(f"Warning: Supabase update returned empty data for lead {lead['id']}")

    out_dir = BASE_DIR / "data" / "audit"
    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    audit_path = out_dir / f"broker_enrichment_{stamp}.json"
    audit_path.write_text(json.dumps(audit_entries, indent=2), encoding="utf-8")

    mode_label = "APPLIED" if apply_changes else "DRY-RUN"
    print(
        f"Done ({mode_label}). Planned {len(audit_entries)} updates; "
        f"updated {updated_count} rows. Audit log: {audit_path}"
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Fix and enrich broker leads in Supabase.")
    parser.add_argument("--apply", action="store_true", help="Write updates to Supabase.")
    parser.add_argument(
        "--allow-guessed-email",
        action="store_true",
        help="Populate email with guessed first.last@domain when missing (off by default).",
    )
    args = parser.parse_args()
    fix_and_enrich_leads(
        apply_changes=args.apply,
        allow_guessed_email=args.allow_guessed_email,
    )