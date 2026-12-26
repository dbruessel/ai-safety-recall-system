import argparse
import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional, Set

import pandas as pd
from dotenv import load_dotenv
from supabase import create_client

load_dotenv()

SUPABASE_URL = os.environ.get("SUPABASE_URL")
SUPABASE_KEY = os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
if not SUPABASE_URL or not SUPABASE_KEY:
    raise RuntimeError("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in environment.")

supabase = create_client(SUPABASE_URL, SUPABASE_KEY)

SIRCON_URL = (
    "https://docs.google.com/spreadsheets/d/"
    "1Gv4IxaeNNcmTZaxhhd65E3ND7Q12SkRJxlnp0L2KIsU/export?format=csv"
)

GENERIC_PREFIXES: Set[str] = {
    "info", "safety", "dispatch", "admin", "contact", "sales", "office", "support",
    "hr", "compliance", "order", "orders", "fleet", "ops", "operations", "service",
    "billing", "accounting", "ap", "acctg", "apinvoices", "transport", "transportation",
    "trucking", "logistics", "mail", "general", "help", "inquiries", "inquiry",
    "customerservice", "cs", "jobs", "careers", "staff", "maintenance", "hq", "towing",
}

FREE_EMAIL_DOMAINS: Set[str] = {
    "gmail.com", "yahoo.com", "outlook.com", "hotmail.com", "aol.com", "icloud.com",
    "me.com", "mac.com", "live.com", "msn.com", "ymail.com", "rocketmail.com",
    "protonmail.com", "proton.me", "zoho.com", "gmx.com", "mail.com",
    "comcast.net", "cox.net", "sbcglobal.net", "att.net", "verizon.net",
    "charter.net", "earthlink.net", "bellsouth.net", "optonline.net", "frontier.com",
}

OFFICER_TITLES: Set[str] = {
    "PRESIDENT", "SECRETARY", "TREASURER", "MMEMBER", "MEMBER", "MANAGER",
    "GENPART", "DIRECTOR", "OFFICER", "TRUSTEE", "PARTNER", "OWNER", "CEO", "CFO",
}

LEGAL_SUFFIX_RE = re.compile(
    r"\b(INC|INCORPORATED|LLC|L\.L\.C\.|LTD|CO|COMPANY|CORP|CORPORATION|LP|LLP|PLLC)\b",
    re.IGNORECASE,
)

EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")


def is_valid_email(val: Optional[str]) -> bool:
    clean = (val or "").strip().lower()
    return bool(clean and "nan" != clean and EMAIL_RE.match(clean))


def normalize_company_key(name: Optional[str]) -> str:
    if not name or str(name).strip().lower() == "nan":
        return ""
    cleaned = LEGAL_SUFFIX_RE.sub(" ", str(name).upper())
    cleaned = re.sub(r"[^A-Z0-9]+", " ", cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()


def clean_company_name(name: Optional[str]) -> str:
    if not name or str(name).strip().lower() == "nan":
        return ""
    s = str(name).strip()
    s = re.sub(r"'S\b", "'s", s)
    acronyms = {
        r"\bLlc\b": "LLC",
        r"\bUsa\b": "USA",
        r"\bLp\b": "LP",
        r"\bLlp\b": "LLP",
        r"\bPllc\b": "PLLC",
        r"\bInc\b": "Inc.",
    }
    for pat, rep in acronyms.items():
        s = re.sub(pat, rep, s)
    return re.sub(r"\s+", " ", s).strip()


def align_first_name(raw_first: Optional[str], email: Optional[str]) -> str:
    fn = (raw_first or "").strip()
    if fn.lower() in {"nan", "none", "null"} or fn.upper() in OFFICER_TITLES:
        fn = ""

    if not email or "@" not in email:
        return fn.title() if fn else ""

    local = email.split("@")[0].lower().strip()
    if local in GENERIC_PREFIXES or re.search(
        r"transport|dispatch|safety|trucking|info|office|admin|fleet|logistics|accounting|billing|compliance",
        local,
    ):
        return ""

    if fn:
        fn_lower = fn.lower()
        if fn_lower in local or (len(fn_lower) >= 3 and fn_lower[:3] in local):
            return fn.title()
        # Mismatched officer name vs email owner -> clear so template falls back to {{firstName | there}}
        return ""

    return ""


def fetch_all_rows(table_name: str, filters: Optional[Dict[str, str]] = None, page_size: int = 1000) -> List[Dict]:
    """Paginate past Supabase/PostgREST's 1,000-row default response limit."""
    rows: List[Dict] = []
    start = 0
    while True:
        query = supabase.table(table_name).select("*").order("id")
        if filters:
            for col, val in filters.items():
                query = query.eq(col, val)
        res = query.range(start, start + page_size - 1).execute()
        batch = res.data or []
        rows.extend(batch)
        if len(batch) < page_size:
            break
        start += page_size
    return rows


def fetch_leads_by_persona(persona: str) -> List[Dict]:
    """Safely fetch leads whether schema uses `type` or `lead_type`."""
    seen_ids: Set[str] = set()
    combined: List[Dict] = []

    candidate_filters = (
        [{"type": "broker"}, {"lead_type": "broker"}]
        if persona == "broker"
        else [{"lead_type": "fleet_owner"}, {"type": "fleet"}, {"type": "fleet_owner"}]
    )

    for flt in candidate_filters:
        try:
            for row in fetch_all_rows("leads", flt):
                rid = str(row.get("id"))
                if rid not in seen_ids:
                    seen_ids.add(rid)
                    combined.append(row)
        except Exception:
            # Column may not exist on this schema variant; skip cleanly
            continue
    return combined


def load_warm_clicker_emails() -> Set[str]:
    """Protect warm /broker & /landing clickers already captured in broker_leads."""
    warm: Set[str] = set()
    try:
        rows = fetch_all_rows("broker_leads")
        for r in rows:
            em = (r.get("email") or "").strip().lower()
            if is_valid_email(em):
                warm.add(em)
    except Exception as exc:
        print(f"Note: Could not read broker_leads warm list ({exc})")
    return warm


def clean_and_enrich(apply_changes: bool = False, allow_guessed_email: bool = False) -> None:
    warm_emails = load_warm_clicker_emails()
    print(f"Loaded {len(warm_emails)} warm emails from broker_leads (protected from overwrite).")

    # 1. Fetch Sircon Sheet for Broker Domain & Direct Email Cross-Referencing
    print("Fetching Sircon Master List for domain matching...")
    domain_map: Dict[str, Dict[str, str]] = {}
    try:
        df_sircon = pd.read_csv(SIRCON_URL, storage_options={"User-Agent": "Mozilla/5.0"})
        df_sircon.columns = [c.strip().lower() for c in df_sircon.columns]
        email_col = next((c for c in df_sircon.columns if "email" in c), None)
        name_col = next((c for c in df_sircon.columns if "name" in c), df_sircon.columns[0])

        for _, row in df_sircon.iterrows():
            comp_key = normalize_company_key(row.get(name_col))
            em = str(row.get(email_col, "") or "").strip().lower() if email_col else ""
            if not comp_key or not is_valid_email(em):
                continue

            dom = em.split("@")[-1].lower()
            corp_domain = "" if dom in FREE_EMAIL_DOMAINS else dom

            existing = domain_map.get(comp_key)
            # Prefer entries that carry a real corporate domain over free-mail
            if not existing or (corp_domain and not existing.get("domain")):
                domain_map[comp_key] = {
                    "email": em,
                    "domain": corp_domain,
                }
    except Exception as exc:
        print(f"Warning: Sircon fetch failed ({exc}). Continuing with local cleanup only.")

    audit_log: List[Dict] = []

    # 2. Clean & Enrich Brokers in Supabase
    brokers = fetch_leads_by_persona("broker")
    print(f"Evaluating {len(brokers)} broker records in Supabase...")
    cleaned_brokers = 0

    for lead in brokers:
        updates: Dict[str, str] = {}
        raw_first = (lead.get("first_name") or "").strip()
        raw_last = (lead.get("last_name") or "").strip()
        existing_email = (lead.get("email") or "").strip().lower()
        existing_domain = (lead.get("domain") or "").strip().lower()
        is_warm = existing_email in warm_emails

        # Fix SOS corporate title sitting in first_name without putting a bare surname in first_name
        if raw_first.upper() in OFFICER_TITLES:
            if " " in raw_last and raw_last.upper() != "NAN":
                parts = raw_last.split()
                updates["first_name"] = parts[0].title()
                updates["last_name"] = " ".join(parts[1:]).title()
            else:
                updates["first_name"] = ""
                if raw_last.upper() == "NAN":
                    updates["last_name"] = ""

        comp_raw = lead.get("company_name") or ""
        cleaned_comp = clean_company_name(comp_raw)
        if cleaned_comp and cleaned_comp != comp_raw:
            updates["company_name"] = cleaned_comp

        comp_key = normalize_company_key(cleaned_comp or comp_raw)
        match = domain_map.get(comp_key)

        # Strip free-mail domain if previously saved as corporate domain
        if existing_domain in FREE_EMAIL_DOMAINS:
            updates["domain"] = match["domain"] if (match and match["domain"]) else ""
        elif match and match["domain"] and not existing_domain:
            updates["domain"] = match["domain"]

        # Only populate email when missing (and never overwrite a warm clicker or valid existing email)
        if not is_valid_email(existing_email) and not is_warm and match:
            if is_valid_email(match.get("email")):
                updates["email"] = match["email"]
            elif allow_guessed_email and match.get("domain"):
                candidate_first = updates.get("first_name", raw_first).lower()
                if candidate_first and candidate_first != "nan" and candidate_first.isalpha():
                    updates["email"] = f"{candidate_first}@{match['domain']}"

        target_email = updates.get("email", existing_email)
        target_first = updates.get("first_name", raw_first)
        aligned_first = align_first_name(target_first, target_email)
        if aligned_first != target_first:
            updates["first_name"] = aligned_first

        # Drop no-op updates
        updates = {k: v for k, v in updates.items() if (lead.get(k) or "") != v}

        if updates:
            audit_log.append({"persona": "broker", "id": lead["id"], "email": existing_email, "updates": updates})
            if apply_changes:
                supabase.table("leads").update(updates).eq("id", lead["id"]).execute()
            cleaned_brokers += 1

    # 3. Clean Fleet Owners in Supabase
    fleets = fetch_leads_by_persona("fleet")
    print(f"Evaluating {len(fleets)} fleet records in Supabase...")
    cleaned_fleets = 0

    for lead in fleets:
        updates = {}
        comp_raw = lead.get("company_name") or ""
        cleaned_comp = clean_company_name(comp_raw)
        if cleaned_comp and cleaned_comp != comp_raw:
            updates["company_name"] = cleaned_comp

        hook_raw = lead.get("top_recall_hook") or ""
        cleaned_hook = (
            hook_raw.replace("â€”", "-")
            .replace("â€“", "-")
            .replace("—", "-")
            .replace("–", "-")
        )
        if cleaned_hook != hook_raw:
            updates["top_recall_hook"] = cleaned_hook

        email = (lead.get("email") or "").strip().lower()
        raw_first = (lead.get("first_name") or "").strip()
        aligned_first = align_first_name(raw_first, email)
        if aligned_first != raw_first:
            updates["first_name"] = aligned_first

        updates = {k: v for k, v in updates.items() if (lead.get(k) or "") != v}

        if updates:
            audit_log.append({"persona": "fleet", "id": lead["id"], "email": email, "updates": updates})
            if apply_changes:
                supabase.table("leads").update(updates).eq("id", lead["id"]).execute()
            cleaned_fleets += 1

    out_dir = Path(__file__).resolve().parent / "audit_logs"
    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    log_file = out_dir / f"clean_and_enrich_{stamp}.json"
    log_file.write_text(json.dumps(audit_log, indent=2), encoding="utf-8")

    mode = "APPLIED" if apply_changes else "DRY-RUN (no DB writes)"
    print(
        f"✓ [{mode}] Broker rows to update: {cleaned_brokers} | "
        f"Fleet rows to update: {cleaned_fleets} | Diff saved to: {log_file}"
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Clean and enrich RecallLogic broker & fleet leads.")
    parser.add_argument("--apply", action="store_true", help="Commit updates to Supabase.")
    parser.add_argument(
        "--allow-guessed-email",
        action="store_true",
        help="Allow first@domain fallback ONLY when lead has no email and Sircon has no direct email.",
    )
    args = parser.parse_args()
    clean_and_enrich(apply_changes=args.apply, allow_guessed_email=args.allow_guessed_email)