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
from push_to_instantly import push_approved_fleet_leads

MV_API_KEY = os.environ["MILLIONVERIFIER_API_KEY"]

EXCLUDED_COMPONENT_KEYWORDS = ("LABEL", "PLACARD", "OWNER'S MANUAL", "INFORMATIONAL")

GENERIC_INBOXES = {
    "admin", "dispatch", "accounting", "accounts", "info", "ap", "acctg",
    "apinvoices", "contact", "order", "orders", "purchasing", "sales",
    "office", "officemngr", "truckshop", "fleet", "pallets", "hotshot",
    "inquiries", "billing", "service", "support", "help", "operations",
    "ops", "quote", "hr", "compliance", "staff", "maintenance", "hq",
    "towing", "safety", "mcs", "dot", "fmcsa", "permits", "dispatching"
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
    "justin", "shawna", "cortney", "wayne", "eric", "benji", "pamela", "rick",
    "sol", "phil", "goran", "ronen", "melissa"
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


def clean_display_company(name: str, email: str = "") -> str:
    cleaned = ""
    if name and str(name).strip().lower() != "nan":
        cleaned = re.split(
            r"\b(Part Of|A Division Of|Subsidiary Of|D/?B/?A)\b",
            str(name),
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

    # Fallback: if legal_name stripped down to blank (e.g. "Merit Service Solutions LLC" -> blank edge case),
    # recover clean words from original name or domain root
    if not cleaned and name:
        cleaned = re.sub(r"\s+", " ", str(name)).strip(" ,.-").title()
        for pat, rep in [(r"\bLlc\b", "LLC"), (r"\bUsa\b", "USA"), (r"\bLp\b", "LP"), (r"\bLlp\b", "LLP")]:
            cleaned = re.sub(pat, rep, cleaned)
    if not cleaned and email and "@" in email:
        domain_root = email.split("@")[-1].split(".")[0]
        cleaned = domain_root.replace("-", " ").replace("_", " ").title()
    return cleaned


def extract_aligned_names(raw_first: str, raw_last: str, email: str):
    """
    Infers verified first/last name from email or validates stored name against email owner.
    Never guesses 3-4 letter prefixes unless explicitly in COMMON_SHORT_NAMES.
    """
    if not email or "@" not in email or is_generic_role_email(email):
        return "", ""

    local = email.split("@")[0].lower().strip()
    fn = (raw_first or "").strip().title()
    ln = (raw_last or "").strip().title()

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

    return "", ""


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


def get_existing_supabase_keys():
    """Fetches already-staged emails and DOT numbers so recurring runs skip duplicates automatically."""
    existing_emails = set()
    existing_dots = set()
    res = supabase.table("leads").select("email,dot_number,custom_variables").execute()
    for r in res.data or []:
        if r.get("email"):
            existing_emails.add(r["email"].strip().lower())
        dot = r.get("dot_number") or (r.get("custom_variables") or {}).get("dot_number")
        if dot:
            existing_dots.add(str(dot).strip())
    return existing_emails, existing_dots


def stage_batch(
    target_new: int = 25,
    page_size: int = 100,
    start_offset: int = 0,
    max_pages: int = 10,
    dry_run: bool = False,
    auto_approve: bool = True,
    auto_push: bool = True,
):
    print("0. Loading existing Supabase leads to auto-skip already-processed carriers...")
    existing_emails, existing_dots = get_existing_supabase_keys()
    print(f"   Found {len(existing_emails)} existing emails and {len(existing_dots)} DOT numbers in Supabase.")

    net_new_fleets = []
    offset = start_offset
    pages_scanned = 0

    while len(net_new_fleets) < target_new and pages_scanned < max_pages:
        print(f"1. Fetching FMCSA target fleets (limit={page_size}, offset={offset})...")
        batch = fetch_target_fleets(limit=page_size, offset=offset)
        if not batch:
            print("   No more FMCSA fleets returned.")
            break

        for f in batch:
            em = (f.get("email") or "").strip().lower()
            dot = str(f.get("dot_number") or "").strip()
            if not em or em in existing_emails or dot in existing_dots:
                continue
            if is_generic_role_email(em):
                continue
            existing_emails.add(em)
            existing_dots.add(dot)
            net_new_fleets.append(f)
            if len(net_new_fleets) >= target_new:
                break

        print(f"   Collected {len(net_new_fleets)}/{target_new} net-new, non-role corporate fleets so far.")
        offset += page_size
        pages_scanned += 1

    if not net_new_fleets:
        print("No net-new fleets found across scanned pages.")
        return

    print("2. Pulling inspected VINs from SODA...")
    dot_vins = fetch_inspected_vins_for_dots([f["dot_number"] for f in net_new_fleets])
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

    print("4. Deduplicating campaigns & cleaning company/contact names before MillionVerifier...")
    prepped_leads = []

    for fleet in net_new_fleets:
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

        clean_name = clean_display_company(fleet.get("company_name"), fleet["email"])
        first_name, last_name = extract_aligned_names(
            fleet.get("first_name", ""), fleet.get("last_name", ""), fleet["email"]
        )
        clean_comp = format_clean_component(top_r.get("component"))
        # ASCII hyphen '-' instead of em-dash to prevent UTF-8 mojibake in Instantly
        top_hook = (
            f"{top_mmy['year']} {top_mmy['make'].title()} {top_mmy['model'].title()} - "
            f"NHTSA {top_r['campaign_number']} ({clean_comp})"
        )

        prepped_leads.append({
            **fleet,
            "clean_company_name": clean_name,
            "clean_first_name": first_name,
            "clean_last_name": last_name,
            "inspected_vins_count": len(vins),
            "affected_vins_count": len(affected_vins),
            "distinct_recall_campaigns": len(distinct_campaigns),
            "top_recall_hook": top_hook,
        })

    print(f"   {len(prepped_leads)} fleets passed pre-MV cleanup (substantive recalls + deduplicated campaigns).")

    if dry_run:
        for lead in prepped_leads[:15]:
            fn_tag = f"{lead['clean_first_name']} {lead['clean_last_name']}".strip() or "there"
            print(
                f"   [PREVIEW] {lead['clean_company_name']} ({lead['email']} | Hi {fn_tag}) -> "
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
            "first_name": lead["clean_first_name"] or None,
            "last_name": lead["clean_last_name"] or None,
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

    if auto_push and auto_approve and staged_ok > 0:
        print("\n6. Pushing approved enterprise leads straight into Instantly Campaign A...")
        push_approved_fleet_leads()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Recurring recall-enriched FMCSA fleet pipeline.")
    parser.add_argument("--target-new", type=int, default=25, help="Number of net-new corporate fleets to enrich per run")
    parser.add_argument("--page-size", type=int, default=100, help="FMCSA page size per fetch")
    parser.add_argument("--offset", type=int, default=0, help="Starting FMCSA pagination offset")
    parser.add_argument("--max-pages", type=int, default=10, help="Max FMCSA pages to scan for net-new leads")
    parser.add_argument("--dry-run", action="store_true", help="Run without writing to Supabase or Instantly")
    parser.add_argument("--no-auto-approve", action="store_true", help="Stage as 'pending' instead of auto-approving 'ok' leads")
    parser.add_argument("--no-auto-push", action="store_true", help="Stage in Supabase without pushing to Instantly")
    args = parser.parse_args()

    stage_batch(
        target_new=args.target_new,
        page_size=args.page_size,
        start_offset=args.offset,
        max_pages=args.max_pages,
        dry_run=args.dry_run,
        auto_approve=not args.no_auto_approve,
        auto_push=not args.no_auto_push,
    )