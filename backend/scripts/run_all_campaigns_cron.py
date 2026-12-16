import argparse
import os
import re
import time
import urllib.parse
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

import requests
from dotenv import load_dotenv
from supabase import Client, create_client

# Load environment variables from backend/.env, .env.local, or .env
repo_root = Path(__file__).resolve().parents[2]
for env_path in [repo_root / "backend" / ".env", repo_root / ".env.local", repo_root / ".env"]:
    if env_path.exists():
        load_dotenv(dotenv_path=env_path, override=False)

from soda_nhtsa_enricher import (
    decode_vins_batch,
    fetch_inspected_vins_for_dots,
    http,
    is_valid_corporate_email,
    match_nhtsa_recalls,
    sanitize_company,
    soda_get,
)

SUPABASE_URL = os.getenv("SUPABASE_URL") or os.getenv("NEXT_PUBLIC_SUPABASE_URL")
SUPABASE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SUPABASE_KEY")
MILLIONVERIFIER_API_KEY = os.getenv("MILLIONVERIFIER_API_KEY", "")
INSTANTLY_API_KEY = os.getenv("INSTANTLY_API_KEY", "")
RESEND_API_KEY = os.getenv("RESEND_API_KEY", "")
DIGEST_TO_EMAIL = os.getenv("RESEND_REPLY_TO", "dennis@recalllogic.ai")

if not SUPABASE_URL or not SUPABASE_KEY:
    raise RuntimeError("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in environment.")
if not INSTANTLY_API_KEY:
    raise RuntimeError("Missing INSTANTLY_API_KEY in environment.")
if not MILLIONVERIFIER_API_KEY:
    raise RuntimeError("Missing MILLIONVERIFIER_API_KEY in environment.")

supabase: Client = create_client(SUPABASE_URL, SUPABASE_KEY)

# All 4 Instantly Campaign IDs (loaded from backend/.env)
CAMPAIGN_IDS = {
    "A": os.getenv("INSTANTLY_CAMPAIGN_A_ID", "0a1d7fef-9ad5-4b2f-983e-866e04dea218").strip(),
    "B": os.getenv("INSTANTLY_CAMPAIGN_B_ID", "9ae676a7-a882-4ac5-92b0-12b24b2974d9").strip(),
    "C": os.getenv("INSTANTLY_CAMPAIGN_C_ID", "92d0c185-8436-4600-be9c-94576839782d").strip(),
    "D": os.getenv("INSTANTLY_CAMPAIGN_D_ID", "1ee7edf4-45f1-4827-9bf2-3db987d86b19").strip(),
}

EXCLUDED_COMPONENT_KEYWORDS = ("LABEL", "PLACARD", "OWNER'S MANUAL", "INFORMATIONAL")

GENERIC_INBOXES = {
    "admin", "dispatch", "accounting", "accounts", "info", "ap", "acctg",
    "apinvoices", "contact", "order", "orders", "purchasing", "sales",
    "office", "officemngr", "truckshop", "fleet", "pallets", "hotshot",
    "inquiries", "billing", "service", "support", "help", "operations",
    "ops", "quote", "hr", "compliance", "staff", "maintenance", "hq",
    "towing", "safety", "mcs", "dot", "fmcsa", "permits", "dispatching",
    "underwriting", "submissions", "programs", "mga", "claims", "loss"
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


def clean_email(raw_email: str) -> str:
    if not raw_email:
        return ""
    first_candidate = str(raw_email).replace(";", "/").replace(",", "/").split("/")[0].strip()
    cleaned = first_candidate.rstrip(".;, ").lower()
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
        r"transport|dispatch|safety|trucking|info|office|admin|fleet|logistics|accounting|billing|compliance|apinvoices|acctg|underwriting|submissions",
        local,
    ):
        return True
    return False


def clean_company_name(name: str, email: str = "") -> str:
    s = ""
    if name and str(name).strip().lower() != "nan":
        s = sanitize_company(str(name))
        s = re.sub(r"'S\b", "'s", s)
        for pat, rep in [
            (r"\bLlc\b", "LLC"),
            (r"\bUsa\b", "USA"),
            (r"\bLp\b", "LP"),
            (r"\bLlp\b", "LLP"),
            (r"\bPllc\b", "PLLC"),
            (r"\bMga\b", "MGA"),
        ]:
            s = re.sub(pat, rep, s)
    if not s and name and str(name).strip().lower() != "nan":
        s = re.sub(r"\s+", " ", str(name)).strip(" ,.-").title()
    if not s and email and "@" in email:
        s = email.split("@")[-1].split(".")[0].replace("-", " ").replace("_", " ").title()
    return s


def extract_aligned_names(raw_first: str, raw_last: str, email: str):
    if not email or "@" not in email or is_generic_role_email(email):
        return "", ""
    local = email.split("@")[0].lower().strip()
    fn = (raw_first or "").strip().split(",")[0].strip().title()
    ln = (raw_last or "").strip().split(",")[0].strip().title()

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


def verify_email_mv(email: str) -> str:
    try:
        resp = http.get(
            "https://api.millionverifier.com/api/v3/",
            params={"api": MILLIONVERIFIER_API_KEY, "email": email, "timeout": 10},
            timeout=15,
        )
        return str(resp.json().get("result", "unknown"))
    except Exception:
        return "error"


def push_to_instantly_v2(
    campaign_id: str,
    email: str,
    first_name: str,
    last_name: str,
    company_name: str,
    custom_vars: Dict[str, str],
) -> Optional[str]:
    if not campaign_id:
        return None
    payload = {
        "campaign": campaign_id,
        "email": email,
        "first_name": first_name,
        "last_name": last_name,
        "company_name": company_name,
        "skip_if_in_workspace": True,
        "custom_variables": custom_vars,
    }
    resp = http.post(
        "https://api.instantly.ai/api/v2/leads",
        headers={
            "Authorization": f"Bearer {INSTANTLY_API_KEY}",
            "Content-Type": "application/json",
        },
        json=payload,
        timeout=20,
    )
    if resp.ok:
        return resp.json().get("id") or "pushed"
    print(f"   [INSTANTLY ERROR {resp.status_code}] {email}: {resp.text[:160]}")
    return None


def get_existing_supabase_keys():
    existing_emails = set()
    existing_dots = set()
    res = supabase.table("leads").select("email,custom_variables").execute()
    for r in res.data or []:
        if r.get("email"):
            existing_emails.add(r["email"].strip().lower())
        dot = (r.get("custom_variables") or {}).get("dot_number")
        if dot:
            existing_dots.add(str(dot).strip())
    return existing_emails, existing_dots


def get_resume_max_units(min_units: int, max_units: int) -> int:
    """
    Finds the lowest power_units already ingested in this bracket so daily runs
    continue downward through fresh FMCSA fleets instead of re-scanning offset 0.
    """
    try:
        res = (
            supabase.table("leads")
            .select("fleet_size")
            .eq("lead_type", "fleet_owner")
            .gte("fleet_size", min_units)
            .lte("fleet_size", max_units)
            .order("fleet_size", desc=False)
            .limit(1)
            .execute()
        )
        if res.data and res.data[0].get("fleet_size"):
            lowest_seen = int(res.data[0]["fleet_size"])
            resume_cap = min(max_units, lowest_seen + 2)
            if resume_cap > min_units:
                return resume_cap
    except Exception as e:
        print(f"   [WARN] Could not compute resume cursor ({e}), using max_units={max_units}")
    return max_units


def fetch_fmcsa_segment(
    min_units: int,
    max_units: int,
    target_candidates: int,
    existing_emails: set,
    existing_dots: set,
    page_size: int = 200,
    max_pages: int = 40,
) -> List[Dict[str, Any]]:
    collected = []
    offset = 0
    effective_max = get_resume_max_units(min_units, max_units)
    print(f"   -> Querying FMCSA SODA ({min_units}..{effective_max} power units, resuming from {effective_max})...")

    where_clause = (
        f"status_code = 'A' AND carrier_operation = 'A' "
        f"AND power_units::number >= {min_units} AND power_units::number <= {effective_max} "
        f"AND email_address IS NOT NULL"
    )
    consecutive_503_pages = 0
    current_page_size = page_size
    for page_num in range(max_pages):
        if len(collected) >= target_candidates:
            break

        rows = None
        last_err = None
        for attempt in range(1, 5):
            try:
                rows = soda_get("az4n-8mr2", {
                    "$select": "dot_number,legal_name,dba_name,power_units,email_address,phy_city,phy_state,phone",
                    "$where": where_clause,
                    "$order": "power_units::number DESC",
                    "$limit": current_page_size,
                    "$offset": offset,
                })
                last_err = None
                break
            except Exception as exc:
                last_err = exc
                err_str = str(exc)
                is_transient = any(code in err_str for code in ("503", "502", "504", "429", "Service unavailable", "service-unavailable", "timed out", "Connection"))
                if not is_transient or attempt == 4:
                    break
                sleep_sec = min(20.0, (2 ** attempt) + (0.25 * attempt))
                print(f"   [SODA RETRY {attempt}/4] offset={offset} power_units={min_units}..{effective_max} ({err_str[:120]}) -> sleeping {sleep_sec:.1f}s")
                time.sleep(sleep_sec)

        if last_err is not None:
            print(f"   [SODA WARN] Giving up on page at offset={offset} ({min_units}..{effective_max} units) after retries: {last_err}")
            consecutive_503_pages += 1
            # If SODA is throttling large slices, shrink page_size once and try advancing offset rather than aborting the whole bracket
            if current_page_size > 50:
                current_page_size = 50
                continue
            if consecutive_503_pages >= 3:
                print(f"   [SODA CIRCUIT] Skipping remaining pages in {min_units}..{effective_max} after {consecutive_503_pages} failed slices; keeping {len(collected)} candidate(s) collected so far.")
                break
            offset += current_page_size
            continue

        consecutive_503_pages = 0
        if not rows:
            break

        for r in rows:
            email = clean_email(r.get("email_address") or "")
            dot = str(r.get("dot_number") or "").strip()
            pu = int(float(r.get("power_units") or 0))
            if not email or not dot or not (min_units <= pu <= effective_max):
                continue
            if email in existing_emails or dot in existing_dots:
                continue
            if not is_valid_corporate_email(email) or is_generic_role_email(email):
                continue

            existing_emails.add(email)
            existing_dots.add(dot)
            collected.append({
                "dot_number": dot,
                "company_name": clean_company_name(r.get("dba_name") or r.get("legal_name"), email),
                "email": email,
                "power_units": pu,
                "city": (r.get("phy_city") or "").title(),
                "state": (r.get("phy_state") or "").upper(),
                "phone": (r.get("phone") or "").strip(),
            })
            if len(collected) >= target_candidates:
                break

        offset += page_size
    return collected


def enrich_and_push_fleet_track(
    track_label: str,
    campaign_id: str,
    fleets: List[Dict[str, Any]],
    daily_cap: int,
    dry_run: bool = False,
) -> int:
    if not fleets:
        print(f"[Campaign {track_label}] 0 net-new candidate fleets found.")
        return 0
    if not campaign_id:
        print(f"[Campaign {track_label}] Skipped: Campaign ID not set.")
        return 0

    print(f"[Campaign {track_label}] Checking SODA inspections & vPIC VINs for {len(fleets)} candidate fleets...")
    dot_vins = fetch_inspected_vins_for_dots([f["dot_number"] for f in fleets])
    all_vins = list({v for vlist in dot_vins.values() for v in vlist})
    vin_mmy = decode_vins_batch(all_vins)

    mmy_cache = {}
    for mmy in vin_mmy.values():
        key = (mmy["make"], mmy["model"], mmy["year"])
        if key not in mmy_cache:
            raw_recalls = match_nhtsa_recalls(*key)
            mmy_cache[key] = [
                r for r in raw_recalls
                if not any(bad in (r.get("component") or "").upper() for bad in EXCLUDED_COMPONENT_KEYWORDS)
            ]

    pushed_count = 0
    utm_camp = f"campaign_{track_label.lower()}_cron"

    for fleet in fleets:
        if pushed_count >= daily_cap:
            break

        vins = dot_vins.get(fleet["dot_number"], [])
        if not vins:
            continue

        seen_vc = set()
        matched = []
        distinct_camps = set()
        affected_vins = set()

        for v in vins:
            mmy = vin_mmy.get(v)
            if not mmy:
                continue
            for r in mmy_cache.get((mmy["make"], mmy["model"], mmy["year"]), []):
                camp = r["campaign_number"]
                if (v, camp) in seen_vc:
                    continue
                seen_vc.add((v, camp))
                matched.append((v, mmy, r))
                distinct_camps.add(camp)
                affected_vins.add(v)

        if not matched:
            continue

        matched.sort(key=lambda item: (item[2].get("severity_score") or 0, item[1]["year"]), reverse=True)
        _, top_mmy, top_r = matched[0]
        comp_clean = (top_r.get("component") or "Safety Component").split(":")[0].strip().title()
        top_hook = (
            f"{top_mmy['year']} {top_mmy['make'].title()} {top_mmy['model'].title()} - "
            f"NHTSA {top_r['campaign_number']} ({comp_clean})"
        )

        first_name, last_name = extract_aligned_names("", "", fleet["email"])
        company = fleet["company_name"]

        if dry_run:
            print(f"   [DRY-RUN {track_label}] {company} ({fleet['email']} | {fleet['power_units']} units) -> {top_hook}")
            pushed_count += 1
            continue

        mv_res = verify_email_mv(fleet["email"])
        is_ok = mv_res == "ok"
        encoded_company = urllib.parse.quote(company, safe="")
        encoded_email = urllib.parse.quote(fleet["email"], safe="")
        sandbox_url = (
            f"https://recalllogic.ai/fleet?demo=true&org={encoded_company}"
            f"&email={encoded_email}&utm_source=instantly&utm_campaign={utm_camp}"
        )

        custom_vars = {
            "dot_number": fleet["dot_number"],
            "power_units": str(fleet["power_units"]),
            "state": fleet["state"],
            "inspected_vins_count": str(len(vins)),
            "affected_vins_count": str(len(affected_vins)),
            "distinct_recall_campaigns": str(len(distinct_camps)),
            "top_recall_hook": top_hook,
            "encoded_sandbox_url": sandbox_url,
        }

        instantly_id = push_to_instantly_v2(
            campaign_id, fleet["email"], first_name, last_name, company, custom_vars
        ) if is_ok else None

        supabase.table("leads").upsert({
            "email": fleet["email"],
            "first_name": first_name or None,
            "last_name": last_name or None,
            "company_name": company,
            "domain": fleet["email"].split("@")[-1],
            "fleet_size": fleet["power_units"],
            "city": fleet["city"] or None,
            "state": fleet["state"] or None,
            "phone": fleet["phone"] or None,
            "lead_type": "fleet_owner",
            "mv_result": mv_res,
            "mv_verified_at": datetime.now(timezone.utc).isoformat(),
            "qc_status": "approved" if is_ok else "rejected",
            "health_status": "ready_to_contact" if is_ok else "do_not_contact",
            "campaign_status": "in_campaign" if instantly_id else "staged",
            "deal_stage": "prospect",
            "pushed_to_instantly": bool(instantly_id),
            "instantly_lead_id": instantly_id,
            "instantly_campaign_id": campaign_id if instantly_id else None,
            "custom_variables": custom_vars,
        }, on_conflict="email").execute()

        if instantly_id:
            pushed_count += 1
            print(f"   [PUSHED {track_label}] {company} ({fleet['email']}) -> {top_hook}")
        time.sleep(0.15)

    return pushed_count


def build_recall_fleet_pools() -> Dict[str, List[Dict[str, Any]]]:
    """Builds state-indexed pools of high-recall fleets to personalize Campaign B & Campaign C hooks."""
    res = (
        supabase.table("leads")
        .select("company_name,state,fleet_size,custom_variables")
        .eq("lead_type", "fleet_owner")
        .eq("qc_status", "approved")
        .limit(300)
        .execute()
    )
    pools: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for r in res.data or []:
        cv = r.get("custom_variables") or {}
        dot = str(cv.get("dot_number") or "").strip()
        hook = str(cv.get("top_recall_hook") or "").replace("—", "-").replace("â€”", "-").strip()
        affected = int(cv.get("affected_vins_count") or 1)
        campaigns = int(cv.get("distinct_recall_campaigns") or 1)
        pu = int(cv.get("power_units") or r.get("fleet_size") or 25)
        st = str(r.get("state") or "NV").strip().upper()
        if dot and hook:
            item = {
                "fleet_name": clean_company_name(r.get("company_name") or "Regional Carrier"),
                "state": st,
                "dot_number": dot,
                "power_units": pu,
                "affected_vins": max(affected, 1),
                "open_recalls": max(campaigns, affected, 1),
                "top_recall_hook": hook,
            }
            pools[st].append(item)
            pools["NATIONAL"].append(item)

    for k in pools:
        pools[k].sort(key=lambda x: x["open_recalls"], reverse=True)
    return pools


def drain_staged_intermediary_track(
    track_label: str,
    lead_types: List[str],
    campaign_id: str,
    daily_cap: int,
    fleet_pools: Dict[str, List[Dict[str, Any]]],
    dry_run: bool = False,
) -> int:
    """
    Drains staged unpushed Commercial Brokers (Campaign B) or US Commercial Auto MGAs
    & Program Admins (Campaign C) from Supabase `leads`, validates via MillionVerifier,
    attaches live state-matched fleet recall hooks, and pushes to Instantly.
    """
    if not campaign_id:
        print(f"[Campaign {track_label}] Skipped: Set INSTANTLY_CAMPAIGN_{track_label}_ID in environment.")
        return 0

    candidates = []
    for lt in lead_types:
        res = (
            supabase.table("leads")
            .select("*")
            .eq("lead_type", lt)
            .not_.eq("pushed_to_instantly", True)
            .neq("health_status", "do_not_contact")
            .limit(daily_cap * 3)
            .execute()
        )
        candidates.extend(res.data or [])

    if not candidates:
        print(f"[Campaign {track_label}] 0 unpushed staged leads in Supabase (lead_types={lead_types}).")
        return 0

    national_pool = fleet_pools.get("NATIONAL") or [{
        "fleet_name": "Las Vegas Freight & Logistics",
        "state": "NV",
        "dot_number": "2841902",
        "power_units": 38,
        "affected_vins": 7,
        "open_recalls": 4,
        "top_recall_hook": "2023 Freightliner Cascadia - NHTSA 23V891 (Steering Axle Drag Link)",
    }]

    agency_counters: Dict[str, int] = defaultdict(int)
    pushed_count = 0
    utm_camp = f"campaign_{track_label.lower()}_cron"

    for lead in candidates:
        if pushed_count >= daily_cap:
            break

        email = clean_email(lead.get("email") or "")
        if not email or is_generic_role_email(email):
            if not dry_run:
                supabase.table("leads").update({"health_status": "do_not_contact"}).eq("id", lead["id"]).execute()
            continue

        company = clean_company_name(lead.get("company_name") or "", email)
        first_name, last_name = extract_aligned_names(
            lead.get("first_name") or "", lead.get("last_name") or "", email
        )
        state = str(lead.get("state") or "NV").strip().upper()[:2] or "NV"

        pool = fleet_pools.get(state) or national_pool
        fleet = pool[agency_counters[company] % len(pool)]
        agency_counters[company] += 1

        exposure_str = f"${fleet['affected_vins'] * 250000:,.0f}"
        encoded_company = urllib.parse.quote(company, safe="")
        encoded_email = urllib.parse.quote(email, safe="")
        sandbox_url = (
            f"https://recalllogic.ai/broker?demo=true&company={encoded_company}"
            f"&email={encoded_email}&utm_source=instantly&utm_campaign={utm_camp}"
        )

        custom_vars = {
            "state": state,
            "target_fleet_name": fleet["fleet_name"],
            "target_dot": fleet["dot_number"],
            "target_power_units": str(fleet["power_units"]),
            "open_recall_count": str(fleet["open_recalls"]),
            "affected_vins_count": str(fleet["affected_vins"]),
            "top_recall_hook": fleet["top_recall_hook"],
            "nuclear_exposure_est": exposure_str,
            "encoded_sandbox_url": sandbox_url,
        }

        if dry_run:
            print(f"   [DRY-RUN {track_label}] {company} ({email} | {state}) -> {fleet['fleet_name']}")
            pushed_count += 1
            continue

        mv_res = lead.get("mv_result")
        if not mv_res:
            mv_res = verify_email_mv(email)
            time.sleep(0.15)

        if mv_res != "ok":
            supabase.table("leads").update({
                "mv_result": mv_res,
                "qc_status": "rejected",
                "health_status": "do_not_contact",
            }).eq("id", lead["id"]).execute()
            continue

        instantly_id = push_to_instantly_v2(
            campaign_id, email, first_name, last_name, company, custom_vars
        )
        if instantly_id:
            supabase.table("leads").update({
                "mv_result": "ok",
                "qc_status": "approved",
                "health_status": "ready_to_contact",
                "pushed_to_instantly": True,
                "instantly_lead_id": instantly_id,
                "instantly_campaign_id": campaign_id,
                "campaign_status": "in_campaign",
                "first_name": first_name or None,
                "last_name": last_name or None,
                "company_name": company,
                "custom_variables": {**(lead.get("custom_variables") or {}), **custom_vars},
            }).eq("id", lead["id"]).execute()
            pushed_count += 1
            print(f"   [PUSHED {track_label}] {company} ({email} | {state}) -> {fleet['fleet_name']}")
        time.sleep(0.15)

    return pushed_count


def send_resend_digest(summary: Dict[str, int], dry_run: bool = False):
    if dry_run or not RESEND_API_KEY:
        return
    total = sum(summary.values())
    rows_html = "".join(
        f"<tr><td style='padding:8px 14px;border-bottom:1px solid #1e293b;'><strong>Campaign {k}</strong></td>"
        f"<td style='padding:8px 14px;border-bottom:1px solid #1e293b;'>{v} verified leads pushed</td></tr>"
        for k, v in summary.items()
    )
    html = f"""
    <div style="font-family:sans-serif;background:#060911;color:#e2e8f0;padding:24px;border-radius:8px;">
      <h2 style="color:#38bdf8;margin-top:0;">RecallLogic Daily Outbound Sync Complete</h2>
      <p>Automated cron run pushed <strong>{total}</strong> net-new MillionVerifier-verified leads into Instantly:</p>
      <table style="border-collapse:collapse;width:100%;max-width:480px;background:#0c1220;border:1px solid #1e293b;">
        {rows_html}
      </table>
    </div>
    """
    try:
        requests.post(
            "https://api.resend.com/emails",
            headers={
                "Authorization": f"Bearer {RESEND_API_KEY}",
                "Content-Type": "application/json",
            },
            json={
                "from": os.getenv("RESEND_FROM_EMAIL", "RecallLogic Automation <dennis@recalllogic.ai>"),
                "to": [DIGEST_TO_EMAIL],
                "subject": f"[RecallLogic Cron] {total} Net-New Leads Pushed Across Campaigns A-D",
                "html": html,
            },
            timeout=15,
        )
    except Exception as e:
        print(f"Resend digest warning: {e}")


def run_all_campaigns(
    cap_a: int = 15,
    cap_b: int = 15,
    cap_c: int = 15,
    cap_d: int = 20,
    dry_run: bool = False,
):
    print("=== RECALLLOGIC 4-CAMPAIGN DAILY OUTBOUND FEEDER ===")
    existing_emails, existing_dots = get_existing_supabase_keys()
    print(f"Loaded {len(existing_emails)} existing emails and {len(existing_dots)} DOTs from Supabase.\n")

    # Campaign A: US Enterprise Fleets (25-500 power units)
    try:
        fleets_a = fetch_fmcsa_segment(
            min_units=25, max_units=500, target_candidates=cap_a * 3,
            existing_emails=existing_emails, existing_dots=existing_dots,
        )
        pushed_a = enrich_and_push_fleet_track("A", CAMPAIGN_IDS["A"], fleets_a, daily_cap=cap_a, dry_run=dry_run)
    except Exception as exc:
        print(f"[Campaign A] Sync warning (continuing remaining campaigns): {exc}")
        pushed_a = 0

    # Campaign D: US Regional Fleets (5-24 power units)
    try:
        fleets_d = fetch_fmcsa_segment(
            min_units=5, max_units=24, target_candidates=cap_d * 3,
            existing_emails=existing_emails, existing_dots=existing_dots,
        )
        pushed_d = enrich_and_push_fleet_track("D", CAMPAIGN_IDS["D"], fleets_d, daily_cap=cap_d, dry_run=dry_run)
    except Exception as exc:
        print(f"[Campaign D] Sync warning (continuing remaining campaigns): {exc}")
        pushed_d = 0

    # Build recall-enriched fleet pools for Broker (B) & MGA/Program Admin (C) hooks
    fleet_pools = build_recall_fleet_pools()

    # Campaign B: Commercial Trucking Insurance Brokers
    pushed_b = drain_staged_intermediary_track(
        "B", ["commercial_broker", "broker"], CAMPAIGN_IDS["B"],
        daily_cap=cap_b, fleet_pools=fleet_pools, dry_run=dry_run,
    )

    # Campaign C: US MGAs & Program Admins (Commercial Auto)
    pushed_c = drain_staged_intermediary_track(
        "C", ["mga", "program_admin", "commercial_mga"], CAMPAIGN_IDS["C"],
        daily_cap=cap_c, fleet_pools=fleet_pools, dry_run=dry_run,
    )

    summary = {"A": pushed_a, "B": pushed_b, "C": pushed_c, "D": pushed_d}
    print(f"\n=== DAILY SUMMARY: {summary} ===")
    send_resend_digest(summary, dry_run=dry_run)
    return summary


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Unified 4-Campaign Daily Outbound Feeder (A, B, C, D).")
    parser.add_argument("--cap-a", type=int, default=15, help="Daily cap for Campaign A (25+ unit fleets)")
    parser.add_argument("--cap-b", type=int, default=15, help="Daily cap for Campaign B (Commercial Brokers)")
    parser.add_argument("--cap-c", type=int, default=15, help="Daily cap for Campaign C (US MGAs & Program Admins)")
    parser.add_argument("--cap-d", type=int, default=20, help="Daily cap for Campaign D (5-24 unit fleets)")
    parser.add_argument("--dry-run", action="store_true", help="Preview batch without calling MillionVerifier or Instantly")
    args = parser.parse_args()

    run_all_campaigns(
        cap_a=args.cap_a,
        cap_b=args.cap_b,
        cap_c=args.cap_c,
        cap_d=args.cap_d,
        dry_run=args.dry_run,
    )