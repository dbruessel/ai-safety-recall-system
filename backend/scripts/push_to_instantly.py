import os
import re
import urllib.parse
from pathlib import Path
from dotenv import load_dotenv
from supabase import create_client
import requests

repo_root = Path(__file__).resolve().parents[2]
for env_path in [repo_root / "backend" / ".env", repo_root / ".env.local", repo_root / ".env"]:
    if env_path.exists():
        load_dotenv(dotenv_path=env_path, override=False)

SUPABASE_URL = os.getenv("SUPABASE_URL") or os.getenv("NEXT_PUBLIC_SUPABASE_URL")
SUPABASE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SUPABASE_KEY")
INSTANTLY_API_KEY = os.environ["INSTANTLY_API_KEY"]

supabase = create_client(SUPABASE_URL, SUPABASE_KEY)

GENERIC_INBOXES = {
    "admin", "dispatch", "accounting", "accounts", "info", "ap", "acctg",
    "apinvoices", "contact", "order", "orders", "purchasing", "sales",
    "office", "officemngr", "truckshop", "fleet", "pallets", "hotshot",
    "inquiries", "billing", "service", "support", "help", "operations",
    "ops", "quote", "hr", "compliance", "staff", "maintenance", "hq",
    "towing", "safety"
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
    "william", "kaitlyn", "haley", "moti", "nancy", "katie", "marybeth",
    "tanner", "joann", "david", "troy", "meghan", "laurie", "ed", "adrienne",
    "justin", "shawna", "cortney", "wayne", "eric", "benji", "pamela", "rick"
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


def clean_email(raw_email: str) -> str:
    if not raw_email:
        return ""
    first_candidate = raw_email.replace(";", "/").replace(",", "/").split("/")[0].strip()
    cleaned = first_candidate.rstrip(".;, ")
    if not re.match(r"^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$", cleaned):
        return ""
    if re.search(r"@(?:gmail|yahoo|hotmail|outlook)\.co$", cleaned, re.IGNORECASE):
        return ""
    return cleaned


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


def clean_company_name(name: str) -> str:
    if not name:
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
    return s


def extract_aligned_names(first_name: str, last_name: str, email: str):
    """
    Validates that any stored first_name matches the email owner (preventing
    FMCSA DOT Principal Officer mismatches). Returns ('', '') when unconfirmed
    so Instantly renders {{firstName | there}}.
    """
    fn = (first_name or "").strip().title()
    ln = (last_name or "").strip().title()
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


def resolve_campaign_a_id() -> str:
    env_id = os.getenv("INSTANTLY_CAMPAIGN_A_ID") or os.getenv("INSTANTLY_CAMPAIGN_ID")
    if env_id:
        return env_id.strip()

    resp = requests.get(
        "https://api.instantly.ai/api/v2/campaigns",
        headers={"Authorization": f"Bearer {INSTANTLY_API_KEY}"},
        params={"limit": 20},
        timeout=20,
    )
    resp.raise_for_status()
    campaigns = resp.json().get("items", [])

    if not campaigns:
        raise RuntimeError("No campaigns found in Instantly. Create Campaign A first.")

    print("\nAvailable Instantly Campaigns:")
    for idx, c in enumerate(campaigns, 1):
        print(f"  {idx}. {c.get('name')}  ->  {c.get('id')}")

    choice = input("\nEnter the number for Campaign A (or paste its UUID): ").strip()
    if choice.isdigit() and 1 <= int(choice) <= len(campaigns):
        selected = campaigns[int(choice) - 1]
        print(f"Selected: {selected.get('name')} ({selected.get('id')})\n")
        return selected["id"]
    return choice


def push_approved_fleet_leads():
    campaign_a_id = resolve_campaign_a_id()

    res = (
        supabase.table("leads")
        .select("*")
        .eq("lead_type", "fleet_owner")
        .eq("qc_status", "approved")
        .eq("pushed_to_instantly", False)
        .execute()
    )
    all_approved = res.data or []

    # Guardrail 1: only push leads with a populated top_recall_hook
    # Guardrail 2: enforce 25+ power units for Enterprise Campaign A
    leads = []
    skipped_no_hook = 0
    skipped_small_fleet = 0
    skipped_bad_email = 0

    for lead in all_approved:
        cv = lead.get("custom_variables") or {}
        hook = str(cv.get("top_recall_hook") or lead.get("top_recall_hook") or "").strip()
        if not hook:
            skipped_no_hook += 1
            continue

        raw_units = cv.get("power_units") or lead.get("power_units") or lead.get("fleet_size") or 0
        try:
            units_int = int(float(str(raw_units).strip()))
        except ValueError:
            units_int = 0

        if units_int and units_int < 25:
            skipped_small_fleet += 1
            continue

        cleaned_em = clean_email(lead.get("email"))
        if not cleaned_em or is_generic_role_email(cleaned_em):
            skipped_bad_email += 1
            continue

        leads.append(lead)

    print(
        f"Found {len(leads)} clean, recall-enriched enterprise fleet leads (25+ units) ready for Campaign A "
        f"(skipped: {skipped_no_hook} no recall hook, {skipped_small_fleet} <25 units, {skipped_bad_email} invalid/role emails)..."
    )

    pushed = 0
    for lead in leads:
        cv = lead.get("custom_variables") or {}
        email = clean_email(lead["email"])
        company = clean_company_name(lead.get("company_name")) or "Fleet Operator"
        first_name, last_name = extract_aligned_names(
            lead.get("first_name"), lead.get("last_name"), email
        )

        raw_hook = str(cv.get("top_recall_hook") or lead.get("top_recall_hook") or "").strip()
        clean_hook = raw_hook.replace("â€”", "-").replace("—", "-")
        power_units_str = str(cv.get("power_units") or lead.get("power_units") or lead.get("fleet_size") or "")
        encoded_company = urllib.parse.quote(company, safe="")
        sandbox_url = (
            f"https://recalllogic.ai/portal/fleet?demo=true&company={encoded_company}"
            "&utm_source=instantly&utm_campaign=campaign_a_batch"
        )

        payload = {
            "campaign": campaign_a_id,
            "email": email,
            "first_name": first_name,
            "last_name": last_name,
            "company_name": company,
            "skip_if_in_workspace": True,
            "custom_variables": {
                "dot_number": str(cv.get("dot_number") or lead.get("dot_number") or ""),
                "power_units": power_units_str,
                "state": str(cv.get("state") or lead.get("state") or ""),
                "inspected_vins_count": str(cv.get("inspected_vins_count", "")),
                "affected_vins_count": str(cv.get("affected_vins_count", "")),
                "distinct_recall_campaigns": str(cv.get("distinct_recall_campaigns", "")),
                "top_recall_hook": clean_hook,
                "encoded_sandbox_url": sandbox_url,
            },
        }

        resp = requests.post(
            "https://api.instantly.ai/api/v2/leads",
            headers={
                "Authorization": f"Bearer {INSTANTLY_API_KEY}",
                "Content-Type": "application/json",
            },
            json=payload,
            timeout=20,
        )

        if resp.ok:
            data = resp.json()
            supabase.table("leads").update({
                "pushed_to_instantly": True,
                "instantly_lead_id": data.get("id"),
                "instantly_campaign_id": campaign_a_id,
                "first_name": first_name,
                "company_name": company,
            }).eq("id", lead["id"]).execute()
            pushed += 1
            name_label = f"{first_name} {last_name}".strip() or "Fallback: there"
            print(f"   [PUSHED] {company} ({email} | {name_label})")
        else:
            print(f"   [ERROR {resp.status_code}] {email}: {resp.text}")

    print(f"\nDONE: Pushed {pushed}/{len(leads)} leads into Instantly Campaign A ({campaign_a_id}).")


if __name__ == "__main__":
    push_approved_fleet_leads()
