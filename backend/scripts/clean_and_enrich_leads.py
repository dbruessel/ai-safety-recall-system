import os
import re
import pandas as pd
from supabase import create_client
from dotenv import load_dotenv

load_dotenv()

SUPABASE_URL = os.environ.get("SUPABASE_URL")
SUPABASE_KEY = os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
supabase = create_client(SUPABASE_URL, SUPABASE_KEY)

GENERIC_PREFIXES = {
    "info", "safety", "dispatch", "admin", "contact", "sales", "office", "support",
    "hr", "compliance", "order", "orders", "fleet", "ops", "operations", "service",
    "billing", "accounting", "ap", "acctg", "apinvoices", "transport", "transportation",
    "trucking", "logistics", "mail", "general", "help", "inquiries", "inquiry",
    "customerservice", "cs", "jobs", "careers", "staff", "maintenance", "hq", "towing"
}

def clean_company_name(name: str) -> str:
    if not name or str(name).strip().lower() == "nan":
        return ""
    s = str(name).strip()
    s = re.sub(r"'S\b", "'s", s)
    acronyms = {
        r'\bLlc\b': 'LLC',
        r'\bUsa\b': 'USA',
        r'\bLp\b': 'LP',
        r'\bLlp\b': 'LLP',
        r'\bPllc\b': 'PLLC',
    }
    for pat, rep in acronyms.items():
        s = re.sub(pat, rep, s)
    return s

def align_first_name(raw_first: str, email: str) -> str:
    fn = (raw_first or "").strip()
    if fn.lower() == "nan":
        fn = ""
    if not email or "@" not in email:
        return fn.title() if fn else ""

    local = email.split("@")[0].lower().strip()
    if local in GENERIC_PREFIXES or re.search(
        r"transport|dispatch|safety|trucking|info|office|admin|fleet|logistics|accounting|billing|compliance",
        local
    ):
        return ""

    if fn:
        fn_lower = fn.lower()
        if fn_lower in local or (len(fn_lower) >= 3 and fn_lower[:3] in local):
            return fn.title()
        # Mismatched DOT officer name vs actual email owner -> clear so template uses {{firstName | there}}
        return ""

    return ""

def clean_and_enrich():
    # 1. Fetch Sircon Sheet for Broker Domain Cross-Referencing
    sircon_url = "https://docs.google.com/spreadsheets/d/1Gv4IxaeNNcmTZaxhhd65E3ND7Q12SkRJxlnp0L2KIsU/export?format=csv"
    print("Fetching Sircon Master List for domain matching...")
    df_sircon = pd.read_csv(sircon_url)

    df_sircon.columns = [c.strip().lower() for c in df_sircon.columns]
    email_col = next((c for c in df_sircon.columns if "email" in c), None)
    name_col = next((c for c in df_sircon.columns if "name" in c), df_sircon.columns[0])

    domain_map = {}
    for _, row in df_sircon.iterrows():
        comp = str(row[name_col]).strip().upper()
        em = str(row[email_col]).strip() if email_col else ""
        if "@" in em:
            domain_map[comp] = {"email": em, "domain": em.split("@")[-1].lower()}

    # 2. Clean & Enrich Brokers in Supabase
    res_brokers = supabase.table("leads").select("*").eq("type", "broker").execute()
    brokers = res_brokers.data or []
    print(f"Cleaning and enriching {len(brokers)} brokers in Supabase...")

    titles = {"PRESIDENT", "SECRETARY", "TREASURER", "MMEMBER", "MANAGER", "GENPART", "DIRECTOR", "OFFICER"}
    cleaned_brokers = 0

    for lead in brokers:
        updates = {}
        raw_first = (lead.get("first_name") or "").strip()
        raw_last = (lead.get("last_name") or "").strip()

        if raw_first.upper() in titles:
            updates["first_name"] = raw_last.title() if raw_last.upper() != "NAN" else ""
            updates["last_name"] = ""

        comp_raw = lead.get("company_name") or ""
        cleaned_comp = clean_company_name(comp_raw)
        if cleaned_comp and cleaned_comp != comp_raw:
            updates["company_name"] = cleaned_comp

        comp_upper = cleaned_comp.strip().upper()
        match = domain_map.get(comp_upper)

        if match:
            updates["domain"] = match["domain"]
            f_name = updates.get("first_name", raw_first).lower()
            if f_name and f_name != "nan" and f_name.isalpha():
                updates["email"] = f"{f_name}@{match['domain']}"
            else:
                updates["email"] = match["email"]

        target_email = updates.get("email", lead.get("email") or "")
        target_first = updates.get("first_name", raw_first)
        aligned_first = align_first_name(target_first, target_email)
        if aligned_first != target_first:
            updates["first_name"] = aligned_first

        if updates:
            supabase.table("leads").update(updates).eq("id", lead["id"]).execute()
            cleaned_brokers += 1

    print(f"✓ Cleaned and enriched {cleaned_brokers} broker records in Supabase!")

    # 3. Clean Fleet Owners in Supabase (Company Capitalization, UTF-8 Recall Hooks, Name Alignment)
    res_fleets = supabase.table("leads").select("*").eq("lead_type", "fleet_owner").execute()
    fleets = res_fleets.data or []
    print(f"Cleaning {len(fleets)} fleet records in Supabase...")

    cleaned_fleets = 0
    for lead in fleets:
        updates = {}
        comp_raw = lead.get("company_name") or ""
        cleaned_comp = clean_company_name(comp_raw)
        if cleaned_comp and cleaned_comp != comp_raw:
            updates["company_name"] = cleaned_comp

        hook_raw = lead.get("top_recall_hook") or ""
        if "â€”" in hook_raw or "—" in hook_raw:
            updates["top_recall_hook"] = hook_raw.replace("â€”", "-").replace("—", "-")

        email = (lead.get("email") or "").strip()
        raw_first = (lead.get("first_name") or "").strip()
        aligned_first = align_first_name(raw_first, email)
        if aligned_first != raw_first:
            updates["first_name"] = aligned_first

        if updates:
            supabase.table("leads").update(updates).eq("id", lead["id"]).execute()
            cleaned_fleets += 1

    print(f"✓ Cleaned {cleaned_fleets} fleet records in Supabase!")

if __name__ == "__main__":
    clean_and_enrich()
