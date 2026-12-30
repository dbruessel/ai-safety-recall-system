import os
from typing import Dict, List
from dotenv import load_dotenv
from supabase import Client, create_client

load_dotenv()

SUPABASE_URL = os.getenv("SUPABASE_URL")
SUPABASE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SUPABASE_KEY")
if not SUPABASE_URL or not SUPABASE_KEY:
    raise RuntimeError(
        "Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in environment."
    )

supabase: Client = create_client(SUPABASE_URL, SUPABASE_KEY)

# Accept both fleet naming conventions so older and newer scripts interoperate cleanly
VALID_SEGMENTS = {
    "commercial_broker",
    "commercial_fleet",
    "fleet_owner",
    "cri_inspector",
}


def stage_leads(leads: List[Dict], segment: str) -> int:
    if segment not in VALID_SEGMENTS:
        raise ValueError(
            f"Invalid segment '{segment}'. Must be one of {VALID_SEGMENTS}"
        )
    if not leads:
        return 0

    clean_records: List[Dict] = []
    seen_emails = set()

    for lead in leads:
        email = str(lead.get("email", "")).strip().lower()
        if not email or "@" not in email or email in seen_emails:
            continue
        seen_emails.add(email)

        mv_status = str(lead.get("mv_result", "unknown")).strip().lower()
        # Do not stage transient API failures; let the next run retry them
        if mv_status in {"error", "unknown", ""}:
            continue

        is_ok = mv_status == "ok"

        clean_records.append(
            {
                "first_name": (lead.get("first_name") or "").strip().title(),
                "last_name": (lead.get("last_name") or "").strip().title(),
                "company_name": (lead.get("company_name") or "").strip(),
                "email": email,
                "phone": (lead.get("phone") or "").strip(),
                "job_title": (lead.get("job_title") or "").strip(),
                "city": (lead.get("city") or "Las Vegas").strip().title(),
                "state": (lead.get("state") or "NV").strip().upper(),
                "domain": email.split("@")[-1],
                "lead_type": segment,
                "health_status": "ready_to_contact" if is_ok else "do_not_contact",
                "qc_status": "approved" if is_ok else "rejected",
                "campaign_status": "staged",
                "mv_result": mv_status,
                "pushed_to_instantly": False,
            }
        )

    if not clean_records:
        print(f"[*] No definitive MillionVerifier records to stage for '{segment}'.")
        return 0

    # ignore_duplicates=True prevents resetting pushed_to_instantly=True on existing contacts
    response = (
        supabase.table("leads")
        .upsert(clean_records, on_conflict="email", ignore_duplicates=True)
        .execute()
    )

    err = getattr(response, "error", None)
    if err:
        raise RuntimeError(f"Supabase leads upsert failed for '{segment}': {err}")

    print(f"[+] Successfully staged {len(clean_records)} leads for '{segment}'.")
    return len(clean_records)
```[cite: 5]

This keeps `"campaign_status": "staged"` as a single literal and checks `response.error` before reporting success[cite: 5]. Note that in `supabase-py` v2, PostgREST errors usually raise `APIError` directly on `.execute()`, so the `getattr(..., "error", None)` check acts as an extra safeguard if a client version surfaces an error attribute instead.