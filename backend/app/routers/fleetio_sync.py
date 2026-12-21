import base64
import csv
from datetime import datetime, timezone, timedelta
import hashlib
import hmac
import io
import json
import logging
import os
import re
import time
from typing import Optional, List, Dict, Any
from urllib.parse import urlencode
import requests
from fastapi import APIRouter, HTTPException, BackgroundTasks, Request, Query, UploadFile, File, Form
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field

from app.services.fleetio_service import FleetioService

try:
    from app.engine import get_supabase_client
except ImportError:
    from supabase import create_client

    def get_supabase_client():
        url = os.getenv("SUPABASE_URL", "")
        key = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SUPABASE_KEY", "")
        return create_client(url, key)

logger = logging.getLogger(__name__)
if not logger.handlers:
    _uvicorn_err = logging.getLogger("uvicorn.error")
    if _uvicorn_err.handlers:
        logger.handlers = _uvicorn_err.handlers
        logger.setLevel(_uvicorn_err.level or logging.INFO)

router = APIRouter(prefix="/api/v1/integrations/fleetio", tags=["Fleetio Integration"])

FLEETIO_AUTHORIZE_URL = "https://secure.fleetio.com/oauth/authorize"
UUID_REGEX = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)

# Lightweight in-process deduplication cache for closely timed Fleetio events (TTL: 120s)
_RECENT_WEBHOOK_KEYS: Dict[str, float] = {}
_WEBHOOK_DEDUP_TTL_SECONDS = 120.0


def _is_duplicate_webhook(key: str) -> bool:
    now = time.monotonic()
    expired = [k for k, ts in _RECENT_WEBHOOK_KEYS.items() if now - ts > _WEBHOOK_DEDUP_TTL_SECONDS]
    for k in expired:
        _RECENT_WEBHOOK_KEYS.pop(k, None)
    if key in _RECENT_WEBHOOK_KEYS:
        return True
    _RECENT_WEBHOOK_KEYS[key] = now
    return False


def _valid_uuid_or_none(val: Optional[str]) -> Optional[str]:
    if not val:
        return None
    cleaned = str(val).strip()
    return cleaned if UUID_REGEX.match(cleaned) else None


def _resolve_profile_id_with_fallback(
    profile_id: Optional[str] = None,
    organization_id: Optional[str] = None,
) -> Optional[str]:
    direct = _valid_uuid_or_none(profile_id)
    if direct:
        return direct

    env_fallback = _valid_uuid_or_none(
        os.getenv("RECALLLOGIC_DEFAULT_PROFILE_ID")
        or os.getenv("FLEETIO_DEFAULT_PROFILE_ID")
        or "a65b6eb7-8cf0-438d-ae82-a791dc455825"
    )

    try:
        supabase = get_supabase_client()
        valid_org = _valid_uuid_or_none(organization_id)
        if valid_org:
            prof_res = (
                supabase.table("profiles")
                .select("id")
                .eq("organization_id", valid_org)
                .limit(1)
                .execute()
            )
            if prof_res.data and prof_res.data[0].get("id"):
                return _valid_uuid_or_none(prof_res.data[0]["id"])

        if organization_id:
            conn_res = (
                supabase.table("fleetio_connections")
                .select("profile_id")
                .eq("organization_id", organization_id)
                .not_.is_("profile_id", "null")
                .limit(1)
                .execute()
            )
            if conn_res.data and conn_res.data[0].get("profile_id"):
                return _valid_uuid_or_none(conn_res.data[0]["profile_id"])
    except Exception as lookup_err:
        logger.debug(f"Could not resolve profile_id from org/connections: {lookup_err}")

    return env_fallback


def _get_fleetio_webhook_secrets() -> List[str]:
    """
    Loads one or more Fleetio HMAC secrets from FLEETIO_WEBHOOK_SECRETS (preferred)
    or FLEETIO_WEBHOOK_SECRET (Render default), supporting comma- or newline-separated values.
    """
    raw = (
        os.getenv("FLEETIO_WEBHOOK_SECRETS")
        or os.getenv("FLEETIO_WEBHOOK_SECRET")
        or ""
    )
    secrets: List[str] = []
    for part in re.split(r"[,\r\n]+", raw):
        cleaned = part.strip().strip('"').strip("'")
        if cleaned:
            secrets.append(cleaned)
    return secrets


def _verify_fleetio_signature(
    raw_body: bytes,
    signature_header: Optional[str],
    secrets: List[str],
) -> bool:
    if not secrets or not signature_header:
        return False

    provided = signature_header.strip()
    if provided.lower().startswith("sha256="):
        provided = provided.split("=", 1)[1].strip()
    provided_lower = provided.lower()

    for secret in secrets:
        expected_hex = hmac.new(
            secret.encode("utf-8"),
            raw_body,
            hashlib.sha256,
        ).hexdigest()
        if hmac.compare_digest(expected_hex, provided_lower):
            return True
    return False


# =====================================================================
# OAUTH STATE & TOKEN REFRESH HELPERS
# =====================================================================
def _encode_oauth_state(payload: Dict[str, Any]) -> str:
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("utf-8").rstrip("=")


def _decode_oauth_state(state: Optional[str]) -> Dict[str, Any]:
    if not state:
        return {}
    try:
        padded = state + "=" * (-len(state) % 4)
        decoded = base64.urlsafe_b64decode(padded.encode("utf-8")).decode("utf-8")
        data = json.loads(decoded)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _refresh_and_build_oauth_service(
    supabase: Any,
    conn: Dict[str, Any],
    organization_id: Optional[str],
    force_refresh: bool = False,
) -> Optional[FleetioService]:
    stored_access = conn.get("access_token")
    stored_refresh = conn.get("refresh_token")
    stored_account = conn.get("account_token")
    expires_at_raw = conn.get("expires_at")

    needs_refresh = force_refresh
    if not needs_refresh and expires_at_raw:
        try:
            exp_dt = datetime.fromisoformat(str(expires_at_raw).replace("Z", "+00:00"))
            if exp_dt <= datetime.now(timezone.utc) + timedelta(minutes=5):
                needs_refresh = True
        except Exception:
            pass

    if needs_refresh and stored_refresh:
        try:
            refreshed = FleetioService.refresh_oauth_token(stored_refresh)
            stored_access = refreshed.get("access_token") or stored_access
            supabase.table("fleetio_connections").update({
                "access_token": stored_access,
                "refresh_token": refreshed.get("refresh_token") or stored_refresh,
                "expires_at": refreshed.get("expires_at"),
                "updated_at": datetime.now(timezone.utc).isoformat(),
            }).eq("id", conn["id"]).execute()
        except Exception as ref_err:
            logger.error(f"Fleetio token refresh failed for org {organization_id}: {ref_err}")

    if stored_access and stored_account:
        return FleetioService(
            access_token=stored_access,
            account_token=stored_account,
        )
    return None


def get_active_fleetio_service_for_org(
    organization_id: Optional[str] = None,
    api_token: Optional[str] = None,
    account_token: Optional[str] = None,
    access_token: Optional[str] = None,
) -> FleetioService:
    """
    Resolves a working FleetioService instance:
    1. Explicit credentials passed directly (API key, OAuth access_token, account_token)
    2. Stored OAuth connection in Supabase `fleetio_connections` (matching org_id or active OAuth row)
    3. Fallback to global env vars (FLEETIO_API_KEY + FLEETIO_ACCOUNT_TOKEN)
    """
    if (api_token or access_token) and account_token:
        return FleetioService(
            api_token=api_token,
            account_token=account_token,
            access_token=access_token,
        )

    supabase = get_supabase_client()
    conn_rows = []

    if organization_id:
        conn_res = (
            supabase.table("fleetio_connections")
            .select("*")
            .eq("organization_id", organization_id)
            .eq("status", "active")
            .order("updated_at", desc=True)
            .limit(1)
            .execute()
        )
        conn_rows = conn_res.data or []

        if not conn_rows:
            acct_res = (
                supabase.table("fleetio_connections")
                .select("*")
                .eq("account_token", organization_id)
                .eq("status", "active")
                .order("updated_at", desc=True)
                .limit(1)
                .execute()
            )
            conn_rows = acct_res.data or []

    if not conn_rows and not organization_id:
        fallback_res = (
            supabase.table("fleetio_connections")
            .select("*")
            .eq("status", "active")
            .order("updated_at", desc=True)
            .limit(1)
            .execute()
        )
        conn_rows = fallback_res.data or []

    if conn_rows:
        svc = _refresh_and_build_oauth_service(supabase, conn_rows[0], organization_id)
        if svc is not None:
            test_res = svc.test_connection()
            if test_res.get("valid"):
                return svc
            if "401" in str(test_res.get("error", "")) or "Invalid Fleetio token" in str(test_res.get("error", "")):
                refreshed_svc = _refresh_and_build_oauth_service(
                    supabase, conn_rows[0], organization_id, force_refresh=True
                )
                if refreshed_svc is not None:
                    return refreshed_svc
            return svc

    return FleetioService(api_token=api_token, account_token=account_token, access_token=access_token)


# =====================================================================
# NHTSA RECALL AUDIT HELPER (PUBLIC vPIC + RECALLS BY VEHICLE)
# =====================================================================
def check_vin_recalls(
    vin: str,
    fallback_make: Optional[str] = None,
    fallback_model: Optional[str] = None,
    fallback_year: Optional[Any] = None,
) -> Dict[str, Any]:
    clean_vin = (vin or "").strip().upper()
    decoded_info: Dict[str, Any] = {
        "make": (fallback_make or "").strip().upper() or None,
        "model": (fallback_model or "").strip().upper() or None,
        "year": int(fallback_year) if str(fallback_year or "").isdigit() else None,
    }

    if len(clean_vin) < 11:
        return {"recalls": [], "decoded": decoded_info}

    headers = {
        "User-Agent": "Mozilla/5.0 (compatible; RecallLogic-CustodyEngine/1.0; +https://recalllogic.ai)",
        "Accept": "application/json",
    }

    try:
        vpic_url = f"https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/{clean_vin}?format=json"
        vpic_res = requests.get(vpic_url, headers=headers, timeout=10)
        if vpic_res.status_code == 200:
            vpic_results = vpic_res.json().get("Results") or []
            if vpic_results:
                row = vpic_results[0]
                vpic_make = str(row.get("Make") or "").strip().upper()
                vpic_model = str(row.get("Model") or "").strip().upper()
                vpic_year = str(row.get("ModelYear") or "").strip()

                if vpic_make:
                    decoded_info["make"] = vpic_make
                if vpic_model:
                    decoded_info["model"] = vpic_model
                if vpic_year.isdigit():
                    decoded_info["year"] = int(vpic_year)
        else:
            logger.warning(f"NHTSA vPIC returned status {vpic_res.status_code} for VIN {clean_vin}")

        make = decoded_info.get("make")
        model = decoded_info.get("model")
        model_year = decoded_info.get("year")

        if not make or make == "COMMERCIAL" or not model or model == "POWER UNIT" or not model_year:
            return {"recalls": [], "decoded": decoded_info}

        recalls_url = "https://api.nhtsa.gov/recalls/recallsByVehicle"
        model_candidates = [model]
        if " " in model:
            short_model = model.split()[0].strip()
            if short_model and short_model not in model_candidates:
                model_candidates.append(short_model)

        for candidate_model in model_candidates:
            response = requests.get(
                recalls_url,
                headers=headers,
                params={"make": make, "model": candidate_model, "modelYear": str(model_year)},
                timeout=10,
            )
            if response.status_code == 200:
                data = response.json()
                raw_results = data.get("results") or []
                normalized = []
                for item in raw_results:
                    campaign = item.get("NHTSACampaignNumber") or item.get("CampaignNumber") or "UNKNOWN"
                    component = item.get("Component") or "SAFETY DEFECT"
                    summary = item.get("Summary") or "Safety defect identified by NHTSA."
                    remedy = item.get("Remedy") or "Contact authorized OEM dealer for remedy."
                    normalized.append({
                        "campaign_number": campaign,
                        "component": component,
                        "summary": summary,
                        "remedy": remedy,
                        "status": "open",
                    })
                return {"recalls": normalized, "decoded": decoded_info}
            elif response.status_code == 400:
                logger.info(f"NHTSA 400 for model '{candidate_model}', trying fallback token if available")
                continue
            else:
                logger.warning(
                    f"NHTSA recallsByVehicle returned {response.status_code} for {model_year} {make} {candidate_model}"
                )
    except Exception as e:
        logger.error(f"Error querying NHTSA for VIN {clean_vin}: {e}")

    return {"recalls": [], "decoded": decoded_info}


# =====================================================================
# SINGLE VEHICLE AUDIT & PERSISTENCE HELPER
# =====================================================================
def audit_and_persist_single_vehicle(
    vehicle_dict: Dict[str, Any],
    api_token: Optional[str] = None,
    account_token: Optional[str] = None,
    access_token: Optional[str] = None,
    organization_id: Optional[str] = None,
    profile_id: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    vin = vehicle_dict.get("vin")
    if not vin:
        logger.warning("Vehicle missing VIN; skipping audit.")
        return None

    vin = vin.strip().upper()
    fleetio_veh_id = str(vehicle_dict.get("fleetio_id") or vehicle_dict.get("id", "")).strip()
    fleetio_provision_error: Optional[str] = None

    nhtsa_lookup = check_vin_recalls(
        vin=vin,
        fallback_make=vehicle_dict.get("make"),
        fallback_model=vehicle_dict.get("model"),
        fallback_year=vehicle_dict.get("year"),
    )
    recalls = nhtsa_lookup.get("recalls", [])
    decoded_specs = nhtsa_lookup.get("decoded", {})

    resolved_make = decoded_specs.get("make") or vehicle_dict.get("make") or "COMMERCIAL"
    resolved_model = decoded_specs.get("model") or vehicle_dict.get("model") or "POWER UNIT"
    resolved_year = decoded_specs.get("year") or (
        int(vehicle_dict["year"]) if str(vehicle_dict.get("year", "")).isdigit() else 2023
    )

    enriched_vehicle = {
        **vehicle_dict,
        "vin": vin,
        "make": resolved_make,
        "model": resolved_model,
        "year": resolved_year,
    }

    fleetio = None
    try:
        fleetio = get_active_fleetio_service_for_org(
            organization_id=organization_id,
            api_token=api_token,
            account_token=account_token,
            access_token=access_token,
        )
    except Exception as fleetio_init_err:
        logger.warning(f"No active Fleetio credentials for VIN {vin}; running NHTSA-only audit: {fleetio_init_err}")

    supabase = get_supabase_client()

    if not fleetio_veh_id and fleetio is not None:
        prov_res = fleetio.create_or_find_vehicle(enriched_vehicle)
        fleetio_record = prov_res.get("vehicle")
        fleetio_provision_error = prov_res.get("error")
        if fleetio_record and fleetio_record.get("id"):
            fleetio_veh_id = str(fleetio_record["id"])
            logger.info(f"Provisioned/matched Fleetio vehicle ID {fleetio_veh_id} for VIN {vin}")

    active_recalls = [r for r in recalls if r.get("status") == "open"]
    has_defect = len(active_recalls) > 0
    primary_recall = active_recalls[0] if has_defect else {}

    component_str = primary_recall.get("component", "").lower()
    is_critical = any(
        kw in component_str
        for kw in ["brake", "steering", "airbag", "fire", "fuel", "suspension", "drag link"]
    )

    campaign_number = primary_recall.get("campaign_number", "CLEAN")
    component_display = primary_recall.get("component", "No Open NHTSA Defect Campaigns")
    defect_summary = f"{campaign_number} — {component_display}" if has_defect else "No Open NHTSA Defect Campaigns"

    fleetio_wo_id = None
    fleetio_wo_external_id = None
    fleetio_wo_url = None
    fleetio_issue_id = None
    is_remediated_in_fleetio = False

    if fleetio_veh_id and fleetio is not None:
        existing_wos = fleetio.get_vehicle_work_orders(fleetio_veh_id)
        if existing_wos:
            latest_wo = existing_wos[0]
            wo_num = str(latest_wo.get("number") or latest_wo.get("id"))
            fleetio_wo_external_id = str(latest_wo.get("id") or "")
            fleetio_wo_id = f"WO #{wo_num}"
            if fleetio_wo_external_id:
                fleetio_wo_url = f"https://secure.fleetio.com/{fleetio.account_token}/work_orders/{fleetio_wo_external_id}"

            wo_status = ""
            if isinstance(latest_wo.get("work_order_status"), dict):
                wo_status = latest_wo["work_order_status"].get("name", "")
            else:
                wo_status = str(latest_wo.get("status", ""))

            if any(k in wo_status.lower() for k in ["complete", "closed"]):
                is_remediated_in_fleetio = True

    if has_defect and not fleetio_wo_id and fleetio_veh_id and fleetio is not None:
        try:
            wo_res = fleetio.create_work_order(fleetio_veh_id, primary_recall, vin=vin)
            if wo_res:
                fleetio_wo_external_id = str(wo_res.get("id") or "")
                fleetio_wo_id = f"WO #{wo_res.get('number', wo_res.get('id'))}"
                fleetio_wo_url = wo_res.get("url") or (
                    f"https://secure.fleetio.com/{fleetio.account_token}/work_orders/{fleetio_wo_external_id}"
                    if fleetio_wo_external_id
                    else None
                )
        except Exception as wo_err:
            logger.error(f"Failed to dispatch Fleetio Work Order for {vin}: {wo_err}")

        try:
            fleetio_issue_id = fleetio.create_safety_recall_issue(fleetio_veh_id, primary_recall)
        except Exception as issue_err:
            logger.error(f"Failed to dispatch Fleetio Issue for {vin}: {issue_err}")

    if not has_defect or is_remediated_in_fleetio:
        compliance_status = "CLEARED"
        punitive_exposure = 0
        if is_remediated_in_fleetio:
            remedy_logistics = f"Closed in Fleetio ({fleetio_wo_id})"
        elif fleetio_provision_error:
            remedy_logistics = f"NHTSA Defect-Free • Fleetio Sync Note: {fleetio_provision_error[:120]}"
        else:
            remedy_logistics = "NHTSA Safety Certified Defect-Free"
    else:
        compliance_status = "OPEN"
        punitive_exposure = 250000 if is_critical else 0
        if fleetio_wo_id:
            remedy_logistics = f"Fleetio Work Order Issued ({fleetio_wo_id})"
        elif fleetio_provision_error:
            remedy_logistics = f"Remediation Required • Fleetio Sync Note: {fleetio_provision_error[:120]}"
        else:
            remedy_logistics = "Remediation Required"

    unit_name = vehicle_dict.get("name") or vehicle_dict.get("unit_number") or f"UNIT-{vin[-4:]}"
    meter_reading = (
        vehicle_dict.get("meter_reading")
        or vehicle_dict.get("primary_meter_value")
        or vehicle_dict.get("fleetio_meter_reading")
    )

    vehicle_data: Dict[str, Any] = {
        "vin": vin,
        "unit_number": unit_name,
        "make": str(resolved_make).upper(),
        "model": str(resolved_model).upper(),
        "year": int(resolved_year),
        "fleetio_vehicle_id": fleetio_veh_id or None,
        "fleetio_meter_reading": meter_reading,
        "campaign_id": campaign_number,
        "safety_recall_details": defect_summary,
        "compliance_status": compliance_status,
        "punitive_exposure": punitive_exposure,
        "remedy_logistics": remedy_logistics,
        "work_order_id": fleetio_wo_id,
    }

    valid_org_uuid = _valid_uuid_or_none(organization_id)
    valid_prof_uuid = _resolve_profile_id_with_fallback(
        profile_id=profile_id,
        organization_id=organization_id,
    )
    if valid_org_uuid:
        vehicle_data["organization_id"] = valid_org_uuid
    if valid_prof_uuid:
        vehicle_data["profile_id"] = valid_prof_uuid

    vehicle_res = (
        supabase.table("monitored_vehicles")
        .upsert(vehicle_data, on_conflict="vin")
        .execute()
    )

    if vehicle_res.data and has_defect:
        saved_vehicle_id = vehicle_res.data[0]["id"]
        task_data = {
            "vehicle_id": saved_vehicle_id,
            "campaign_number": campaign_number,
            "component": primary_recall.get("component"),
            "summary": primary_recall.get("summary"),
            "remedy": primary_recall.get("remedy"),
            "severity_score": 9.5 if is_critical else 6.0,
            "nuclear_liability_flag": is_critical,
            "fleetio_issue_id": fleetio_issue_id,
            "status": "closed" if is_remediated_in_fleetio else "open",
        }
        supabase.table("recall_tasks").upsert(
            task_data, on_conflict="vehicle_id,campaign_number"
        ).execute()

    if fleetio_wo_external_id or fleetio_wo_url:
        vehicle_data["fleetio_work_order_id"] = fleetio_wo_external_id
        vehicle_data["fleetio_work_order_url"] = fleetio_wo_url

    logger.info(f"Audited VIN {vin}: Status={compliance_status}, FleetioID={fleetio_veh_id}, Exposure=${punitive_exposure:,}")
    return vehicle_data


# =====================================================================
# BACKGROUND BATCH SYNC TASK (MULTI-TENANT + ENV FALLBACK)
# =====================================================================
def run_fleetio_sync_task(
    api_token: Optional[str] = None,
    account_token: Optional[str] = None,
    access_token: Optional[str] = None,
    organization_id: Optional[str] = None,
    profile_id: Optional[str] = None,
):
    try:
        if api_token or access_token or account_token or organization_id:
            fleetio = get_active_fleetio_service_for_org(
                organization_id=organization_id,
                api_token=api_token,
                account_token=account_token,
                access_token=access_token,
            )
            vehicles = fleetio.fetch_active_vehicles()
            synced_count = 0
            for v in vehicles:
                if v.get("vin"):
                    audit_and_persist_single_vehicle(
                        vehicle_dict=v,
                        api_token=api_token,
                        account_token=account_token,
                        access_token=access_token,
                        organization_id=organization_id,
                        profile_id=profile_id,
                    )
                    synced_count += 1
            logger.info(f"Fleetio batch sync finished (org={organization_id or 'default'}): {synced_count} vehicles audited.")
            return

        supabase = get_supabase_client()
        try:
            conns_res = (
                supabase.table("fleetio_connections")
                .select("*")
                .eq("status", "active")
                .execute()
            )
            active_conns = conns_res.data or []
        except Exception as db_err:
            logger.warning(f"Could not query fleetio_connections table: {db_err}")
            active_conns = []

        for conn in active_conns:
            org_id = conn.get("organization_id")
            prof_id = conn.get("profile_id")
            try:
                fleetio = get_active_fleetio_service_for_org(organization_id=org_id)
                vehicles = fleetio.fetch_active_vehicles()
                for v in vehicles:
                    if v.get("vin"):
                        audit_and_persist_single_vehicle(
                            vehicle_dict=v,
                            organization_id=org_id,
                            profile_id=prof_id,
                        )
                logger.info(f"Synced {len(vehicles)} Fleetio vehicles for OAuth org={org_id}")
            except Exception as org_err:
                logger.error(f"Fleetio OAuth sync failed for org={org_id}: {org_err}")

        if os.getenv("FLEETIO_API_KEY") and os.getenv("FLEETIO_ACCOUNT_TOKEN"):
            fleetio = FleetioService()
            vehicles = fleetio.fetch_active_vehicles()
            for v in vehicles:
                if v.get("vin"):
                    audit_and_persist_single_vehicle(vehicle_dict=v)
            logger.info(f"Fleetio default env sync finished: {len(vehicles)} vehicles audited.")

    except Exception as e:
        logger.error(f"Error during Fleetio background sync: {str(e)}", exc_info=True)


# =====================================================================
# OAUTH 2.0 CONNECT, CALLBACK & STATUS ENDPOINTS
# =====================================================================
@router.get("/connect")
async def fleetio_oauth_connect(
    organization_id: Optional[str] = Query(None),
    profile_id: Optional[str] = Query(None),
    redirect_after: Optional[str] = Query("https://recalllogic.ai/fleet"),
):
    client_id = os.getenv("FLEETIO_CLIENT_ID")
    redirect_uri = os.getenv("FLEETIO_REDIRECT_URI")

    if not client_id or not redirect_uri:
        raise HTTPException(
            status_code=500,
            detail="Fleetio OAuth is not configured on the server (missing FLEETIO_CLIENT_ID or FLEETIO_REDIRECT_URI).",
        )

    state = _encode_oauth_state({
        "organization_id": organization_id,
        "profile_id": profile_id,
        "redirect_after": redirect_after or "https://recalllogic.ai/fleet",
    })

    params = urlencode({
        "response_type": "code",
        "client_id": client_id.strip(),
        "redirect_uri": redirect_uri.strip(),
        "state": state,
    })

    return RedirectResponse(url=f"{FLEETIO_AUTHORIZE_URL}?{params}", status_code=302)


@router.get("/callback")
async def fleetio_oauth_callback(
    background_tasks: BackgroundTasks,
    code: Optional[str] = Query(None),
    state: Optional[str] = Query(None),
    error: Optional[str] = Query(None),
    error_description: Optional[str] = Query(None),
):
    state_data = _decode_oauth_state(state)
    frontend_redirect = state_data.get("redirect_after") or "https://recalllogic.ai/fleet"
    separator = "&" if "?" in frontend_redirect else "?"

    if error or not code:
        reason = error_description or error or "authorization_declined"
        logger.warning(f"Fleetio OAuth callback returned error: {reason}")
        return RedirectResponse(
            url=f"{frontend_redirect}{separator}fleetio=error&reason={reason}",
            status_code=302,
        )

    try:
        token_bundle = FleetioService.exchange_oauth_code(code=code)
        access_token = token_bundle.get("access_token")
        refresh_token = token_bundle.get("refresh_token")
        account_token = (token_bundle.get("account_token") or os.getenv("FLEETIO_ACCOUNT_TOKEN") or "").strip()
        expires_at = token_bundle.get("expires_at")

        if not access_token or not account_token:
            raise ValueError("Fleetio did not return both access_token and account_token.")

        org_id = state_data.get("organization_id") or f"fleetio_{account_token[:12]}"
        prof_id = _valid_uuid_or_none(state_data.get("profile_id"))

        supabase = get_supabase_client()
        connection_record: Dict[str, Any] = {
            "organization_id": org_id,
            "account_token": account_token,
            "access_token": access_token,
            "refresh_token": refresh_token,
            "expires_at": expires_at,
            "status": "active",
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
        if prof_id:
            connection_record["profile_id"] = prof_id

        supabase.table("fleetio_connections").upsert(
            connection_record,
            on_conflict="account_token",
        ).execute()

        background_tasks.add_task(
            run_fleetio_sync_task,
            access_token=access_token,
            account_token=account_token,
            organization_id=org_id,
            profile_id=prof_id,
        )

        logger.info(f"Fleetio OAuth connected successfully for org={org_id}, account_token={account_token[:6]}...")
        return RedirectResponse(
            url=f"{frontend_redirect}{separator}fleetio=connected&org={org_id}",
            status_code=302,
        )
    except Exception as exc:
        logger.error(f"Fleetio OAuth callback failure: {exc}", exc_info=True)
        return RedirectResponse(
            url=f"{frontend_redirect}{separator}fleetio=error&reason=token_exchange_failed",
            status_code=302,
        )


@router.get("/status")
async def fleetio_connection_status(organization_id: Optional[str] = Query(None)):
    supabase = get_supabase_client()
    if organization_id:
        res = (
            supabase.table("fleetio_connections")
            .select("id, organization_id, account_token, status, updated_at")
            .eq("organization_id", organization_id)
            .eq("status", "active")
            .limit(1)
            .execute()
        )
        if res.data:
            row = res.data[0]
            return {
                "connected": True,
                "mode": "oauth",
                "organization_id": row.get("organization_id"),
                "updated_at": row.get("updated_at"),
            }

    any_active = (
        supabase.table("fleetio_connections")
        .select("id, organization_id, account_token, status, updated_at")
        .eq("status", "active")
        .order("updated_at", desc=True)
        .limit(1)
        .execute()
    )
    if any_active.data:
        row = any_active.data[0]
        return {
            "connected": True,
            "mode": "oauth",
            "organization_id": row.get("organization_id"),
            "updated_at": row.get("updated_at"),
        }

    if os.getenv("FLEETIO_API_KEY") and os.getenv("FLEETIO_ACCOUNT_TOKEN"):
        return {
            "connected": True,
            "mode": "api_key",
            "organization_id": organization_id or "default",
        }

    return {"connected": False, "mode": None}


# =====================================================================
# MANUAL SYNC, CSV BATCH PROVISIONING, WO DISPATCH & WEBHOOK ENDPOINTS
# =====================================================================
class FleetioSyncRequest(BaseModel):
    api_token: Optional[str] = Field(None, description="Fleetio API User Key/Token (defaults to env)")
    account_token: Optional[str] = Field(None, description="Fleetio Account Token (defaults to env)")
    organization_id: Optional[str] = Field(None, description="Supabase Organization ID")
    profile_id: Optional[str] = Field(None, description="Supabase Profile ID")


class FleetioDispatchWoRequest(BaseModel):
    organization_id: Optional[str] = None
    profile_id: Optional[str] = None
    vin: str
    unit_number: Optional[str] = None
    campaign_id: Optional[str] = None
    safety_recall_details: Optional[str] = None


@router.post("/sync")
async def sync_fleetio_fleet(
    payload: FleetioSyncRequest,
    background_tasks: BackgroundTasks,
):
    try:
        fleetio = get_active_fleetio_service_for_org(
            organization_id=payload.organization_id,
            api_token=payload.api_token,
            account_token=payload.account_token,
        )
        _ = fleetio.fetch_active_vehicles()
    except Exception as e:
        raise HTTPException(
            status_code=400,
            detail=f"Fleetio API connection or authentication failed: {str(e)}",
        )

    background_tasks.add_task(
        run_fleetio_sync_task,
        api_token=payload.api_token,
        account_token=payload.account_token,
        organization_id=payload.organization_id,
        profile_id=payload.profile_id,
    )

    return {
        "status": "processing",
        "message": "Fleetio sync running in background. Vehicles and Work Orders are updating.",
    }


@router.post("/dispatch-wo")
async def dispatch_single_fleetio_work_order(payload: FleetioDispatchWoRequest):
    clean_vin = payload.vin.strip().upper()
    if len(clean_vin) < 11:
        raise HTTPException(status_code=400, detail="Valid 17-character VIN is required.")

    try:
        fleetio = get_active_fleetio_service_for_org(organization_id=payload.organization_id)
    except Exception as auth_err:
        raise HTTPException(status_code=400, detail=f"Fleetio not connected: {auth_err}")

    nhtsa_lookup = check_vin_recalls(clean_vin)
    decoded = nhtsa_lookup.get("decoded", {})
    recalls = nhtsa_lookup.get("recalls", [])

    prov = fleetio.create_or_find_vehicle({
        "vin": clean_vin,
        "unit_number": payload.unit_number or f"UNIT-{clean_vin[-4:]}",
        "make": decoded.get("make") or "COMMERCIAL",
        "model": decoded.get("model") or "POWER UNIT",
        "year": decoded.get("year") or 2023,
    })
    fleetio_veh = prov.get("vehicle")
    if not fleetio_veh or not fleetio_veh.get("id"):
        raise HTTPException(
            status_code=422,
            detail=prov.get("error") or f"Unable to match or provision VIN {clean_vin} in Fleetio.",
        )

    fleetio_veh_id = str(fleetio_veh["id"])
    recall_payload = recalls[0] if recalls else {
        "campaign_number": payload.campaign_id or "NHTSA-RECALL",
        "component": payload.safety_recall_details or "SAFETY RECALL",
        "summary": payload.safety_recall_details or "Federal safety defect remediation.",
        "remedy": "Contact authorized OEM dealer for remedy.",
    }

    wo_res = fleetio.create_work_order(fleetio_veh_id, recall_payload, vin=clean_vin)
    if not wo_res:
        raise HTTPException(status_code=502, detail="Fleetio Work Order creation failed.")

    fleetio.create_safety_recall_issue(fleetio_veh_id, recall_payload)
    wo_label = f"WO #{wo_res.get('number', wo_res.get('id'))}"
    wo_url = wo_res.get("url") or f"https://secure.fleetio.com/{fleetio.account_token}/work_orders/{wo_res.get('id')}"

    supabase = get_supabase_client()
    supabase.table("monitored_vehicles").update({
        "fleetio_vehicle_id": fleetio_veh_id,
        "compliance_status": "SCHEDULED",
        "punitive_exposure": 0,
        "work_order_id": wo_label,
        "remedy_logistics": f"In Shop Custody • Dispatched to Fleetio ({wo_label})",
    }).eq("vin", clean_vin).execute()

    return {
        "status": "dispatched",
        "fleetio_vehicle_id": fleetio_veh_id,
        "fleetio_work_order_id": str(wo_res.get("id")),
        "work_order_id": wo_label,
        "fleetio_wo_url": wo_url,
    }


@router.post("/import-csv")
async def import_fleet_csv_and_sync_fleetio(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    organization_id: Optional[str] = Form(None),
    profile_id: Optional[str] = Form(None),
):
    raw_bytes = await file.read()
    try:
        decoded = raw_bytes.decode("utf-8-sig")
    except UnicodeDecodeError:
        decoded = raw_bytes.decode("latin-1")

    reader = csv.DictReader(io.StringIO(decoded))
    vehicles_to_process: List[Dict[str, Any]] = []

    for row in reader:
        normalized = {str(k).strip().lower(): (v.strip() if v else "") for k, v in row.items() if k}
        vin = normalized.get("vin") or normalized.get("vin/sn") or normalized.get("chassis_vin")
        if not vin or len(vin) < 11:
            continue

        vehicles_to_process.append({
            "vin": vin.upper(),
            "unit_number": normalized.get("unit_number") or normalized.get("unit") or normalized.get("name") or f"UNIT-{vin[-4:].upper()}",
            "year": normalized.get("year") or "2023",
            "make": normalized.get("make") or "COMMERCIAL",
            "model": normalized.get("model") or "POWER UNIT",
            "vehicle_type_name": normalized.get("vehicle_type_name") or normalized.get("type"),
            "fleetio_meter_reading": normalized.get("fleetio_meter_reading") or normalized.get("odometer") or normalized.get("meter_reading"),
        })

    if not vehicles_to_process:
        raise HTTPException(status_code=400, detail="No valid 17-character VIN rows found in uploaded CSV.")

    def _process_csv_batch(rows: List[Dict[str, Any]], org_id: Optional[str], prof_id: Optional[str]):
        for v in rows:
            try:
                audit_and_persist_single_vehicle(
                    vehicle_dict=v,
                    organization_id=org_id,
                    profile_id=prof_id,
                )
            except Exception as row_err:
                logger.error(f"CSV batch audit failed for VIN {v.get('vin')}: {row_err}")

    background_tasks.add_task(_process_csv_batch, vehicles_to_process, organization_id, profile_id)

    return {
        "status": "processing",
        "queued_count": len(vehicles_to_process),
        "message": f"Queued {len(vehicles_to_process)} vehicles for Fleetio provisioning, NHTSA recall audit, and Work Order dispatch.",
    }


@router.post("/webhook")
async def fleetio_webhook_listener(
    request: Request,
    background_tasks: BackgroundTasks,
):
    raw_body = await request.body()
    sig_header = request.headers.get("X-Fleetio-Webhook-Signature")
    secrets = _get_fleetio_webhook_secrets()
    if not _verify_fleetio_signature(raw_body, sig_header, secrets):
        logger.warning(
            f"Rejected Fleetio webhook: invalid or missing X-Fleetio-Webhook-Signature (configured_secrets={len(secrets)})."
        )
        raise HTTPException(status_code=401, detail="Invalid webhook signature")

    try:
        payload = json.loads(raw_body.decode("utf-8"))
        event_type = str(payload.get("event") or "").lower()
        data = payload.get("payload") or payload.get("data") or payload
        supabase = get_supabase_client()

        delivery_id = (
            request.headers.get("X-Fleetio-Webhook-Delivery-ID")
            or request.headers.get("X-Request-Id")
            or ""
        ).strip()
        body_hash = hashlib.sha256(raw_body).hexdigest()[:16]
        dedup_key = delivery_id or f"{event_type}:{body_hash}"
        if _is_duplicate_webhook(dedup_key):
            logger.info(f"Duplicate Fleetio webhook suppressed ({dedup_key}).")
            return {"received": True, "action": "deduplicated"}

        webhook_account_token = (
            payload.get("account_token")
            or payload.get("account_url_token")
            or (data.get("account_token") if isinstance(data, dict) else None)
            or (data.get("account_url_token") if isinstance(data, dict) else None)
        )
        resolved_org_id = None
        resolved_prof_id = None
        if webhook_account_token:
            conn_res = (
                supabase.table("fleetio_connections")
                .select("organization_id, profile_id")
                .eq("account_token", webhook_account_token)
                .eq("status", "active")
                .limit(1)
                .execute()
            )
            if conn_res.data:
                resolved_org_id = conn_res.data[0].get("organization_id")
                resolved_prof_id = conn_res.data[0].get("profile_id")

        if event_type == "import_completed" and isinstance(data, dict):
            import_state = str(data.get("state") or "").lower()
            if import_state in ("complete", "completed", "finished"):
                background_tasks.add_task(
                    run_fleetio_sync_task,
                    account_token=webhook_account_token,
                    organization_id=resolved_org_id,
                    profile_id=resolved_prof_id,
                )
                logger.info(f"Fleetio Webhook: import_completed queued sync for org={resolved_org_id}.")
                return {"received": True, "action": "import_sync_queued"}
            return {"received": True, "action": f"import_state_{import_state or 'unknown'}"}

        if "issue" in event_type and isinstance(data, dict):
            issue_id = str(data.get("id") or "").strip()
            veh_id = str(data.get("vehicle_id") or "").strip()
            veh_name = str(data.get("vehicle_name") or "").strip()
            issue_state = str(data.get("state") or "").lower()
            is_issue_resolved = event_type == "issue_resolved" or issue_state == "resolved"
            is_issue_closed = event_type == "issue_closed" or issue_state == "closed"

            valid_org_uuid = _valid_uuid_or_none(resolved_org_id)

            if is_issue_resolved or is_issue_closed:
                target_vehicle_ids: List[str] = []

                if issue_id:
                    tasks_res = (
                        supabase.table("recall_tasks")
                        .select("vehicle_id")
                        .eq("fleetio_issue_id", issue_id)
                        .execute()
                    )
                    target_vehicle_ids = [
                        str(r["vehicle_id"]) for r in (tasks_res.data or []) if r.get("vehicle_id")
                    ]
                    supabase.table("recall_tasks").update({"status": "closed"}).eq(
                        "fleetio_issue_id", issue_id
                    ).execute()

                update_payload = {
                    "compliance_status": "CLEARED",
                    "punitive_exposure": 0,
                    "remedy_logistics": (
                        f"Resolved in Fleetio (Issue #{issue_id})"
                        if is_issue_resolved
                        else f"Closed in Fleetio (Issue #{issue_id})"
                    ),
                }

                res_veh = None
                if target_vehicle_ids:
                    q = supabase.table("monitored_vehicles").update(update_payload).in_("id", target_vehicle_ids)
                    if valid_org_uuid:
                        q = q.eq("organization_id", valid_org_uuid)
                    res_veh = q.execute()
                elif veh_id:
                    q = supabase.table("monitored_vehicles").update(update_payload).eq("fleetio_vehicle_id", veh_id)
                    if valid_org_uuid:
                        q = q.eq("organization_id", valid_org_uuid)
                    res_veh = q.execute()

                updated_rows = len(res_veh.data or []) if res_veh else 0

                if updated_rows == 0 and veh_name:
                    fallback_res = (
                        supabase.table("monitored_vehicles")
                        .update(update_payload)
                        .eq("unit_number", veh_name)
                        .execute()
                    )
                    updated_rows = len(fallback_res.data or [])

                logger.info(
                    f"Fleetio Webhook: Issue #{issue_id} ({event_type or issue_state}) "
                    f"vehicle_id={veh_id} unit={veh_name} org_uuid={valid_org_uuid} updated_rows={updated_rows}."
                )
                return {"received": True, "action": "issue_cleared", "updated_rows": updated_rows}

            if event_type == "issue_updated" and issue_state == "open":
                reopen_payload = {
                    "compliance_status": "OPEN",
                    "punitive_exposure": 250000,
                    "remedy_logistics": f"Reopened in Fleetio (Issue #{issue_id})",
                }
                if issue_id:
                    supabase.table("recall_tasks").update({"status": "open"}).eq(
                        "fleetio_issue_id", issue_id
                    ).execute()

                res_veh = None
                if veh_id:
                    q = supabase.table("monitored_vehicles").update(reopen_payload).eq("fleetio_vehicle_id", veh_id)
                    if valid_org_uuid:
                        q = q.eq("organization_id", valid_org_uuid)
                    res_veh = q.execute()

                updated_rows = len(res_veh.data or []) if res_veh else 0

                if updated_rows == 0 and veh_name:
                    fallback_res = (
                        supabase.table("monitored_vehicles")
                        .update(reopen_payload)
                        .eq("unit_number", veh_name)
                        .execute()
                    )
                    updated_rows = len(fallback_res.data or [])

                logger.info(
                    f"Fleetio Webhook: Issue #{issue_id} reopened (vehicle_id={veh_id}, unit={veh_name}, updated_rows={updated_rows})."
                )
                return {"received": True, "action": "issue_reopened", "updated_rows": updated_rows}

        is_vehicle_event = (
            "vehicle" in event_type
            or (isinstance(data, dict) and data.get("vin") and not data.get("work_order_status"))
        )

        if is_vehicle_event:
            vin = data.get("vin")
            if vin:
                clean_vin = vin.strip().upper()
                if not resolved_org_id:
                    existing = (
                        supabase.table("monitored_vehicles")
                        .select("organization_id, profile_id")
                        .eq("vin", clean_vin)
                        .limit(1)
                        .execute()
                    )
                    if existing.data:
                        resolved_org_id = existing.data[0].get("organization_id")
                        resolved_prof_id = existing.data[0].get("profile_id")

                logger.info(f"Fleetio Webhook: Vehicle lifecycle event ('{event_type}') received for VIN {clean_vin}.")
                background_tasks.add_task(
                    audit_and_persist_single_vehicle,
                    data,
                    organization_id=resolved_org_id,
                    profile_id=resolved_prof_id,
                )
                return {"received": True, "action": "vehicle_audit_queued"}

        if isinstance(data, dict) and (data.get("work_order_status") or "work_order" in event_type or data.get("status")):
            status_name = ""
            if isinstance(data.get("work_order_status"), dict):
                status_name = data["work_order_status"].get("name", "")
            else:
                status_name = str(data.get("status", ""))

            status_lower = status_name.lower()
            is_completed = any(k in status_lower for k in ["complete", "closed"])
            wo_number = str(data.get("number") or "").strip()
            wo_id = str(data.get("id") or "").strip()
            wo_identifier = wo_number or wo_id

            if is_completed and wo_identifier:
                update_payload = {
                    "compliance_status": "CLEARED",
                    "punitive_exposure": 0,
                    "remedy_logistics": f"Closed in Fleetio (WO #{wo_identifier})",
                }
                valid_org_uuid = _valid_uuid_or_none(resolved_org_id)

                matched = False
                for candidate in [f"WO #{wo_number}" if wo_number else "", f"WO #{wo_id}" if wo_id else "", wo_identifier]:
                    if not candidate:
                        continue
                    q = supabase.table("monitored_vehicles").update(update_payload).eq("work_order_id", candidate)
                    if valid_org_uuid:
                        q = q.eq("organization_id", valid_org_uuid)
                    res = q.execute()
                    if res.data:
                        matched = True
                        break

                if not matched:
                    q = (
                        supabase.table("monitored_vehicles")
                        .update(update_payload)
                        .ilike("work_order_id", f"%{wo_identifier}%")
                    )
                    if valid_org_uuid:
                        q = q.eq("organization_id", valid_org_uuid)
                    q.execute()

                logger.info(f"Fleetio Webhook: Work Order #{wo_identifier} marked {status_name}. Cleared punitive exposure.")
                return {"received": True, "action": "liability_cleared"}

            elif any(k in status_lower for k in ["open", "in progress"]) and wo_identifier:
                veh_id = data.get("vehicle_id")
                if veh_id:
                    if not resolved_org_id:
                        existing_veh = (
                            supabase.table("monitored_vehicles")
                            .select("organization_id, profile_id")
                            .eq("fleetio_vehicle_id", str(veh_id))
                            .limit(1)
                            .execute()
                        )
                        if existing_veh.data:
                            resolved_org_id = existing_veh.data[0].get("organization_id")
                            resolved_prof_id = existing_veh.data[0].get("profile_id")

                    try:
                        fleetio = get_active_fleetio_service_for_org(organization_id=resolved_org_id)
                        veh_record = fleetio.fetch_vehicle_by_id(str(veh_id))
                        if veh_record and veh_record.get("vin"):
                            background_tasks.add_task(
                                audit_and_persist_single_vehicle,
                                veh_record,
                                organization_id=resolved_org_id,
                                profile_id=resolved_prof_id,
                            )
                    except Exception as err:
                        logger.error(f"Error fetching vehicle during work order reopening: {err}")

                return {"received": True, "action": "work_order_reopened"}

        return {"received": True, "action": "ignored"}
    except HTTPException:
        raise
    except Exception as err:
        logger.error(f"Error handling Fleetio webhook: {err}", exc_info=True)
        return {"received": True}