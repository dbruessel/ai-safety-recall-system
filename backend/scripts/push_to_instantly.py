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

supabase = create_client(SUPABASE_URL, SUPABASE_KEY)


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

    # Guardrail: only push leads that have a populated top_recall_hook
    leads = [
        lead for lead in all_approved
        if (lead.get("custom_variables") or {}).get("top_recall_hook")
    ]
    skipped_no_hook = len(all_approved) - len(leads)

    print(
        f"Found {len(leads)} recall-enriched approved fleet_owner leads ready for Instantly Campaign A "
        f"(skipped {skipped_no_hook} without recall hook)..."
    )

    pushed = 0
    for lead in leads:
        cv = lead.get("custom_variables") or {}
        payload = {
            "campaign": campaign_a_id,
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
                "instantly_campaign_id": campaign_a_id,
            }).eq("id", lead["id"]).execute()
            pushed += 1
            print(f"   [PUSHED] {lead['company_name']} ({lead['email']})")
        else:
            print(f"   [ERROR {resp.status_code}] {lead['email']}: {resp.text}")

    print(f"\nDONE: Pushed {pushed}/{len(leads)} leads into Instantly Campaign A ({campaign_a_id}).")


if __name__ == "__main__":
    push_approved_fleet_leads()