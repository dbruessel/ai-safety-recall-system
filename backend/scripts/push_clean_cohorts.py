import argparse
import hashlib
import os
import re
import time
import urllib.parse
from typing import Dict, List, Optional, Tuple

import requests
from dotenv import load_dotenv

load_dotenv()

SUPABASE_URL = os.getenv("SUPABASE_URL", "https://ygbniurcvparmwfaqrtg.supabase.co").rstrip("/")
SUPABASE_SERVICE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY")
MILLIONVERIFIER_API_KEY = os.getenv("MILLIONVERIFIER_API_KEY")
INSTANTLY_API_KEY = os.getenv("INSTANTLY_API_KEY")

if not SUPABASE_SERVICE_KEY:
    raise ValueError("Missing SUPABASE_SERVICE_ROLE_KEY. Check your backend/.env file.")
if not INSTANTLY_API_KEY:
    raise ValueError("Missing INSTANTLY_API_KEY. Check your backend/.env file.")
if not MILLIONVERIFIER_API_KEY:
    raise ValueError("Missing MILLIONVERIFIER_API_KEY. Check your backend/.env file.")

CAMPAIGN_A_ENTERPRISE_FLEETS = os.getenv(
    "INSTANTLY_CAMPAIGN_A_ID", "0a1d7fef-9ad5-4b2f-983e-866e04dea218"
)
CAMPAIGN_BROKER = os.getenv(
    "INSTANTLY_CAMPAIGN_B_ID", "9ae676a7-a882-4ac5-92b0-12b24b2974d9"
)
CAMPAIGN_C_MGA = os.getenv(
    "INSTANTLY_CAMPAIGN_C_ID", "92d0c185-8436-4600-be9c-94576839782d"
)
CAMPAIGN_D_REGIONAL_FLEETS = os.getenv(
    "INSTANTLY_CAMPAIGN_D_ID", "1ee7edf4-45f1-4827-9bf2-3db987d86b19"
)

PAUSE_CAMPAIGN_A = os.getenv("PAUSE_CAMPAIGN_A", "false").strip().lower() in {"1", "true", "yes"}
PAUSE_CAMPAIGN_C = os.getenv("PAUSE_CAMPAIGN_C", "false").strip().lower() in {"1", "true", "yes"}

ALLOW_CATCHALL_BROKERS = os.getenv("ALLOW_CATCHALL_BROKERS", "false").strip().lower() in {"1", "true", "yes"}
ALLOW_CATCHALL_MGAS = os.getenv("ALLOW_CATCHALL_MGAS", "false").strip().lower() in {"1", "true", "yes"}
EXPERIMENT_ID = os.getenv("AB_EXPERIMENT_ID", "2027_01_04_relaunch_ab")
VARIANT_VERSION = os.getenv("AB_VARIANT_VERSION", "v1_2027_01_04")

# Enum-safe defaults matching public.leads enums (lead_health_status & lead_stage)
HEALTH_READY = os.getenv("LEAD_HEALTH_READY", "ready_to_contact")
HEALTH_ENROLLED = os.getenv("LEAD_HEALTH_ENROLLED", "active_sequence")
HEALTH_QUARANTINED = os.getenv("LEAD_HEALTH_QUARANTINED", "unverified")
HEALTH_DNC = os.getenv("LEAD_HEALTH_DNC", "do_not_contact")
STAGE_STAGED = os.getenv("LEAD_STAGE_STAGED", "staged")
STAGE_ACTIVE = os.getenv("LEAD_STAGE_ACTIVE", "in_campaign")
WRITE_NEW_LEAD_COLUMNS = os.getenv("WRITE_NEW_LEAD_COLUMNS", "true").strip().lower() in {"1", "true", "yes"}

SUPA_HEADERS = {
    "apikey": SUPABASE_SERVICE_KEY,
    "Authorization": f"Bearer {SUPABASE_SERVICE_KEY}",
    "Content-Type": "application/json",
    "Prefer": "return=minimal",
}

GENERIC_INBOXES = {
    "admin", "dispatch", "accounting", "accounts", "info", "ap", "acctg",
    "apinvoices", "contact", "order", "orders", "purchasing", "sales",
    "office", "officemngr", "truckshop", "fleet", "pallets", "hotshot",
    "truckmasterschool", "reliablecarriers", "inquiries", "billing",
    "service", "support", "help", "operations", "ops", "quote", "hr",
    "compliance", "staff", "maintenance", "hq", "towing", "safety",
    "accredited", "vegatrucking", "ustransport", "gm", "josechvz",
}

COMMON_SHORT_NAMES = {
    "mike", "carrie", "jennifer", "tom", "ryan", "sandra", "scott", "todd",
    "ron", "pat", "moe", "edwin", "jeff", "amber", "donnie", "ken", "chris",
    "paul", "rigo", "joe", "ray", "tyler", "debbie", "brent", "sara", "dani",
    "elisa", "jenny", "kevin", "tanya", "john", "becky", "tina", "dain", "wes",
    "natasia", "brian", "chad", "dave", "dan", "steve", "mark", "greg", "lisa",
    "katelin", "leo", "laurent", "beth", "dustin", "collin", "amy", "nicole",
    "margie", "manuel", "linda", "emily", "martin", "michael", "max", "glenna",
    "jodi", "tara", "glenn", "jim", "randy", "mary", "ashley", "karen",
    "william", "kaitlyn", "haley", "moti", "nancy", "katie", "marybeth", "tanner",
    "joann", "david", "troy", "meghan", "laurie", "ed", "adrienne", "justin",
    "shawna", "cortney", "wayne", "eric", "benji", "pamela", "rick",
}

NICKNAMES = {
    "thomas": ["tom", "tommy"],
    "william": ["will", "bill", "billy"],
    "robert": ["rob", "bob", "bobby"],
    "richard": ["rick", "rich", "dick"],
    "james": ["jim", "jimmy", "jamie"],
    "joseph": ["joe", "joey"],
    "michael": ["mike"],
    "edward": ["ed", "eddie"],
    "charles": ["charlie", "chuck"],
    "christopher": ["chris"],
    "daniel": ["dan", "danny"],
    "matthew": ["matt"],
    "anthony": ["tony"],
    "stephen": ["steve"],
    "steven": ["steve"],
    "kenneth": ["ken", "kenny"],
    "timothy": ["tim"],
    "jeffrey": ["jeff"],
    "gregory": ["greg"],
    "ronald": ["ron"],
    "donald": ["don"],
    "douglas": ["doug"],
    "lawrence": ["larry"],
    "phillip": ["phil"],
    "patrick": ["pat"],
    "benjamin": ["ben"],
    "jonathan": ["jon"],
    "katherine": ["katie", "kathy", "kate"],
    "elizabeth": ["beth", "liz"],
    "margaret": ["margie", "meg", "peggy"],
    "susan": ["sue", "susie"],
    "patricia": ["pat", "patty", "trish"],
    "jennifer": ["jen", "jenny"],
}


def is_generic_role_email(email: str) -> bool:
    if not email or "@" not in email:
        return True
    local = email.split("@")[0].lower().strip()
    if local in GENERIC_INBOXES:
        return True
    if re.search(
        r"transport|dispatch|safety|trucking|info|office|admin|fleet|logistics|accounting|billing|compliance|apinvoices|acctg",
        local,
    ):
        return True
    return False


def clean_email(raw_email: str) -> str:
    if not raw_email:
        return ""
    first_candidate = raw_email.replace(";", "/").replace(",", "/").split("/")[0].strip().lower()
    cleaned = first_candidate.rstrip(".;, ")
    if not re.match(r"^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$", cleaned):
        return ""
    if re.search(r"@(?:gmail|yahoo|hotmail|outlook)\.co$", cleaned, re.IGNORECASE):
        return ""
    return cleaned


def clean_company_name(name: str) -> str:
    if not name or str(name).strip().lower() == "nan":
        return ""
    s = str(name).strip()
    s = re.sub(r"'S", "'s", s)
    for pat, rep in [
        (r"Llc", "LLC"),
        (r"Usa", "USA"),
        (r"Lp", "LP"),
        (r"Llp", "LLP"),
        (r"Pllc", "PLLC"),
    ]:
        s = re.sub(pat, rep, s)
    return re.sub(r"\s+", " ", s).strip()


def extract_names(first_name: str, last_name: str, email: str) -> Tuple[str, str]:
    fn = (first_name or "").strip().title()
    ln = (last_name or "").strip().title()
    if ln.lower() == "nan":
        ln = ""

    if not email or "@" not in email or is_generic_role_email(email):
        return "", ""

    local = email.split("@")[0].lower().strip()

    if fn and fn.lower() != "nan":
        fn_lower = fn.lower()
        if fn_lower in local or (len(fn_lower) >= 3 and fn_lower[:3] in local):
            return fn, ln
        for full_n, nicks in NICKNAMES.items():
            if fn_lower == full_n and any(nk in local for nk in nicks):
                return fn, ln
            if fn_lower in nicks and (full_n in local or any(nk in local for nk in nicks)):
                return fn, ln

    for sep in [".", "_", "-"]:
        if sep in local:
            parts = local.split(sep)
            if len(parts) >= 2 and parts[0].isalpha() and parts[1].isalpha():
                if len(parts[0]) == 1:
                    return "", parts[1].title()
                return parts[0].title(), parts[1].title()

    first_token = re.split(r"[._\-0-9]", local)[0]
    if first_token in COMMON_SHORT_NAMES:
        return first_token.title(), ""
    if local.isalpha() and len(local) <= 4:
        return local.title(), ""

    return "", ""


def parse_int_score(raw_score: str) -> Optional[int]:
    if not raw_score:
        return None
    digits = re.findall(r"-?\d+", str(raw_score))
    if not digits:
        return None
    try:
        return int(digits[0])
    except ValueError:
        return None


def assign_ab_variant(lead: Dict, campaign_code: str) -> str:
    existing = (lead.get("ab_variant") or "").strip().upper()
    if existing in {"A", "B"}:
        return existing
    cv = lead.get("custom_variables") or {}
    if isinstance(cv, dict):
        cv_var = str(cv.get("ab_variant") or "").strip().upper()
        if cv_var in {"A", "B"}:
            return cv_var
    key = f"{EXPERIMENT_ID}:{campaign_code}:{lead.get('id') or lead.get('email', '')}".encode("utf-8")
    digest = hashlib.sha256(key).digest()
    return "A" if (digest[0] % 2 == 0) else "B"


def classify_reach_tier(lead: Dict, default_tier: str) -> Tuple[str, str]:
    cv = lead.get("custom_variables") if isinstance(lead.get("custom_variables"), dict) else {}
    vin = str(lead.get("vin") or cv.get("vin") or "").strip()
    hook = str(lead.get("top_recall_hook") or cv.get("top_recall_hook") or "").strip()
    if vin or hook:
        return "vin_matched", "pre_enriched"
    dot = str(lead.get("dot_number") or cv.get("dot_number") or "").strip()
    if dot:
        return "dot_discovery", "none"
    return default_tier, "none"


def verify_email_mv(email: str) -> Tuple[str, str]:
    mv_url = (
        f"https://api.millionverifier.com/api/v3/"
        f"?api={MILLIONVERIFIER_API_KEY}&email={urllib.parse.quote(email)}&timeout=10"
    )
    try:
        mv_res = requests.get(mv_url, timeout=12).json()
        mv_status = str(mv_res.get("result", "error")).strip().lower()
        mv_score = str(mv_res.get("quality") or mv_res.get("credits") or "")
        return mv_status, mv_score
    except Exception:
        return "error", ""


def push_lead_to_instantly(
    campaign_id: str,
    email: str,
    first_name: str,
    last_name: str,
    company: str,
    custom_vars: Dict[str, str],
) -> bool:
    url = "https://api.instantly.ai/api/v2/leads/add"
    headers = {
        "Authorization": f"Bearer {INSTANTLY_API_KEY}",
        "Content-Type": "application/json",
    }
    payload = {
        "campaign_id": campaign_id,
        "skip_if_in_workspace": True,
        "leads": [
            {
                "email": email.strip().lower(),
                "first_name": first_name or "",
                "last_name": last_name or "",
                "company_name": company or "",
                "custom_variables": custom_vars,
            }
        ],
    }

    for attempt in range(3):
        try:
            res = requests.post(url, json=payload, headers=headers, timeout=15)
            if res.status_code in (200, 201):
                return True
            if res.status_code == 429:
                wait_s = 2 ** (attempt + 1)
                print(f"    [429 Rate Limit] Backing off {wait_s}s...")
                time.sleep(wait_s)
                continue
            print(f"    Instantly HTTP {res.status_code}: {res.text[:200]}")
            return False
        except Exception as exc:
            print(f"    Instantly POST error: {exc}")
            time.sleep(1)
    return False


def upsert_enrollment(
    lead_id: str,
    campaign_code: str,
    ab_variant: str,
    status: str = "active",
    dry_run: bool = False,
) -> None:
    if dry_run or not lead_id:
        return
    url = f"{SUPABASE_URL}/rest/v1/campaign_enrollments?on_conflict=lead_id,campaign_code"
    headers = {**SUPA_HEADERS, "Prefer": "resolution=merge-duplicates,return=minimal"}
    payload = {
        "lead_id": lead_id,
        "campaign_code": campaign_code,
        "ab_variant": ab_variant,
        "variant_version": VARIANT_VERSION,
        "status": status,
    }
    try:
        res = requests.post(url, json=payload, headers=headers, timeout=10)
        if res.status_code not in (200, 201, 204):
            print(f"    [Warn] campaign_enrollments upsert {res.status_code}: {res.text[:140]}")
    except Exception as exc:
        print(f"    [Warn] campaign_enrollments error: {exc}")


def merge_custom_variables(lead: Dict, updates: Dict) -> Dict:
    existing = lead.get("custom_variables")
    merged = dict(existing) if isinstance(existing, dict) else {}
    merged.update(updates)
    return merged


def build_quarantine_metadata(lead: Dict, mv_status: str, mv_score: str = "") -> Dict:
    now_iso = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    payload: Dict = {
        "mv_quarantined": True,
        "mv_status": mv_status,
        "quarantined_at": now_iso,
    }
    if mv_score:
        payload["mv_score_raw"] = mv_score
    return merge_custom_variables(lead, payload)


def process_fleets(limit: int = 100, offset: int = 0, dry_run: bool = False) -> None:
    print("--- 1. Verifying & Routing Fleets (25+ Units -> Campaign A | 5-24 Units -> Campaign D) ---")
    if PAUSE_CAMPAIGN_A:
        print("    [Note] PAUSE_CAMPAIGN_A=true -> 25+ unit fleets will be verified & held.")

    fleet_query_url = (
        f"{SUPABASE_URL}/rest/v1/leads?"
        f"lead_type=eq.fleet_owner"
        f"&pushed_to_instantly=eq.false"
        f"&or=(health_status.is.null,health_status.neq.{HEALTH_DNC})"
        f"&email=not.is.null"
        f"&order=id.asc"
        f"&offset={offset}"
        f"&limit={limit}"
    )
    res = requests.get(fleet_query_url, headers=SUPA_HEADERS, timeout=15)
    if res.status_code != 200:
        print(f"Error fetching fleets ({res.status_code}): {res.text}")
        return

    fleets: List[Dict] = res.json()
    print(f"Found {len(fleets)} eligible unpushed fleet leads (offset={offset}, limit={limit}).")

    for lead in fleets:
        patch_url = f"{SUPABASE_URL}/rest/v1/leads?id=eq.{lead['id']}"
        email = clean_email(lead.get("email"))
        if not email or is_generic_role_email(email):
            print(f"  [✗ Excluded invalid/role email]: {lead.get('email')}")
            if not dry_run:
                requests.patch(
                    patch_url,
                    json={
                        "health_status": HEALTH_DNC,
                        "campaign_status": STAGE_STAGED,
                        "custom_variables": merge_custom_variables(lead, {"exclusion_reason": "invalid_or_role_email"}),
                    },
                    headers=SUPA_HEADERS,
                    timeout=10,
                )
            continue

        mv_status = (lead.get("mv_result") or "").strip().lower()
        mv_score_raw = ""
        if not mv_status or mv_status in {"error", "unknown"}:
            if dry_run:
                print(f"  [DRY-RUN] Would verify & route fleet email: {email}")
                continue
            mv_status, mv_score_raw = verify_email_mv(email)
            if mv_status in {"error", "unknown"}:
                print(f"  [! Transient MV result '{mv_status}' — skipping for retry]: {email}")
                continue
            patch_body: Dict = {
                "mv_result": mv_status,
                "mv_verified_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "health_status": HEALTH_READY if mv_status == "ok" else HEALTH_QUARANTINED,
                "custom_variables": (
                    merge_custom_variables(lead, {"mv_quarantined": False, "mv_status": mv_status, "mv_score_raw": mv_score_raw})
                    if mv_status == "ok"
                    else build_quarantine_metadata(lead, mv_status, mv_score_raw)
                ),
            }
            parsed_score = parse_int_score(mv_score_raw)
            if parsed_score is not None:
                patch_body["mv_score"] = parsed_score
            requests.patch(patch_url, json=patch_body, headers=SUPA_HEADERS, timeout=10)
            time.sleep(0.2)

        if mv_status != "ok":
            print(f"  [⏸ Quarantined Fleet ({mv_status})]: {email}")
            if not dry_run:
                requests.patch(
                    patch_url,
                    json={
                        "health_status": HEALTH_QUARANTINED,
                        "campaign_status": STAGE_STAGED,
                        "custom_variables": build_quarantine_metadata(lead, mv_status, mv_score_raw),
                    },
                    headers=SUPA_HEADERS,
                    timeout=10,
                )
            continue

        fleet_units = int(lead.get("fleet_size") or lead.get("estimated_fleet_size") or 0)
        if fleet_units >= 25:
            if PAUSE_CAMPAIGN_A:
                print(f"  [⏸ Held for Campaign A (units={fleet_units})]: {email}")
                continue
            target_campaign = CAMPAIGN_A_ENTERPRISE_FLEETS
            campaign_code = "A"
            utm_camp = "campaign_a_enterprise_fleets"
            cohort_label = "Campaign A (25+)"
        else:
            target_campaign = CAMPAIGN_D_REGIONAL_FLEETS
            campaign_code = "D"
            utm_camp = "campaign_d_regional_fleets"
            cohort_label = "Campaign D (5-24)"

        ab_variant = assign_ab_variant(lead, campaign_code)
        reach_tier, vin_source = classify_reach_tier(lead, "dot_discovery")
        first_name, last_name = extract_names(lead.get("first_name"), lead.get("last_name"), email)
        company = clean_company_name(lead.get("company_name")) or "Fleet Operator"
        cv = lead.get("custom_variables") if isinstance(lead.get("custom_variables"), dict) else {}
        recall_hook = str(lead.get("top_recall_hook") or cv.get("top_recall_hook") or "").replace("—", "-")
        dot_fallback = str(lead.get("dot_number") or cv.get("dot_number") or company)
        encoded_company = urllib.parse.quote(company, safe="")
        encoded_email = urllib.parse.quote(email, safe="")

        sandbox_url = (
            f"https://recalllogic.ai/fleet?demo=true"
            f"&org={encoded_company}&company={encoded_company}&email={encoded_email}"
            f"&utm_source=instantly&utm_medium=email&utm_campaign={utm_camp}&ab_variant={ab_variant}"
        )

        custom_vars = merge_custom_variables(
            lead,
            {
                "id": str(lead["id"]),
                "job_title": lead.get("job_title") or "Fleet Safety Manager",
                "phone": lead.get("phone") or "",
                "city": lead.get("city") or "",
                "state": lead.get("state") or "",
                "fleet_size": str(fleet_units) if fleet_units else "",
                "dot_fallback": dot_fallback,
                "reach_tier": reach_tier,
                "vin_source": vin_source,
                "ab_variant": ab_variant,
                "experiment_id": EXPERIMENT_ID,
                "top_recall_hook": recall_hook,
                "encoded_sandbox_url": sandbox_url,
                "lead_type": "fleet_owner",
                "mv_quarantined": False,
                "mv_status": mv_status,
            },
        )

        if dry_run:
            print(
                f"  [DRY-RUN -> {cohort_label} | Var {ab_variant} | {reach_tier}] "
                f"{email} ({first_name or 'there'}) -> {sandbox_url}"
            )
            continue

        success = push_lead_to_instantly(
            target_campaign, email, first_name, last_name, company, custom_vars
        )
        if success:
            patched_first = first_name or (lead.get("first_name") or "")
            lead_patch: Dict = {
                "pushed_to_instantly": True,
                "instantly_campaign_id": target_campaign,
                "health_status": HEALTH_ENROLLED,
                "campaign_status": STAGE_ACTIVE,
                "first_name": patched_first,
                "company_name": company,
                "custom_variables": custom_vars,
            }
            if WRITE_NEW_LEAD_COLUMNS:
                lead_patch["ab_variant"] = ab_variant
                lead_patch["reach_tier"] = reach_tier
            requests.patch(patch_url, json=lead_patch, headers=SUPA_HEADERS, timeout=10)
            upsert_enrollment(str(lead["id"]), campaign_code, ab_variant, status="active")
            name_str = f" ({first_name} {last_name})".strip() if (first_name or last_name) else " (Fallback: there)"
            print(f"  [✓ {cohort_label} | Var {ab_variant} Synced]: {email}{name_str} -> {company}")
        else:
            print(f"  [✗ Fleet Push Failed]: {email}")

        time.sleep(0.2)


def process_brokers(limit: int = 50, offset: int = 0, dry_run: bool = False) -> None:
    print("\n--- 2. Verifying & Pushing Commercial Brokers -> Campaign B ---")
    broker_query_url = (
        f"{SUPABASE_URL}/rest/v1/leads?"
        f"lead_type=eq.commercial_broker"
        f"&pushed_to_instantly=eq.false"
        f"&or=(health_status.is.null,health_status.neq.{HEALTH_DNC})"
        f"&email=not.is.null"
        f"&order=id.asc"
        f"&offset={offset}"
        f"&limit={limit}"
    )
    res = requests.get(broker_query_url, headers=SUPA_HEADERS, timeout=15)
    if res.status_code != 200:
        print(f"Error fetching brokers ({res.status_code}): {res.text}")
        return

    brokers: List[Dict] = res.json()
    print(f"Found {len(brokers)} eligible unpushed commercial brokers (offset={offset}, limit={limit}).")

    for lead in brokers:
        patch_url = f"{SUPABASE_URL}/rest/v1/leads?id=eq.{lead['id']}"
        email = clean_email(lead.get("email"))
        if not email or is_generic_role_email(email):
            print(f"  [✗ Skipped invalid/role broker email]: {lead.get('email')}")
            if not dry_run:
                requests.patch(
                    patch_url,
                    json={
                        "health_status": HEALTH_DNC,
                        "campaign_status": STAGE_STAGED,
                        "custom_variables": merge_custom_variables(lead, {"exclusion_reason": "invalid_or_role_email"}),
                    },
                    headers=SUPA_HEADERS,
                    timeout=10,
                )
            continue

        mv_status = (lead.get("mv_result") or "").strip().lower()
        mv_score_raw = ""
        if not mv_status or mv_status in {"error", "unknown"}:
            if dry_run:
                print(f"  [DRY-RUN] Would verify & push broker email: {email}")
                continue
            mv_status, mv_score_raw = verify_email_mv(email)
            if mv_status in {"error", "unknown"}:
                print(f"  [! Transient MV result '{mv_status}' — skipping for retry]: {email}")
                continue
            patch_body: Dict = {
                "mv_result": mv_status,
                "mv_verified_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "custom_variables": merge_custom_variables(lead, {"mv_status": mv_status, "mv_score_raw": mv_score_raw}),
            }
            parsed_score = parse_int_score(mv_score_raw)
            if parsed_score is not None:
                patch_body["mv_score"] = parsed_score
            requests.patch(patch_url, json=patch_body, headers=SUPA_HEADERS, timeout=10)
            time.sleep(0.2)

        company = clean_company_name(lead.get("company_name")) or "Commercial Brokerage"
        is_allowed_mv = mv_status == "ok" or (ALLOW_CATCHALL_BROKERS and mv_status in {"catch_all", "risky"})

        if not is_allowed_mv:
            print(f"  [⏸ Quarantined Broker ({mv_status})]: {email} ({company})")
            if not dry_run:
                requests.patch(
                    patch_url,
                    json={
                        "health_status": HEALTH_QUARANTINED,
                        "campaign_status": STAGE_STAGED,
                        "custom_variables": build_quarantine_metadata(lead, mv_status, mv_score_raw),
                    },
                    headers=SUPA_HEADERS,
                    timeout=10,
                )
            continue

        ab_variant = assign_ab_variant(lead, "B")
        reach_tier, vin_source = classify_reach_tier(lead, "broker_bridge")
        first_name, last_name = extract_names(lead.get("first_name"), lead.get("last_name"), email)
        encoded_company = urllib.parse.quote(company, safe="")
        encoded_email = urllib.parse.quote(email, safe="")
        broker_portal_url = (
            f"https://recalllogic.ai/broker?"
            f"company={encoded_company}&email={encoded_email}"
            f"&utm_source=instantly&utm_medium=email&utm_campaign=campaign_b_brokers&ab_variant={ab_variant}"
        )

        custom_vars = merge_custom_variables(
            lead,
            {
                "id": str(lead["id"]),
                "job_title": lead.get("job_title") or "Commercial Lines Producer",
                "phone": lead.get("phone") or "",
                "city": lead.get("city") or "Las Vegas",
                "state": lead.get("state") or "NV",
                "mv_status": mv_status,
                "reach_tier": reach_tier,
                "vin_source": vin_source,
                "ab_variant": ab_variant,
                "experiment_id": EXPERIMENT_ID,
                "encoded_sandbox_url": broker_portal_url,
                "lead_type": "commercial_broker",
                "mv_quarantined": False,
            },
        )

        if dry_run:
            print(f"  [DRY-RUN -> Campaign B | Var {ab_variant} | mv={mv_status}] {email} -> {broker_portal_url}")
            continue

        success = push_lead_to_instantly(
            CAMPAIGN_BROKER, email, first_name, last_name, company, custom_vars
        )
        if success:
            patched_first = first_name or (lead.get("first_name") or "")
            lead_patch: Dict = {
                "pushed_to_instantly": True,
                "instantly_campaign_id": CAMPAIGN_BROKER,
                "health_status": HEALTH_ENROLLED,
                "campaign_status": STAGE_ACTIVE,
                "first_name": patched_first,
                "company_name": company,
                "custom_variables": custom_vars,
            }
            if WRITE_NEW_LEAD_COLUMNS:
                lead_patch["ab_variant"] = ab_variant
                lead_patch["reach_tier"] = reach_tier
            requests.patch(patch_url, json=lead_patch, headers=SUPA_HEADERS, timeout=10)
            upsert_enrollment(str(lead["id"]), "B", ab_variant, status="active")
            name_str = f" ({first_name} {last_name})".strip() if (first_name or last_name) else " (Fallback: there)"
            print(f"  [✓ Broker | Var {ab_variant} Synced]: {email}{name_str} -> {company}")
        else:
            print(f"  [✗ Broker Push Failed]: {email}")

        time.sleep(0.25)


def process_mgas(limit: int = 50, offset: int = 0, dry_run: bool = False) -> None:
    print("\n--- 3. Verifying & Pushing MGAs / Programs -> Campaign C ---")
    if PAUSE_CAMPAIGN_C:
        print("    [Note] PAUSE_CAMPAIGN_C=true -> MGA leads will be skipped.")
        return
    if not CAMPAIGN_C_MGA:
        print("  [⏸ Skipped] Missing INSTANTLY_CAMPAIGN_C_ID.")
        return

    mga_query_url = (
        f"{SUPABASE_URL}/rest/v1/leads?"
        f"lead_type=in.(mga,cri)"
        f"&pushed_to_instantly=eq.false"
        f"&or=(health_status.is.null,health_status.neq.{HEALTH_DNC})"
        f"&email=not.is.null"
        f"&order=id.asc"
        f"&offset={offset}"
        f"&limit={limit}"
    )
    res = requests.get(mga_query_url, headers=SUPA_HEADERS, timeout=15)
    if res.status_code != 200:
        print(f"Error fetching MGAs ({res.status_code}): {res.text}")
        return

    mgas: List[Dict] = res.json()
    print(f"Found {len(mgas)} eligible unpushed MGA/CRI leads (offset={offset}, limit={limit}).")

    for lead in mgas:
        patch_url = f"{SUPABASE_URL}/rest/v1/leads?id=eq.{lead['id']}"
        email = clean_email(lead.get("email"))
        if not email or is_generic_role_email(email):
            print(f"  [✗ Skipped invalid/role MGA email]: {lead.get('email')}")
            if not dry_run:
                requests.patch(
                    patch_url,
                    json={
                        "health_status": HEALTH_DNC,
                        "campaign_status": STAGE_STAGED,
                        "custom_variables": merge_custom_variables(lead, {"exclusion_reason": "invalid_or_role_email"}),
                    },
                    headers=SUPA_HEADERS,
                    timeout=10,
                )
            continue

        mv_status = (lead.get("mv_result") or "").strip().lower()
        mv_score_raw = ""
        if not mv_status or mv_status in {"error", "unknown"}:
            if dry_run:
                print(f"  [DRY-RUN -> Campaign C] Would verify & push MGA: {email}")
                continue
            mv_status, mv_score_raw = verify_email_mv(email)
            if mv_status in {"error", "unknown"}:
                print(f"  [! Transient MV result '{mv_status}' — skipping for retry]: {email}")
                continue
            patch_body: Dict = {
                "mv_result": mv_status,
                "mv_verified_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "custom_variables": merge_custom_variables(lead, {"mv_status": mv_status, "mv_score_raw": mv_score_raw}),
            }
            parsed_score = parse_int_score(mv_score_raw)
            if parsed_score is not None:
                patch_body["mv_score"] = parsed_score
            requests.patch(patch_url, json=patch_body, headers=SUPA_HEADERS, timeout=10)
            time.sleep(0.2)

        company = clean_company_name(lead.get("company_name")) or "Program MGA"
        is_allowed_mv = mv_status == "ok" or (ALLOW_CATCHALL_MGAS and mv_status in {"catch_all", "risky"})

        if not is_allowed_mv:
            print(f"  [⏸ Quarantined MGA ({mv_status})]: {email} ({company})")
            if not dry_run:
                requests.patch(
                    patch_url,
                    json={
                        "health_status": HEALTH_QUARANTINED,
                        "campaign_status": STAGE_STAGED,
                        "custom_variables": build_quarantine_metadata(lead, mv_status, mv_score_raw),
                    },
                    headers=SUPA_HEADERS,
                    timeout=10,
                )
            continue

        ab_variant = assign_ab_variant(lead, "C")
        reach_tier, vin_source = classify_reach_tier(lead, "channel_partner")
        first_name, last_name = extract_names(lead.get("first_name"), lead.get("last_name"), email)
        cv = lead.get("custom_variables") if isinstance(lead.get("custom_variables"), dict) else {}
        program_name = str(lead.get("program_name") or cv.get("program_name") or "commercial auto program")
        encoded_company = urllib.parse.quote(company, safe="")
        encoded_email = urllib.parse.quote(email, safe="")
        mga_url = (
            f"https://recalllogic.ai/mga?"
            f"company={encoded_company}&email={encoded_email}"
            f"&utm_source=instantly&utm_medium=email&utm_campaign=campaign_c_mga&ab_variant={ab_variant}"
        )

        custom_vars = merge_custom_variables(
            lead,
            {
                "id": str(lead["id"]),
                "job_title": lead.get("job_title") or "Program Underwriter",
                "phone": lead.get("phone") or "",
                "city": lead.get("city") or "Las Vegas",
                "state": lead.get("state") or "NV",
                "program_name": program_name,
                "mv_status": mv_status,
                "reach_tier": reach_tier,
                "vin_source": vin_source,
                "ab_variant": ab_variant,
                "experiment_id": EXPERIMENT_ID,
                "encoded_sandbox_url": mga_url,
                "lead_type": lead.get("lead_type") or "mga",
                "mv_quarantined": False,
            },
        )

        if dry_run:
            print(f"  [DRY-RUN -> Campaign C | Var {ab_variant} | mv={mv_status}] {email} -> {mga_url}")
            continue

        success = push_lead_to_instantly(
            CAMPAIGN_C_MGA, email, first_name, last_name, company, custom_vars
        )
        if success:
            patched_first = first_name or (lead.get("first_name") or "")
            lead_patch: Dict = {
                "pushed_to_instantly": True,
                "instantly_campaign_id": CAMPAIGN_C_MGA,
                "health_status": HEALTH_ENROLLED,
                "campaign_status": STAGE_ACTIVE,
                "first_name": patched_first,
                "company_name": company,
                "custom_variables": custom_vars,
            }
            if WRITE_NEW_LEAD_COLUMNS:
                lead_patch["ab_variant"] = ab_variant
                lead_patch["reach_tier"] = reach_tier
            requests.patch(patch_url, json=lead_patch, headers=SUPA_HEADERS, timeout=10)
            upsert_enrollment(str(lead["id"]), "C", ab_variant, status="active")
            name_str = f" ({first_name} {last_name})".strip() if (first_name or last_name) else " (Fallback: there)"
            print(f"  [✓ MGA | Var {ab_variant} Synced]: {email}{name_str} -> {company}")
        else:
            print(f"  [✗ MGA Push Failed]: {email}")

        time.sleep(0.25)


def process_cohorts(
    fleet_limit: int = 100,
    broker_limit: int = 50,
    mga_limit: int = 50,
    fleet_offset: int = 0,
    broker_offset: int = 0,
    mga_offset: int = 0,
    dry_run: bool = False,
) -> None:
    process_fleets(limit=fleet_limit, offset=fleet_offset, dry_run=dry_run)
    process_brokers(limit=broker_limit, offset=broker_offset, dry_run=dry_run)
    process_mgas(limit=mga_limit, offset=mga_offset, dry_run=dry_run)
    print("\n--- Cohort Processing Finished ---")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Verify & push clean RecallLogic cohorts to Instantly v2.")
    parser.add_argument("--fleet-limit", type=int, default=100)
    parser.add_argument("--broker-limit", type=int, default=50)
    parser.add_argument("--mga-limit", type=int, default=50)
    parser.add_argument("--fleet-offset", type=int, default=0)
    parser.add_argument("--broker-offset", type=int, default=0)
    parser.add_argument("--mga-offset", type=int, default=0)
    parser.add_argument("--dry-run", action="store_true", help="Preview cohort routing & URLs without API mutations.")
    args = parser.parse_args()
    process_cohorts(
        fleet_limit=args.fleet_limit,
        broker_limit=args.broker_limit,
        mga_limit=args.mga_limit,
        fleet_offset=args.fleet_offset,
        broker_offset=args.broker_offset,
        mga_offset=args.mga_offset,
        dry_run=args.dry_run,
    )
