import os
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
CAMPAIGN_A_ID = os.environ["INSTANTLY_CAMPAIGN_A_ID"]

supabase = create_client(SUPABASE_URL, SUPABASE_KEY)


def push_approved_fleet_leads():
    res = (
        supabase.table("leads")
        .select("*")
        .eq("lead_type", "fleet_owner")
        .eq("qc_status", "approved")
        .eq("pushed_to_instantly", False)
        .execute()
    )
    leads = res.data or []
    print(f"Found {len(leads)} approved fleet_owner leads ready for Instantly Campaign A...")

    pushed = 0
    for lead in leads:
        cv = lead.get("custom_variables") or {}
        payload = {
            "campaign": CAMPAIGN_A_ID,
            "email": lead["email"],
            "company_name": lead["company_name"],
            "skip_if_in_workspace": True,
            "custom_variables": {
                "dot_number": str(cv.get("dot_number", "")),
                "power_units": str(cv.get("power_units", lead.get("fleet_size", ""))),
                "inspected_vins_count": str(cv.get("inspected_vins_count", "")),
                "affected_vins_count": str(cv.get("affected_vins_count", "")),
                "distinct_recall_campaigns": str(cv.get("distinct_recall_campaigns", "")),
                "top_recall_hook": str(cv.get("top_recall_hook", "")),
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
                "instantly_campaign_id": CAMPAIGN_A_ID,
                "campaign_status": "active",
            }).eq("id", lead["id"]).execute()
            pushed += 1
            print(f"   [PUSHED] {lead['company_name']} ({lead['email']})")
        else:
            print(f"   [ERROR {resp.status_code}] {lead['email']}: {resp.text}")

    print(f"\nDONE: Pushed {pushed}/{len(leads)} leads into Instantly Campaign A.")


if __name__ == "__main__":
    push_approved_fleet_leads()