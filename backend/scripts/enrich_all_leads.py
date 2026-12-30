from datetime import datetime, timezone
import os
import re
import urllib.parse
import pandas as pd
import requests
from supabase import Client, create_client

# Environment / API Credentials
SUPABASE_URL = os.environ.get("SUPABASE_URL", "https://YOUR_SUPABASE_PROJECT.supabase.co")
SUPABASE_KEY = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "YOUR_SUPABASE_SERVICE_ROLE_KEY")
MILLIONVERIFIER_API_KEY = os.environ.get("MILLIONVERIFIER_API_KEY", "YOUR_MILLIONVERIFIER_API_KEY")

# Catch-all & domain-diversity controls for sustainable broker enrichment
ALLOW_CATCH_ALL_BROKERS = os.getenv("ALLOW_CATCH_ALL_BROKERS", "true").strip().lower() in {"1", "true", "yes"}
CATCH_ALL_MIN_SCORE = int(os.getenv("CATCH_ALL_MIN_SCORE", "70"))
CATCH_ALL_MAX_PER_RUN = int(os.getenv("CATCH_ALL_BROKER_CAP", "5"))
BROKER_DOMAIN_CAP = int(os.getenv("BROKER_DOMAIN_CAP", "2"))

# Sircon Master Google Sheet (Domain Mapping Engine)
SHEET_ID = "1Gv4IxaeNNcmTZaxhhd65E3ND7Q12SkRJxlnp0L2KIsU"
GOOGLE_SHEET_CSV_URL = f"https://docs.google.com/spreadsheets/d/{SHEET_ID}/export?format=csv"

# Generic webmail providers to exclude from domain-level candidate generation
GENERIC_DOMAINS = {
    "msn.com",
    "gmail.com",
    "yahoo.com",
    "hotmail.com",
    "aol.com",
    "outlook.com",
    "comcast.net",
    "sbcglobal.net",
    "icloud.com",
}

supabase: Client = create_client(SUPABASE_URL, SUPABASE_KEY)


def _to_int_score(raw_score) -> int:
    try:
        return int(round(float(raw_score)))
    except (TypeError, ValueError):
        return 0


def verify_email_millionverifier(email, catch_all_remaining=0):
    """
    Calls MillionVerifier Single Email API.
    Returns (is_valid, result, score_int, used_catch_all).
    """
    if not email or "@" not in email:
        return False, "invalid", 0, False

    encoded_email = urllib.parse.quote(email.strip().lower(), safe="")
    url = (
        f"https://api.millionverifier.com/api/v3/single"
        f"?api_key={MILLIONVERIFIER_API_KEY}&email={encoded_email}"
    )
    try:
        res = requests.get(url, timeout=8)
        if res.status_code == 200:
            data = res.json()
            result = str(data.get("result", "unknown")).lower()
            score = _to_int_score(data.get("quality_score", 0))

            if result == "ok":
                return True, result, score, False

            if (
                result == "catch_all"
                and ALLOW_CATCH_ALL_BROKERS
                and score >= CATCH_ALL_MIN_SCORE
                and catch_all_remaining > 0
            ):
                return True, result, score, True

            return False, result, score, False
    except Exception:
        print(f"    ⏳ Timeout / Error on {email} - skipping candidate.")

    return False, "error", 0, False


def generate_domain_from_company(company_name):
    """Generates a cleaned domain guess based on the company name."""
    clean_name = re.sub(
        r"(?i)\b(llc|inc|corp|corporation|group|agency|services|insurance)\b",
        "",
        company_name,
    )
    clean_name = re.sub(r"[^\w\s]", "", clean_name).strip().replace(" ", "")
    if clean_name:
        return f"{clean_name.lower()}.com"
    return None


def generate_email_permutations(first_name, last_name, domain):
    """Generates candidate email permutations for verification."""
    patterns = []
    if not domain:
        return patterns

    dom = domain.lower().replace("http://", "").replace("https://", "").replace("www.", "").strip("/")

    # Skip generic email domains from candidate pattern generation
    if dom in GENERIC_DOMAINS:
        return []

    if first_name and last_name:
        fn = re.sub(r"[^\w]", "", str(first_name).lower())
        ln = re.sub(r"[^\w]", "", str(last_name).lower())
        if fn and ln:
            patterns.append(f"{fn}.{ln}@{dom}")
            patterns.append(f"{fn[0]}{ln}@{dom}")
            patterns.append(f"{fn}@{dom}")

    elif first_name:
        fn = re.sub(r"[^\w]", "", str(first_name).lower())
        if fn:
            patterns.append(f"{fn}@{dom}")

    # Standard fallback agency patterns
    patterns.append(f"info@{dom}")
    patterns.append(f"contact@{dom}")

    return patterns


def enrich_brokers_and_verify():
    print("=== STEP 1: Matching Domains from Sircon Master Sheet ===")
    domain_map = {}
    try:
        df_sircon = pd.read_csv(GOOGLE_SHEET_CSV_URL)
        df_sircon.columns = [col.strip().lower() for col in df_sircon.columns]

        name_col = next((c for c in df_sircon.columns if "name" in c or "agency" in c), df_sircon.columns[0])
        email_col = next((c for c in df_sircon.columns if "email" in c or "domain" in c), None)

        if email_col:
            for _, row in df_sircon.iterrows():
                comp = str(row[name_col]).strip().upper()
                email = str(row[email_col]).strip()
                if "@" in email:
                    dom = email.split("@")[-1].lower()
                    domain_map[comp] = dom

        print(f"Read {len(df_sircon)} rows from Sircon Google Sheet.")
        print(f"Mapped {len(domain_map)} direct domains/emails from Sircon Sheet.")
    except Exception as e:
        print(f"⚠️ Could not load Sircon Sheet: {e}")

    # Fetch commercial brokers with missing emails or pending QC status
    brokers = []
    try:
        res = (
            supabase.table("leads")
            .select("*")
            .eq("lead_type", "commercial_broker")
            .neq("qc_status", "rejected")
            .execute()
        )
        brokers = res.data or []
    except Exception as e:
        print(f"❌ Connection Error accessing Supabase: {e}")
        print("Please check your SUPABASE_URL in .env and verify internet connectivity.")
        return

    print(f"Processing {len(brokers)} commercial brokers in Supabase...")

    verified_count = 0
    catch_all_used = 0
    domain_counts = {}

    for broker in brokers:
        # If already approved and email present, skip
        if broker.get("qc_status") == "approved" and broker.get("email"):
            continue

        company = str(broker.get("company_name", "")).strip().upper()
        domain = broker.get("domain")

        # Check domain map from Sircon sheet if missing
        if not domain and company in domain_map:
            domain = domain_map[company]

        # Generate domain guess if still missing
        if not domain and broker.get("company_name"):
            domain = generate_domain_from_company(broker["company_name"])

        if not domain:
            continue

        # Check if domain itself is a generic domain
        dom_clean = domain.lower().replace("http://", "").replace("https://", "").replace("www.", "").strip("/")
        if dom_clean in GENERIC_DOMAINS:
            continue

        if BROKER_DOMAIN_CAP > 0 and domain_counts.get(dom_clean, 0) >= BROKER_DOMAIN_CAP:
            print(f"  ↷ Domain cap reached ({dom_clean}) for {broker.get('company_name')} - deferring.")
            continue

        # Generate candidate permutations
        candidates = generate_email_permutations(
            broker.get("first_name"), broker.get("last_name"), dom_clean
        )

        verified_email = None
        verified_result = None
        verified_score = 0
        used_catch_all = False
        catch_all_remaining = max(0, CATCH_ALL_MAX_PER_RUN - catch_all_used)

        for candidate in candidates:
            is_valid, mv_res, score, is_ca = verify_email_millionverifier(
                candidate, catch_all_remaining=catch_all_remaining
            )
            if is_valid:
                verified_email = candidate
                verified_result = mv_res
                verified_score = score
                used_catch_all = is_ca
                break

        # Safely verify and update in Supabase
        if verified_email:
            try:
                # Check if email is already assigned to another lead to prevent unique key violations
                existing = (
                    supabase.table("leads")
                    .select("id")
                    .eq("email", verified_email)
                    .execute()
                )
                if existing.data and existing.data[0]["id"] != broker["id"]:
                    print(
                        f"   ⚠️ Skipping {verified_email} (already assigned to another lead)"
                    )
                    continue

                now_iso = datetime.now(timezone.utc).isoformat()
                update_payload = {
                    "email": verified_email,
                    "domain": dom_clean,
                    "qc_status": "approved",
                    "mv_result": verified_result,
                    "mv_score": int(verified_score),
                    "mv_verified_at": now_iso,
                    "health_status": "ready_to_contact",
                    "campaign_status": "staged",
                }

                # Update Supabase lead record
                (
                    supabase.table("leads")
                    .update(update_payload)
                    .eq("id", broker["id"])
                    .execute()
                )

                verified_count += 1
                domain_counts[dom_clean] = domain_counts.get(dom_clean, 0) + 1
                if used_catch_all:
                    catch_all_used += 1

                tag = "catch_all" if used_catch_all else "ok"
                print(
                    f"  ✓ [{verified_count}] Approved ({tag}, score={verified_score}): "
                    f"{verified_email} ({broker['company_name']})"
                )
            except Exception as e:
                print(
                    f"   ⚠️ Could not assign {verified_email} to {broker['company_name']}: {e}"
                )
                continue


if __name__ == "__main__":
    enrich_brokers_and_verify()