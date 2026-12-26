import argparse
import os
import re
import time
import urllib.parse
from typing import Dict, List, Tuple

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
CAMPAIGN_D_REGIONAL_FLEETS = os.getenv(
    "INSTANTLY_CAMPAIGN_D_ID", "1ee7edf4-45f1-4827-9bf2-3db987d86b19"
)
CAMPAIGN_BROKER = os.getenv(
    "INSTANTLY_CAMPAIGN_B_ID", "9ae676a7-a882-4ac5-92b0-12b24b2974d9"
)

# Keep Campaign A paused until January sequence copy is live (set PAUSE_CAMPAIGN_A=false in .env to resume)
PAUSE_CAMPAIGN_A = os.getenv("PAUSE_CAMPAIGN_A", "true").strip().lower() in {"1", "true", "yes"}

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
    s = re.sub(r"'S\b", "'s", s)
    for pat, rep in [
        (r"\bLlc\b", "LLC"),
        (r"\bUsa\b", "USA"),
        (r"\bLp\b", "LP"),
        (r"\bLlp\b", "LLP"),
        (r"\bPllc\b", "PLLC"),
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


def process_fleets(limit: int = 100, dry_run: bool = False) -> None:
    print("--- 1. Verifying & Routing Fleets (25+ Units -> Campaign A | 5-24 Units -> Campaign D) ---")
    if PAUSE_CAMPAIGN_A:
        print("    [Note] PAUSE_CAMPAIGN_A=true -> 25+ unit fleets will be verified & held for January cutover.")

    # Exclude already-rejected rows (health_status != do_not_contact) so limit=100 never starves fresh leads
    fleet_query_url = (
        f"{SUPABASE_URL}/rest/v1/leads?"
        f"lead_type=in.(fleet_owner,commercial_fleet)"
        f"&pushed_to_instantly=eq.false"
        f"&or=(health_status.is.null,health_status.neq.do_not_contact)"
        f"&email=not.is.null"
        f"&order=id.asc"
        f"&limit={limit}"
    )
    res = requests.get(fleet_query_url, headers=SUPA_HEADERS, timeout=15)
    if res.status_code != 200:
        print(f"Error fetching fleets ({res.status_code}): {res.text}")
        return

    fleets: List[Dict] = res.json()
    print(f"Found {len(fleets)} eligible unpushed fleet leads.")

    for lead in fleets:
        patch_url = f"{SUPABASE_URL}/rest/v1/leads?id=eq.{lead['id']}"
        email = clean_email(lead.get("email"))
        if not email or is_generic_role_email(email):
            print(f"  [✗ Excluded invalid/role email]: {lead.get('email')}")
            if not dry_run:
                requests.patch(
                    patch_url,
                    json={"health_status": "do_not_contact", "campaign_status": "unqualified"},
                    headers=SUPA_HEADERS,
                    timeout=10,
                )
            continue

        mv_status = (lead.get("mv_result") or "").strip().lower()
        if not mv_status or mv_status in {"error", "unknown"}:
            if dry_run:
                print(f"  [DRY-RUN] Would verify & route fleet email: {email}")
                continue
            mv_status, mv_score = verify_email_mv(email)
            if mv_status in {"error", "unknown"}:
                print(f"  [! Transient MV result '{mv_status}' — skipping for retry]: {email}")
                continue
            requests.patch(
                patch_url,
                json={
                    "mv_result": mv_status,
                    "mv_score": mv_score,
                    "health_status": "ready_to_contact" if mv_status == "ok" else "do_not_contact",
                },
                headers=SUPA_HEADERS,
                timeout=10,
            )
            time.sleep(0.2)

        if mv_status != "ok":
            print(f"  [✗ Fleet Excluded ({mv_status})]: {email}")
            if not dry_run:
                requests.patch(
                    patch_url,
                    json={"health_status": "do_not_contact", "campaign_status": "unqualified"},
                    headers=SUPA_HEADERS,
                    timeout=10,
                )
            continue

        power_units = int(lead.get("power_units") or 0)
        if power_units >= 25:
            if PAUSE_CAMPAIGN_A:
                print(f"  [⏸ Held for Jan Campaign A (units={power_units})]: {email}")
                continue
            target_campaign = CAMPAIGN_A_ENTERPRISE_FLEETS
            utm_camp = "campaign_a_enterprise_fleets"
            cohort_label = "Campaign A (25+)"
        else:
            target_campaign = CAMPAIGN_D_REGIONAL_FLEETS
            utm_camp = "campaign_d_regional_fleets"
            cohort_label = "Campaign D (5-24)"

        first_name, last_name = extract_names(lead.get("first_name"), lead.get("last_name"), email)
        company = clean_company_name(lead.get("company_name")) or "Fleet Operator"
        recall_hook = (lead.get("top_recall_hook") or "").replace("â€”", "-").replace("—", "-")
        encoded_company = urllib.parse.quote(company, safe="")
        encoded_email = urllib.parse.quote(email, safe="")

        # Direct /fleet route + org, company, email & UTM params so TaskBoard personalizes & logs clickers
        sandbox_url = (
            f"https://recalllogic.ai/fleet?demo=true"
            f"&org={encoded_company}&company={encoded_company}&email={encoded_email}"
            f"&utm_source=instantly&utm_medium=email&utm_campaign={utm_camp}"
        )

        custom_vars = {
            "id": str(lead["id"]),
            "job_title": lead.get("job_title") or "Fleet Safety Manager",
            "phone": lead.get("phone") or "",
            "city": lead.get("city") or "",
            "state": lead.get("state") or "",
            "power_units": str(power_units) if power_units else "",
            "top_recall_hook": recall_hook,
            "encoded_sandbox_url": sandbox_url,
            "lead_type": "fleet_owner",
        }

        if dry_run:
            print(f"  [DRY-RUN -> {cohort_label}] {email} ({first_name or 'there'}) -> {sandbox_url}")
            continue

        success = push_lead_to_instantly(
            target_campaign, email, first_name, last_name, company, custom_vars
        )
        if success:
            requests.patch(
                patch_url,
                json={
                    "pushed_to_instantly": True,
                    "instantly_campaign_id": target_campaign,
                    "campaign_status": "active",
                    "first_name": first_name,
                    "company_name": company,
                },
                headers=SUPA_HEADERS,
                timeout=10,
            )
            name_str = f" ({first_name} {last_name})".strip() if (first_name or last_name) else " (Fallback: there)"
            print(f"  [✓ {cohort_label} Synced]: {email}{name_str} -> {company}")
        else:
            print(f"  [✗ Fleet Push Failed]: {email}")

        time.sleep(0.2)


def process_brokers(limit: int = 50, dry_run: bool = False) -> None:
    print("\n--- 2. Verifying & Pushing Commercial Brokers -> Campaign B ---")
    # Picks up BOTH pre-verified staged brokers from run_pipeline.py AND unverified brokers
    broker_query_url = (
        f"{SUPABASE_URL}/rest/v1/leads?"
        f"lead_type=eq.commercial_broker"
        f"&pushed_to_instantly=eq.false"
        f"&or=(health_status.is.null,health_status.neq.do_not_contact)"
        f"&email=not.is.null"
        f"&order=id.asc"
        f"&limit={limit}"
    )
    res = requests.get(broker_query_url, headers=SUPA_HEADERS, timeout=15)
    if res.status_code != 200:
        print(f"Error fetching brokers ({res.status_code}): {res.text}")
        return

    brokers: List[Dict] = res.json()
    print(f"Found {len(brokers)} eligible unpushed commercial brokers.")

    for lead in brokers:
        patch_url = f"{SUPABASE_URL}/rest/v1/leads?id=eq.{lead['id']}"
        email = clean_email(lead.get("email"))
        if not email or is_generic_role_email(email):
            print(f"  [✗ Skipped invalid/role broker email]: {lead.get('email')}")
            if not dry_run:
                requests.patch(
                    patch_url,
                    json={"health_status": "do_not_contact", "campaign_status": "unqualified"},
                    headers=SUPA_HEADERS,
                    timeout=10,
                )
            continue

        mv_status = (lead.get("mv_result") or "").strip().lower()
        if not mv_status or mv_status in {"error", "unknown"}:
            if dry_run:
                print(f"  [DRY-RUN] Would verify & push broker email: {email}")
                continue
            mv_status, mv_score = verify_email_mv(email)
            if mv_status in {"error", "unknown"}:
                print(f"  [! Transient MV result '{mv_status}' — skipping for retry]: {email}")
                continue
            requests.patch(
                patch_url,
                json={
                    "mv_result": mv_status,
                    "mv_score": mv_score,
                    "health_status": "ready_to_contact" if mv_status == "ok" else "do_not_contact",
                },
                headers=SUPA_HEADERS,
                timeout=10,
            )
            time.sleep(0.2)

        company = clean_company_name(lead.get("company_name")) or "Commercial Brokerage"

        if mv_status != "ok":
            print(f"  [✗ Excluded ({mv_status})]: {email} ({company})")
            if not dry_run:
                requests.patch(
                    patch_url,
                    json={"health_status": "do_not_contact", "campaign_status": "unqualified"},
                    headers=SUPA_HEADERS,
                    timeout=10,
                )
            continue

        first_name, last_name = extract_names(lead.get("first_name"), lead.get("last_name"), email)
        encoded_company = urllib.parse.quote(company, safe="")
        encoded_email = urllib.parse.quote(email, safe="")
        broker_portal_url = (
            f"https://recalllogic.ai/broker?"
            f"company={encoded_company}&email={encoded_email}"
            f"&utm_source=instantly&utm_medium=email&utm_campaign=campaign_b_brokers"
        )

        custom_vars = {
            "id": str(lead["id"]),
            "job_title": lead.get("job_title") or "Commercial Lines Producer",
            "phone": lead.get("phone") or "",
            "city": lead.get("city") or "Las Vegas",
            "state": lead.get("state") or "NV",
            "encoded_sandbox_url": broker_portal_url,
            "lead_type": "commercial_broker",
        }

        if dry_run:
            print(f"  [DRY-RUN -> Campaign B] {email} ({first_name or 'there'}) -> {broker_portal_url}")
            continue

        success = push_lead_to_instantly(
            CAMPAIGN_BROKER, email, first_name, last_name, company, custom_vars
        )
        if success:
            requests.patch(
                patch_url,
                json={
                    "pushed_to_instantly": True,
                    "instantly_campaign_id": CAMPAIGN_BROKER,
                    "campaign_status": "active",
                    "first_name": first_name,
                    "company_name": company,
                },
                headers=SUPA_HEADERS,
                timeout=10,
            )
            name_str = f" ({first_name} {last_name})".strip() if (first_name or last_name) else " (Fallback: there)"
            print(f"  [✓ Broker Valid & Synced]: {email}{name_str} -> {company}")
        else:
            print(f"  [✗ Broker Push Failed]: {email}")

        time.sleep(0.25)


def process_cohorts(fleet_limit: int = 100, broker_limit: int = 50, dry_run: bool = False) -> None:
    process_fleets(limit=fleet_limit, dry_run=dry_run)
    process_brokers(limit=broker_limit, dry_run=dry_run)
    print("\n--- Cohort Processing Finished ---")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Verify & push clean RecallLogic cohorts to Instantly v2.")
    parser.add_argument("--fleet-limit", type=int, default=100)
    parser.add_argument("--broker-limit", type=int, default=50)
    parser.add_argument("--dry-run", action="store_true", help="Preview cohort routing & URLs without API mutations.")
    args = parser.parse_args()
    process_cohorts(fleet_limit=args.fleet_limit, broker_limit=args.broker_limit, dry_run=args.dry_run)