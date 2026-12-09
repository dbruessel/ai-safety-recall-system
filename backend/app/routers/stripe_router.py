import os
import stripe
from fastapi import APIRouter, Request, HTTPException, Header
from pydantic import BaseModel
from typing import Optional
from supabase import create_client, Client

router = APIRouter(prefix="/api/stripe", tags=["stripe"])

CAMPAIGN_G_NAME = "campaign_g_warm_brokers_pilot"

# Full-Price Stripe Price IDs
DEFAULT_GROWTH_PRICE_ID = "price_1Ud9duDQL6wtekozA7MqnATA"
DEFAULT_ENTERPRISE_PRICE_ID = "price_1Ud9glDQL6wtekozxAMSRzqV"
DEFAULT_BROKER_PRICE_ID = "price_1Ud9iWDQL6wtekozmnfjYw66"

# $99 Intro / Campaign G Stripe Price IDs
DEFAULT_BROKER_INTRO_99_PRICE_ID = "price_1UkYy0DQL6wtekozTLLfPAL4"
DEFAULT_GROWTH_INTRO_99_PRICE_ID = "price_1UkPcdDQL6wtekoz7OkHV5Hd"
DEFAULT_ENTERPRISE_INTRO_99_PRICE_ID = "price_1UkPl3DQL6wtekozy0EvKPaI"


def get_supabase_admin() -> Client:
    """Helper to lazily initialize Supabase Admin Client."""
    url = (os.getenv("SUPABASE_URL") or os.getenv("VITE_SUPABASE_URL") or "").strip()
    key = (os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SUPABASE_KEY") or "").strip()

    if not url or not key:
        raise HTTPException(
            status_code=500,
            detail="Supabase credentials missing from backend environment variables."
        )

    return create_client(url, key)


def normalize_tier_name(raw_tier: Optional[str]) -> str:
    """Normalize tier aliases across growth fleet, enterprise fleet, and broker tiers."""
    cleaned = (raw_tier or "growth").lower().strip()
    if cleaned in ["growth", "growth_fleet", "growth fleet", "standard"]:
        return "growth"
    if cleaned in ["enterprise", "enterprise_fleet", "enterprise fleet", "pro", "professional"]:
        return "enterprise"
    if cleaned in ["broker", "brokerage", "brokerage_practice", "brokerage practice"]:
        return "broker"
    return cleaned


class StripeCheckoutRequest(BaseModel):
    email: Optional[str] = None
    customer_email: Optional[str] = None
    tier: Optional[str] = "growth"
    company_name: Optional[str] = "My Fleet Co."
    user_id: Optional[str] = None
    profile_id: Optional[str] = None
    utm_campaign: Optional[str] = None
    campaign: Optional[str] = None
    offer_type: Optional[str] = None
    referring_broker: Optional[str] = None
    success_url: Optional[str] = "https://recalllogic.ai/taskboard/demo?checkout=success"
    cancel_url: Optional[str] = "https://recalllogic.ai/taskboard/demo?checkout=cancel"


class StripePortalRequest(BaseModel):
    email: Optional[str] = None
    customer_email: Optional[str] = None
    return_url: Optional[str] = "https://recalllogic.ai"


@router.post("/create-checkout-session")
async def create_checkout_session(payload: StripeCheckoutRequest):
    secret_key = (os.getenv("STRIPE_SECRET_KEY") or "").strip()
    if not secret_key:
        raise HTTPException(status_code=500, detail="STRIPE_SECRET_KEY is missing on server.")
    stripe.api_key = secret_key

    raw_email = (payload.email or payload.customer_email or "").strip()
    ignored_placeholders = {"admin@fleet.com", "test@test.com", "user@example.com", ""}

    target_email = None
    if raw_email and raw_email.lower() not in ignored_placeholders and not raw_email.lower().startswith("demo-"):
        target_email = raw_email

    tier = normalize_tier_name(payload.tier)
    company_name = (payload.company_name or "My Fleet Co.").strip()
    profile_id = (payload.profile_id or payload.user_id or "").strip()
    referring_broker = (payload.referring_broker or "").strip()

    campaign_key = (payload.utm_campaign or payload.campaign or "").strip().lower()
    is_campaign_g = (
        campaign_key == CAMPAIGN_G_NAME
        or bool(referring_broker)
        or (payload.offer_type or "").strip().lower() == "fleet_intro_99"
    )

    price_map = {
        "growth": (
            os.getenv("STRIPE_PRICE_GROWTH")
            or os.getenv("STRIPE_PRICE_STANDARD")
            or os.getenv("VITE_STRIPE_PRICE_STANDARD")
            or DEFAULT_GROWTH_PRICE_ID
        ).strip(),
        "enterprise": (
            os.getenv("STRIPE_PRICE_ENTERPRISE")
            or os.getenv("STRIPE_PRICE_PROFESSIONAL")
            or os.getenv("STRIPE_PRICE_PRO")
            or os.getenv("VITE_STRIPE_PRICE_PRO")
            or DEFAULT_ENTERPRISE_PRICE_ID
        ).strip(),
        "broker": (
            os.getenv("STRIPE_PRICE_BROKER")
            or os.getenv("STRIPE_PRICE_BROKERAGE")
            or os.getenv("VITE_STRIPE_PRICE_BROKER")
            or DEFAULT_BROKER_PRICE_ID
        ).strip(),
    }

    campaign_g_price_map = {
        "broker": (
            os.getenv("STRIPE_PRICE_BROKER_INTRO_99")
            or os.getenv("STRIPE_PRICE_BROKERAGE_INTRO_99")
            or DEFAULT_BROKER_INTRO_99_PRICE_ID
        ).strip(),
        "growth": (
            os.getenv("STRIPE_PRICE_GROWTH_INTRO_99")
            or DEFAULT_GROWTH_INTRO_99_PRICE_ID
        ).strip(),
        "enterprise": (
            os.getenv("STRIPE_PRICE_ENTERPRISE_INTRO_99")
            or os.getenv("STRIPE_PRICE_PRO_INTRO_99")
            or DEFAULT_ENTERPRISE_INTRO_99_PRICE_ID
        ).strip(),
    }

    rollover_tier_map = {
        "broker": "broker_995",
        "growth": "growth_495",
        "enterprise": "enterprise_1450",
    }

    if is_campaign_g and tier in campaign_g_price_map:
        price_id = campaign_g_price_map[tier]
    else:
        price_id = price_map.get(tier)

    offer_type = (payload.offer_type or ("fleet_intro_99" if is_campaign_g else "full_price")).strip()
    rollover_price_tier = rollover_tier_map.get(tier, tier)

    print(
        f"DEBUG: Initiating Stripe Checkout for email='{target_email or 'unspecified (editable)'}', "
        f"tier='{tier}', campaign='{campaign_key or 'none'}', is_campaign_g={is_campaign_g}, "
        f"offer_type='{offer_type}', referring_broker='{referring_broker or 'none'}', price_id='{price_id}'"
    )

    if not price_id or not price_id.startswith("price_"):
        raise HTTPException(
            status_code=400,
            detail=f"Stripe Price ID for tier '{tier}' is missing or invalid in server environment variables."
        )

    session_metadata = {
        "tier": tier,
        "company_name": company_name,
        "profile_id": profile_id,
        "rollover_price_tier": rollover_price_tier,
    }
    if campaign_key or is_campaign_g:
        session_metadata["campaign"] = campaign_key or CAMPAIGN_G_NAME
        session_metadata["utm_campaign"] = campaign_key or CAMPAIGN_G_NAME
    if is_campaign_g:
        session_metadata["offer_type"] = offer_type
    if referring_broker:
        session_metadata["referring_broker"] = referring_broker

    try:
        session_params = {
            "mode": "subscription",
            "line_items": [{"price": price_id, "quantity": 1}],
            "metadata": session_metadata,
            "subscription_data": {
                "metadata": session_metadata,
            },
            "success_url": payload.success_url or "https://recalllogic.ai/taskboard/demo?checkout=success",
            "cancel_url": payload.cancel_url or "https://recalllogic.ai/taskboard/demo?checkout=cancel",
        }

        if target_email:
            session_params["customer_email"] = target_email

        session = stripe.checkout.Session.create(**session_params)

        return {"url": session.url, "sessionId": session.id}

    except stripe.error.StripeError as e:
        error_msg = e.user_message or str(e)
        print(f"⚠️ Stripe API Error: {error_msg}")
        raise HTTPException(status_code=400, detail=f"Stripe Error: {error_msg}")
    except HTTPException as e:
        raise e
    except Exception as e:
        print(f"⚠️ General Checkout Error: {str(e)}")
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/create-portal-session")
async def create_portal_session(payload: StripePortalRequest):
    secret_key = (os.getenv("STRIPE_SECRET_KEY") or "").strip()
    if not secret_key:
        raise HTTPException(status_code=500, detail="STRIPE_SECRET_KEY is missing on server.")
    stripe.api_key = secret_key

    target_email = (payload.email or payload.customer_email or "").strip()
    if not target_email:
        raise HTTPException(status_code=400, detail="Customer email is required for billing portal.")

    try:
        customers = stripe.Customer.list(email=target_email, limit=1)
        if customers.data:
            customer_id = customers.data[0].id
        else:
            new_customer = stripe.Customer.create(email=target_email)
            customer_id = new_customer.id

        session = stripe.billingPortal.Session.create(
            customer=customer_id,
            return_url=payload.return_url or "https://recalllogic.ai",
        )
        return {"url": session.url}
    except Exception as e:
        print(f"⚠️ Stripe Portal Error: {str(e)}")
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/webhook")
async def stripe_webhook(request: Request, stripe_signature: str = Header(None)):
    secret_key = (os.getenv("STRIPE_SECRET_KEY") or "").strip()
    if secret_key:
        stripe.api_key = secret_key

    webhook_secret = (os.getenv("STRIPE_WEBHOOK_SECRET") or "").strip()
    payload = await request.body()

    try:
        event = stripe.Webhook.construct_event(
            payload, stripe_signature, webhook_secret
        )
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid payload")
    except stripe.error.SignatureVerificationError:
        raise HTTPException(status_code=400, detail="Invalid signature")

    if event["type"] == "checkout.session.completed":
        session = event["data"]["object"]

        customer_email = session.get("customer_details", {}).get("email") or session.get("customer_email")
        stripe_customer_id = session.get("customer")
        stripe_subscription_id = session.get("subscription")

        metadata = session.get("metadata", {})
        tier = normalize_tier_name(metadata.get("tier", "growth"))
        company_name = metadata.get("company_name", "My Fleet Co.").strip()
        profile_id = metadata.get("profile_id", "").strip()
        campaign = (metadata.get("campaign") or metadata.get("utm_campaign") or "").strip()
        offer_type = (metadata.get("offer_type") or "").strip()
        referring_broker = (metadata.get("referring_broker") or "").strip()

        tier_vehicle_limits = {
            "growth": 100,
            "enterprise": 250,
            "broker": 250,
        }
        vehicle_limit = tier_vehicle_limits.get(tier, 100)

        supabase_admin = get_supabase_admin()

        org_res = supabase_admin.table("organizations").upsert(
            {"name": company_name, "subscription_tier": tier},
            on_conflict="name"
        ).execute()

        org_id = org_res.data[0]["id"] if org_res.data else None

        update_payload = {
            "stripe_customer_id": stripe_customer_id,
            "stripe_subscription_id": stripe_subscription_id,
            "subscription_status": "active",
            "status": "active",
            "subscription_tier": tier,
            "vehicle_limit": vehicle_limit,
            "company_name": company_name,
            "organization_id": org_id,
        }

        if campaign:
            update_payload["campaign"] = campaign
        if offer_type:
            update_payload["offer_type"] = offer_type
        if referring_broker:
            update_payload["referring_broker"] = referring_broker

        try:
            if profile_id:
                supabase_admin.table("profiles").update(update_payload).eq("id", profile_id).execute()
                print(f"✅ Webhook provisioned active {tier} tier ({vehicle_limit} VINs) for profile ID {profile_id}")
            elif customer_email:
                supabase_admin.table("profiles").update(update_payload).eq("email", customer_email.strip()).execute()
                print(f"✅ Webhook provisioned active {tier} tier ({vehicle_limit} VINs) for {customer_email}")
        except Exception as db_err:
            update_payload.pop("campaign", None)
            update_payload.pop("offer_type", None)
            update_payload.pop("referring_broker", None)
            if profile_id:
                supabase_admin.table("profiles").update(update_payload).eq("id", profile_id).execute()
            elif customer_email:
                supabase_admin.table("profiles").update(update_payload).eq("email", customer_email.strip()).execute()
            print(f"⚠️ Profile update fell back without optional campaign columns: {db_err}")

    return {"status": "success"}