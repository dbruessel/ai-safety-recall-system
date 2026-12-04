import os
import re
import glob
from pathlib import Path
import pandas as pd
from dotenv import load_dotenv
from supabase import create_client

# Resolve repo root so script works regardless of whether invoked from C:\dev\clean-repo or backend\scripts
repo_root = Path(__file__).resolve().parents[2]
for env_path in [repo_root / "backend" / ".env", repo_root / ".env.local", repo_root / ".env"]:
    if env_path.exists():
        load_dotenv(dotenv_path=env_path, override=False)

SUPABASE_URL = os.getenv("SUPABASE_URL") or os.getenv("NEXT_PUBLIC_SUPABASE_URL")
SUPABASE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SUPABASE_KEY")
supabase = create_client(SUPABASE_URL, SUPABASE_KEY) if (SUPABASE_URL and SUPABASE_KEY) else None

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


def find_census_file() -> Path:
    """Locates the FMCSA Company Census CSV/TXT file in data/raw/."""
    search_dirs = [
        repo_root / "data" / "raw",
        Path("data/raw"),
        repo_root / "backend" / "data" / "raw",
    ]
    for d in search_dirs:
        if d.exists():
            matches = sorted(
                [p for p in d.iterdir() if p.is_file() and p.suffix.lower() in {".csv", ".txt"}],
                key=lambda p: p.stat().st_mtime,
                reverse=True,
            )
            if matches:
                return matches[0]
    raise FileNotFoundError("Could not locate Company Census file in data/raw/. Ensure it is saved in that folder.")


def clean_email(raw_email: str) -> str:
    if not raw_email or str(raw_email).strip().lower() == "nan":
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
        r"transport|dispatch|safety|trucking|info|office|admin|fleet|logistics|accounting|billing|compliance|apinvoices|acctg",
        local,
    ):
        return True
    return False


def clean_company_name(name: str) -> str:
    if not name or str(name).strip().lower() == "nan":
        return ""
    s = str(name).strip().title()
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


def align_first_name(raw_officer_name: str, email: str) -> str:
    """
    Extracts the first name from FMCSA Company Officer ONLY if it matches the
    email owner; otherwise infers from first.last@ or clears to '' so
    Instantly renders {{firstName | there}}.
    """
    if not email or "@" not in email or is_generic_role_email(email):
        return ""

    local = email.split("@")[0].lower().strip()
    officer = str(raw_officer_name or "").strip()
    if officer.lower() == "nan":
        officer = ""

    candidate_fn = ""
    if officer:
        # Handle "LAST, FIRST" or "FIRST LAST"
        if "," in officer:
            parts = [p.strip() for p in officer.split(",") if p.strip()]
            candidate_fn = parts[1].split()[0] if len(parts) > 1 else parts[0].split()[0]
        else:
            candidate_fn = officer.split()[0]

    if candidate_fn:
        fn_lower = candidate_fn.lower()
        if fn_lower in local or (len(fn_lower) >= 3 and fn_lower[:3] in local):
            return candidate_fn.title()
        for full_n, nicks in NICKNAMES.items():
            if fn_lower == full_n and any(nk in local for nk in nicks):
                return candidate_fn.title()
            if fn_lower in nicks and (full_n in local or any(nk in local for nk in nicks)):
                return candidate_fn.title()

    for sep in [".", "_", "-"]:
        if sep in local:
            parts = local.split(sep)
            if len(parts) >= 2 and parts[0].isalpha() and parts[1].isalpha() and len(parts[0]) > 1:
                return parts[0].title()

    first_token = re.split(r"[._\-0-9]", local)[0]
    if first_token in COMMON_SHORT_NAMES:
        return first_token.title()
    if local.isalpha() and len(local) <= 4:
        return local.title()

    return ""


def get_col(df: pd.DataFrame, candidates: list[str]) -> str | None:
    cols_upper = {c.strip().upper(): c for c in df.columns}
    for cand in candidates:
        if cand.upper() in cols_upper:
            return cols_upper[cand.upper()]
    return None


def extract_fmcsa_fleets(min_units: int = 25, max_rows_to_stage: int = 250, push_to_supabase: bool = True):
    census_path = find_census_file()
    print(f"Reading raw FMCSA Census file from: {census_path}")

    # Fixed: engine='python' cannot be paired with low_memory=False; use dtype=str + on_bad_lines='skip'
    df = pd.read_csv(
        census_path,
        sep=None,
        engine="python",
        dtype=str,
        on_bad_lines="skip",
        encoding="utf-8",
        encoding_errors="replace",
    )
    print(f"Loaded {len(df):,} raw FMCSA records.")

    dot_col = get_col(df, ["DOT_NUMBER", "USDOT_NUMBER", "USDOT"])
    name_col = get_col(df, ["LEGAL_NAME", "COMPANY_NAME", "DBA_NAME"])
    dba_col = get_col(df, ["DBA_NAME"])
    email_col = get_col(df, ["EMAIL_ADDRESS", "EMAIL", "CONTACT_EMAIL"])
    units_col = get_col(df, ["NBR_POWER_UNIT", "POWER_UNITS", "TOT_PWR", "TOTAL_POWER_UNITS"])
    state_col = get_col(df, ["PHY_STATE", "STATE", "MAILING_STATE"])
    city_col = get_col(df, ["PHY_CITY", "CITY", "MAILING_CITY"])
    phone_col = get_col(df, ["TELEPHONE", "PHONE", "CELL_PHONE"])
    officer_col = get_col(df, ["COMPANY_OFFICER_1", "OFFICER_1", "PRINCIPAL_NAME", "COMPANY_OFFICER"])
    status_col = get_col(df, ["STATUS_CODE", "ACT_STAT", "CARRIER_STATUS"])

    if not all([dot_col, name_col, email_col, units_col]):
        raise ValueError(f"Missing required FMCSA columns. Found: {list(df.columns)[:20]}")

    # Filter active carriers if status column exists
    if status_col:
        df = df[df[status_col].fillna("A").str.strip().str.upper().isin(["A", "ACTIVE", ""])].copy()

    # Numeric power unit filter (default: 25+ units for Enterprise Campaign A)
    df["_units"] = pd.to_numeric(df[units_col], errors="coerce").fillna(0).astype(int)
    df = df[df["_units"] >= min_units].copy()
    print(f"Filtered to {len(df):,} active fleets with {min_units}+ power units.")

    # Clean & validate emails, strip role inboxes, deduplicate
    df["_clean_email"] = df[email_col].apply(clean_email)
    df = df[df["_clean_email"] != ""].copy()
    df = df[~df["_clean_email"].apply(is_generic_role_email)].copy()
    df = df.drop_duplicates(subset=["_clean_email"]).drop_duplicates(subset=[dot_col]).copy()
    print(f"Retained {len(df):,} unique, non-role corporate/carrier emails.")

    # Prioritize larger fleets first
    df = df.sort_values(by="_units", ascending=False).head(max_rows_to_stage).copy()

    records = []
    for _, row in df.iterrows():
        dot_num = str(row[dot_col]).strip()
        raw_comp = row[name_col] if pd.notna(row[name_col]) and str(row[name_col]).strip() else (row[dba_col] if dba_col else "")
        company = clean_company_name(raw_comp)
        email = row["_clean_email"]
        units = int(row["_units"])
        state = str(row[state_col]).strip().upper() if state_col and pd.notna(row[state_col]) else ""
        city = str(row[city_col]).strip().title() if city_col and pd.notna(row[city_col]) else ""
        phone = str(row[phone_col]).strip() if phone_col and pd.notna(row[phone_col]) else ""
        officer = str(row[officer_col]).strip() if officer_col and pd.notna(row[officer_col]) else ""
        first_name = align_first_name(officer, email)

        records.append({
            "dot_number": dot_num,
            "company_name": company,
            "email": email,
            "first_name": first_name,
            "power_units": units,
            "fleet_size": units,
            "state": state,
            "city": city,
            "phone": phone,
            "lead_type": "fleet_owner",
            "source": "fmcsa_census",
            "qc_status": "pending_enrichment",
            "pushed_to_instantly": False,
            "custom_variables": {
                "dot_number": dot_num,
                "power_units": str(units),
                "state": state,
            },
        })

    # Export local staging CSV for visibility/backup
    processed_dir = repo_root / "data" / "processed"
    processed_dir.mkdir(parents=True, exist_ok=True)
    out_csv = processed_dir / f"fmcsa_enterprise_fleets_{min_units}plus.csv"
    pd.DataFrame(records).to_csv(out_csv, index=False, encoding="utf-8")
    print(f"Saved {len(records)} extracted fleet leads to: {out_csv}")

    if push_to_supabase and supabase and records:
        existing_res = supabase.table("leads").select("email,dot_number").execute()
        existing_emails = {r["email"].lower() for r in (existing_res.data or []) if r.get("email")}
        existing_dots = {str(r["dot_number"]).strip() for r in (existing_res.data or []) if r.get("dot_number")}

        fresh = [
            r for r in records
            if r["email"].lower() not in existing_emails and r["dot_number"] not in existing_dots
        ]
        print(f"Staging {len(fresh)} net-new fleets into Supabase (skipped {len(records) - len(fresh)} duplicates)...")

        for i in range(0, len(fresh), 50):
            batch = fresh[i : i + 50]
            supabase.table("leads").insert(batch).execute()
        print(f"✓ Staged {len(fresh)} net-new 25+ unit fleets into Supabase!")


if __name__ == "__main__":
    extract_fmcsa_fleets(min_units=25, max_rows_to_stage=250, push_to_supabase=True)