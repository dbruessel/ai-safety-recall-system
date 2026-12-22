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

_RECENT_WEBHOOK_KEYS: Dict[str, float] = {}
_WEBHOOK_DEDUP_TTL_SECONDS = 120.0


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _format_wo_label(raw_number: Optional[Any], fallback_id: Optional[Any] = None) -> Optional[str]:
    candidate = str(raw_number if raw_number not in (None, "") else (fallback_id or "")).strip()
    cleaned = re.sub(r"^(?:wo\s*#*\s*|#+)+", "", candidate, flags=re.I).strip()
    return f"WO #{cleaned}" if cleaned else None


def _build_fleetio_wo_url(
    account_token: Optional[str],
    vehicle_id: Optional[Any],
    wo_number: Optional[Any],
    wo_external_id: Optional[Any] = None,
    raw_url: Optional[str] = None,
) -> Optional[str]:
    if raw_url and "/vehicles/" in raw_url:
        return raw_url.strip()
    acct = (account_token or "").strip()
    veh = str(vehicle_id or "").strip()
    num = re.sub(r"^(?:wo\s*#*\s*|#+)+", "", str(wo_number or ""), flags=re.I).strip()
    ext = str(wo_external_id or "").strip()
    if acct and veh and num:
        return f"https://secure.fleetio.com/{acct}/vehicles/{veh}/work_orders/{num}"
    if acct and ext:
        return f"https://secure.fleetio.com/{acct}/work_orders/{ext}"
    return raw_url.strip() if raw_url else None


def _execute_with_retry(builder_fn, attempts: int = 3, base_delay: float = 0.25):
    last_err: Optional[Exception] = None
    for i in range(attempts):
        try:
            return builder_fn().execute()
        except Exception as err:
            last_err = err
            msg = str(err).lower()
            is_transient = (
                "resource temporarily unavailable" in msg
                or "errno 11" in msg
                or "readerror" in msg
                or "timed out" in msg
                or "connection" in msg
            )
            if not is_transient or i == attempts - 1:
                raise
            time.sleep(base_delay * (2 ** i))
    if last_err:
        raise last_err
    return None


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
            prof_res = _execute_with_retry(
                lambda: supabase.table("profiles")
                .select("id")
                .eq("organization_id", valid_org)
                .limit(1)
            )
            if prof_res.data and prof_res.data[0].get("id"):
                return _valid_uuid_or_none(prof_res.data[0]["id"])

        if organization_id:
            conn_res = _execute_with_retry(
                lambda: supabase.table("fleetio_connections")
                .select("profile_id")
                .eq("organization_id", organization_id)
                .not_.is_("profile_id", "null")
                .limit(1)
            )
            if conn_res.data and conn_res.data[0].get("profile_id"):
                return _valid_uuid_or_none(conn_res.data[0]["profile_id"])
    except Exception as lookup_err:
        logger.debug(f"Could not resolve profile_id from org/connections: {lookup_err}")

    return env_fallback


def _record_custody_event(
    supabase: Any,
    *,
    vin: str,
    source: str,
    event_type: str,
    title: str,
    vehicle_id: Optional[str] = None,
    organization_id: Optional[str] = None,
    external_event_id: Optional[str] = None,
    external_ref: Optional[str] = None,
    detail: Optional[str] = None,
    compliance_status: Optional[str] = None,
    punitive_exposure: Optional[Any] = None,
    meter_reading: Optional[Any] = None,
    source_timestamp: Optional[str] = None,
    raw_payload: Optional[Dict[str, Any]] = None,
) -> None:
    clean_vin = (vin or "").strip().upper()
    if not clean_vin:
        return

    canonical_payload = json.dumps(raw_payload or {}, sort_keys=True, default=str)
    payload_hash = hashlib.sha256(canonical_payload.encode("utf-8")).hexdigest()

    parsed_exposure: Optional[float] = None
    if punitive_exposure is not None:
        try:
            parsed_exposure = float(punitive_exposure)
        except (ValueError, TypeError):
            parsed_exposure = None

    parsed_meter: Optional[float] = None
    if meter_reading is not None:
        try:
            parsed_meter = float(meter_reading)
        except (ValueError, TypeError):
            parsed_meter = None

    resolved_vehicle_id = _valid_uuid_or_none(vehicle_id)
    if not resolved_vehicle_id:
        try:
            veh_res = _execute_with_retry(
                lambda: supabase.table("monitored_vehicles")
                .select("id")
                .eq("vin", clean_vin)
                .limit(1)
            )
            if veh_res.data and veh_res.data[0].get("id"):
                resolved_vehicle_id = _valid_uuid_or_none(veh_res.data[0]["id"])
        except Exception:
            pass

    row = {
        "vehicle_id": resolved_vehicle_id,
        "vin": clean_vin,
        "organization_id": _valid_uuid_or_none(organization_id),
        "source": source,
        "event_type": event_type,
        "external_event_id": str(external_event_id).strip() if external_event_id else None,
        "external_ref": str(external_ref).strip() if external_ref else None,
        "title": title,
        "detail": detail,
        "compliance_status": compliance_status,
        "punitive_exposure": parsed_exposure,
        "meter_reading": parsed_meter,
        "source_timestamp": source_timestamp,
        "received_at": _utc_now_iso(),
        "payload_hash": payload_hash,
        "raw_payload": raw_payload,
    }

    try:
        if row["external_event_id"]:
            existing = _execute_with_retry(
                lambda: supabase.table("custody_events")
                .select("id")
                .eq("source", source)
                .eq("external_event_id", row["external_event_id"])
                .limit(1)
            )
            if existing and existing.data:
                return
        _execute_with_retry(lambda: supabase.table("custody_events").insert(row))
    except Exception as e:
        err_str = str(e)
        if "23505" in err_str or "duplicate key" in err_str.lower():
            return
        logger.error(f"Failed to append custody_event for {clean_vin} ({event_type}): {e}")
        raise


def _get_fleetio_webhook_secrets() -> List[str]:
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
            _execute_with_retry(
                lambda: supabase.table("fleetio_connections").update({
                    "access_token": stored_access,
                    "refresh_token": refreshed.get("refresh_token") or stored_refresh,
                    "expires_at": refreshed.get("expires_at"),
                    "updated_at": _utc_now_iso(),
                }).eq("id", conn["id"])
            )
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
    if (api_token or access_token) and account_token:
        return FleetioService(
            api_token=api_token,
            account_token=account_token,
            access_token=access_token,
        )

    supabase = get_supabase_client()
    conn_rows = []

    if organization_id:
        conn_res = _execute_with_retry(
            lambda: supabase.table("fleetio_connections")
            .select("*")
            .eq("organization_id", organization_id)
            .eq("status", "active")
            .order("updated_at", desc=True)
            .limit(1)
        )
        conn_rows = conn_res.data or []

        if not conn_rows:
            acct_res = _execute_with_retry(
                lambda: supabase.table("fleetio_connections")
                .select("*")
                .eq("account_token", organization_id)
                .eq("status", "active")
                .order("updated_at", desc=True)
                .limit(1)
            )
            conn_rows = acct_res.data or []

    if not conn_rows and not organization_id:
        fallback_res = _execute_with_retry(
            lambda: supabase.table("fleetio_connections")
            .select("*")
            .eq("status", "active")
            .order("updated_at", desc=True)
            .limit(1)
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
                continue
    except Exception as e:
        logger.error(f"Error querying NHTSA for VIN {clean_vin}: {e}")

    return {"recalls": [], "decoded": decoded_info}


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
        return None

    vin = vin.strip().upper()
    fleetio_veh_id = str(vehicle_dict.get("fleetio_id") or vehicle_dict.get("id", "")).strip()
    fleetio_provision_error: Optional[str] = None
    sync_started_iso = _utc_now_iso()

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
    existing_wos: List[Dict[str, Any]] = []
    closed_issue_match: Optional[Dict[str, Any]] = None
    wo_created_now = False

    if fleetio_veh_id and fleetio is not None:
        existing_wos = fleetio.get_vehicle_work_orders(fleetio_veh_id)
        if existing_wos:
            latest_wo = existing_wos[0]
            fleetio_wo_external_id = str(latest_wo.get("id") or "").strip()
            fleetio_wo_id = _format_wo_label(latest_wo.get("number"), fleetio_wo_external_id)
            fleetio_wo_url = _build_fleetio_wo_url(
                account_token=fleetio.account_token,
                vehicle_id=fleetio_veh_id,
                wo_number=latest_wo.get("number"),
                wo_external_id=fleetio_wo_external_id,
                raw_url=latest_wo.get("url"),
            )

            wo_status = (
                latest_wo["work_order_status"].get("name", "")
                if isinstance(latest_wo.get("work_order_status"), dict)
                else str(latest_wo.get("status", ""))
            )
            if any(k in wo_status.lower() for k in ["complete", "closed"]):
                is_remediated_in_fleetio = True

        if has_defect:
            vehicle_issues = fleetio.get_vehicle_issues(fleetio_veh_id)
            open_match = False
            for issue in vehicle_issues:
                haystack = f"{issue.get('summary', '')} {issue.get('name', '')} {issue.get('description', '')}"
                state = str(issue.get("state") or "").strip().lower()
                if campaign_number and campaign_number != "CLEAN" and campaign_number in haystack:
                    if state in ("closed", "resolved"):
                        closed_issue_match = issue
                    else:
                        open_match = True
            if closed_issue_match and not open_match:
                is_remediated_in_fleetio = True
                fleetio_issue_id = str(closed_issue_match.get("id") or "") or fleetio_issue_id

    if has_defect and not fleetio_wo_id and fleetio_veh_id and fleetio is not None:
        try:
            wo_res = fleetio.create_work_order(fleetio_veh_id, primary_recall, vin=vin)
            if wo_res:
                wo_created_now = True
                fleetio_wo_external_id = str(wo_res.get("id") or "").strip()
                fleetio_wo_id = _format_wo_label(wo_res.get("number"), fleetio_wo_external_id)
                fleetio_wo_url = _build_fleetio_wo_url(
                    account_token=fleetio.account_token,
                    vehicle_id=fleetio_veh_id,
                    wo_number=wo_res.get("number"),
                    wo_external_id=fleetio_wo_external_id,
                    raw_url=wo_res.get("url"),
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
        latest_wo_status = ""
        if existing_wos:
            latest_wo_status = (
                existing_wos[0]["work_order_status"].get("name", "")
                if isinstance(existing_wos[0].get("work_order_status"), dict)
                else str(existing_wos[0].get("status", ""))
            )
        if is_remediated_in_fleetio and closed_issue_match and not any(
            k in latest_wo_status.lower() for k in ["complete", "closed"]
        ):
            issue_num = closed_issue_match.get("number") or closed_issue_match.get("id")
            remedy_logistics = f"Closed in Fleetio (Issue {issue_num})"
        elif is_remediated_in_fleetio:
            remedy_logistics = f"Closed in Fleetio ({fleetio_wo_id})"
        else:
            remedy_logistics = (
                f"NHTSA Defect-Free • Fleetio Sync Note: {fleetio_provision_error[:120]}"
                if fleetio_provision_error
                else "NHTSA Safety Certified Defect-Free"
            )
    else:
        compliance_status = "OPEN"
        punitive_exposure = 250000 if is_critical else 0
        remedy_logistics = (
            f"Fleetio Work Order Issued ({fleetio_wo_id})"
            if fleetio_wo_id
            else (
                f"Remediation Required • Fleetio Sync Note: {fleetio_provision_error[:120]}"
                if fleetio_provision_error
                else "Remediation Required"
            )
        )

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
        "fleetio_work_order_id": fleetio_wo_external_id or None,
        "fleetio_wo_url": fleetio_wo_url or None,
        "fleetio_meter_reading": meter_reading,
        "campaign_id": campaign_number,
        "safety_recall_details": defect_summary,
        "compliance_status": compliance_status,
        "punitive_exposure": punitive_exposure,
        "remedy_logistics": remedy_logistics,
        "work_order_id": fleetio_wo_id,
        "updated_at": _utc_now_iso(),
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

    vehicle_res = _execute_with_retry(
        lambda: supabase.table("monitored_vehicles").upsert(vehicle_data, on_conflict="vin")
    )
    saved_vehicle_id = vehicle_res.data[0]["id"] if vehicle_res and vehicle_res.data else None

    if saved_vehicle_id and has_defect:
        task_data = {
            "vehicle_id": saved_vehicle_id,
            "campaign_number": campaign_number,
            "component": primary_recall.get("component"),
            "summary": primary_recall.get("summary"),
            "remedy": primary_recall.get("remedy"),
            "severity_score": 9.5 if is_critical else 6.0,
            "nuclear_liability_flag": is_critical,
            "fleetio_issue_id": str(fleetio_issue_id) if fleetio_issue_id else None,
            "status": "closed" if is_remediated_in_fleetio else "open",
        }
        _execute_with_retry(
            lambda: supabase.table("recall_tasks").upsert(
                task_data, on_conflict="vehicle_id,campaign_number"
            )
        )

    if fleetio_veh_id:
        _record_custody_event(
            supabase,
            vehicle_id=saved_vehicle_id,
            vin=vin,
            organization_id=valid_org_uuid,
            source="fleetio_sync",
            event_type="asset_linked",
            external_ref=f"Asset #{fleetio_veh_id}",
            title=f"Linked to Fleetio Asset #{fleetio_veh_id}",
            detail="Duplicate-safe VIN check matched/provisioned asset in Fleetio REST API.",
            compliance_status=compliance_status,
            punitive_exposure=punitive_exposure,
            meter_reading=meter_reading,
            source_timestamp=sync_started_iso,
            raw_payload={"fleetio_vehicle_id": fleetio_veh_id, "vin": vin},
        )

    if has_defect:
        _record_custody_event(
            supabase,
            vehicle_id=saved_vehicle_id,
            vin=vin,
            organization_id=valid_org_uuid,
            source="nhtsa_feed",
            event_type="nhtsa_matched",
            external_ref=campaign_number,
            title=f"Federal NHTSA Defect Matched ({campaign_number})",
            detail=defect_summary,
            compliance_status=compliance_status,
            punitive_exposure=punitive_exposure,
            meter_reading=meter_reading,
            source_timestamp=sync_started_iso,
            raw_payload={"campaign_number": campaign_number, "component": component_display},
        )

    if wo_created_now and fleetio_wo_id:
        _record_custody_event(
            supabase,
            vehicle_id=saved_vehicle_id,
            vin=vin,
            organization_id=valid_org_uuid,
            source="fleetio_sync",
            event_type="wo_created",
            external_ref=fleetio_wo_id,
            title=f"Fleetio Work Order Created ({fleetio_wo_id})",
            detail=remedy_logistics,
            compliance_status=compliance_status,
            punitive_exposure=punitive_exposure,
            meter_reading=meter_reading,
            source_timestamp=sync_started_iso,
            raw_payload={"fleetio_work_order_id": fleetio_wo_external_id, "work_order_id": fleetio_wo_id},
        )

    if compliance_status == "CLEARED":
        _record_custody_event(
            supabase,
            vehicle_id=saved_vehicle_id,
            vin=vin,
            organization_id=valid_org_uuid,
            source="fleetio_sync",
            event_type="custody_verified",
            external_ref=fleetio_wo_id or (f"Issue #{closed_issue_match.get('id')}" if closed_issue_match else campaign_number),
            title="Custody Verified • $0 Punitive Exposure",
            detail=remedy_logistics,
            compliance_status="CLEARED",
            punitive_exposure=0,
            meter_reading=meter_reading,
            source_timestamp=sync_started_iso,
            raw_payload={"vin": vin, "remedy_logistics": remedy_logistics},
        )

    return vehicle_data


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
            return

        supabase = get_supabase_client()
        try:
            conns_res = _execute_with_retry(
                lambda: supabase.table("fleetio_connections").select("*").eq("status", "active")
            )
            active_conns = conns_res.data or []
        except Exception:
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
            except Exception as org_err:
                logger.error(f"Fleetio OAuth sync failed for org={org_id}: {org_err}")

        if os.getenv("FLEETIO_API_KEY") and os.getenv("FLEETIO_ACCOUNT_TOKEN"):
            fleetio = FleetioService()
            vehicles = fleetio.fetch_active_vehicles()
            for v in vehicles:
                if v.get("vin"):
                    audit_and_persist_single_vehicle(vehicle_dict=v)
    except Exception as e:
        logger.error(f"Error during Fleetio background sync: {str(e)}", exc_info=True)


@router.get("/connect")
async def fleetio_oauth_connect(
    organization_id: Optional[str] = Query(None),
    profile_id: Optional[str] = Query(None),
    redirect_after: Optional[str] = Query("https://recalllogic.ai/fleet"),
):
    client_id = os.getenv("FLEETIO_CLIENT_ID")
    redirect_uri = os.getenv("FLEETIO_REDIRECT_URI")
    if not client_id or not redirect_uri:
        raise HTTPException(status_code=500, detail="Fleetio OAuth is not configured on the server.")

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
            "updated_at": _utc_now_iso(),
        }
        if prof_id:
            connection_record["profile_id"] = prof_id

        _execute_with_retry(
            lambda: supabase.table("fleetio_connections").upsert(connection_record, on_conflict="account_token")
        )

        background_tasks.add_task(
            run_fleetio_sync_task,
            access_token=access_token,
            account_token=account_token,
            organization_id=org_id,
            profile_id=prof_id,
        )

        return RedirectResponse(
            url=f"{frontend_redirect}{separator}fleetio=connected&org={org_id}&account_url_token={account_token}",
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
        res = _execute_with_retry(
            lambda: supabase.table("fleetio_connections")
            .select("id, organization_id, account_token, status, updated_at")
            .eq("organization_id", organization_id)
            .eq("status", "active")
            .limit(1)
        )
        if res.data:
            row = res.data[0]
            acct = row.get("account_token")
            return {
                "connected": True,
                "mode": "oauth",
                "organization_id": row.get("organization_id"),
                "account_url_token": acct,
                "updated_at": row.get("updated_at"),
            }

    any_active = _execute_with_retry(
        lambda: supabase.table("fleetio_connections")
        .select("id, organization_id, account_token, status, updated_at")
        .eq("status", "active")
        .order("updated_at", desc=True)
        .limit(1)
    )
    if any_active.data:
        row = any_active.data[0]
        acct = row.get("account_token")
        return {
            "connected": True,
            "mode": "oauth",
            "organization_id": row.get("organization_id"),
            "account_url_token": acct,
            "updated_at": row.get("updated_at"),
        }

    env_acct = os.getenv("FLEETIO_ACCOUNT_TOKEN")
    if os.getenv("FLEETIO_API_KEY") and env_acct:
        return {
            "connected": True,
            "mode": "api_key",
            "organization_id": organization_id or "default",
            "account_url_token": env_acct,
        }

    return {"connected": False, "mode": None}


class FleetioSyncRequest(BaseModel):
    api_token: Optional[str] = Field(None)
    account_token: Optional[str] = Field(None)
    organization_id: Optional[str] = Field(None)
    profile_id: Optional[str] = Field(None)


class FleetioDispatchWoRequest(BaseModel):
    organization_id: Optional[str] = None
    profile_id: Optional[str] = None
    vin: str
    unit_number: Optional[str] = None
    campaign_id: Optional[str] = None
    safety_recall_details: Optional[str] = None


@router.post("/sync")
async def sync_fleetio_fleet(payload: FleetioSyncRequest, background_tasks: BackgroundTasks):
    try:
        fleetio = get_active_fleetio_service_for_org(
            organization_id=payload.organization_id,
            api_token=payload.api_token,
            account_token=payload.account_token,
        )
        _ = fleetio.fetch_active_vehicles()
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Fleetio API connection failed: {str(e)}")

    background_tasks.add_task(
        run_fleetio_sync_task,
        api_token=payload.api_token,
        account_token=payload.account_token,
        organization_id=payload.organization_id,
        profile_id=payload.profile_id,
    )
    return {"status": "processing", "message": "Fleetio sync running in background."}


@router.post("/dispatch-wo")
async def dispatch_single_fleetio_work_order(payload: FleetioDispatchWoRequest):
    clean_vin = payload.vin.strip().upper()
    if len(clean_vin) < 11:
        raise HTTPException(status_code=400, detail="Valid 17-character VIN is required.")

    fleetio = get_active_fleetio_service_for_org(organization_id=payload.organization_id)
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
        raise HTTPException(status_code=422, detail=prov.get("error") or "Fleetio vehicle match failed.")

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
    wo_external_id = str(wo_res.get("id") or "").strip()
    wo_label = _format_wo_label(wo_res.get("number"), wo_external_id) or f"WO #{wo_external_id}"
    wo_url = _build_fleetio_wo_url(
        account_token=fleetio.account_token,
        vehicle_id=fleetio_veh_id,
        wo_number=wo_res.get("number"),
        wo_external_id=wo_external_id,
        raw_url=wo_res.get("url"),
    )

    supabase = get_supabase_client()
    dispatch_ts = _utc_now_iso()
    _execute_with_retry(
        lambda: supabase.table("monitored_vehicles").update({
            "fleetio_vehicle_id": fleetio_veh_id,
            "fleetio_work_order_id": wo_external_id or None,
            "fleetio_wo_url": wo_url,
            "compliance_status": "SCHEDULED",
            "punitive_exposure": 0,
            "work_order_id": wo_label,
            "remedy_logistics": f"In Shop Custody • Dispatched to Fleetio ({wo_label})",
            "updated_at": dispatch_ts,
        }).eq("vin", clean_vin)
    )

    _record_custody_event(
        supabase,
        vin=clean_vin,
        organization_id=payload.organization_id,
        source="fleetio_sync",
        event_type="wo_created",
        external_ref=wo_label,
        title=f"Fleetio Work Order Created ({wo_label})",
        detail=f"In Shop Custody • Dispatched to Fleetio ({wo_label})",
        compliance_status="SCHEDULED",
        punitive_exposure=0,
        source_timestamp=dispatch_ts,
        raw_payload={"fleetio_vehicle_id": fleetio_veh_id, "fleetio_work_order_id": wo_external_id, "work_order_id": wo_label},
    )

    return {
        "status": "dispatched",
        "fleetio_vehicle_id": fleetio_veh_id,
        "fleetio_work_order_id": wo_external_id,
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
                audit_and_persist_single_vehicle(vehicle_dict=v, organization_id=org_id, profile_id=prof_id)
            except Exception as row_err:
                logger.error(f"CSV batch audit failed for VIN {v.get('vin')}: {row_err}")

    background_tasks.add_task(_process_csv_batch, vehicles_to_process, organization_id, profile_id)
    return {"status": "processing", "queued_count": len(vehicles_to_process)}


@router.post("/webhook")
async def fleetio_webhook_listener(request: Request, background_tasks: BackgroundTasks):
    raw_body = await request.body()
    sig_header = request.headers.get("X-Fleetio-Webhook-Signature")
    secrets = _get_fleetio_webhook_secrets()
    if not _verify_fleetio_signature(raw_body, sig_header, secrets):
        raise HTTPException(status_code=401, detail="Invalid webhook signature")

    try:
        payload = json.loads(raw_body.decode("utf-8"))
        event_type = str(payload.get("event") or "").lower()
        data = payload.get("payload") or payload.get("data") or payload
        webhook_id = str(payload.get("id") or "").strip() or None
        webhook_ts = payload.get("timestamp") or (data.get("updated_at") if isinstance(data, dict) else None) or _utc_now_iso()
        supabase = get_supabase_client()

        delivery_id = (
            request.headers.get("X-Fleetio-Webhook-Delivery-ID")
            or request.headers.get("X-Request-Id")
            or ""
        ).strip()
        body_hash = hashlib.sha256(raw_body).hexdigest()[:16]
        dedup_key = delivery_id or f"{event_type}:{body_hash}"
        if _is_duplicate_webhook(dedup_key):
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
            conn_res = _execute_with_retry(
                lambda: supabase.table("fleetio_connections")
                .select("id, organization_id, profile_id, account_token")
                .eq("account_token", webhook_account_token)
                .eq("status", "active")
                .limit(1)
            )
            if conn_res.data:
                conn_row = conn_res.data[0]
                resolved_org_id = conn_row.get("organization_id")
                resolved_prof_id = conn_row.get("profile_id")
                if conn_row.get("account_token") != webhook_account_token:
                    _execute_with_retry(
                        lambda: supabase.table("fleetio_connections").update({
                            "account_token": webhook_account_token,
                            "updated_at": _utc_now_iso(),
                        }).eq("id", conn_row["id"])
                    )

        logger.info(
            f"Fleetio webhook received: event={event_type} account={webhook_account_token} org={resolved_org_id}"
        )

        if event_type == "import_completed" and isinstance(data, dict):
            if str(data.get("state") or "").lower() in ("complete", "completed", "finished"):
                background_tasks.add_task(
                    run_fleetio_sync_task,
                    account_token=webhook_account_token,
                    organization_id=resolved_org_id,
                    profile_id=resolved_prof_id,
                )
                return {"received": True, "action": "import_sync_queued"}
            return {"received": True, "action": "import_state_ignored"}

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
                    tasks_res = _execute_with_retry(
                        lambda: supabase.table("recall_tasks")
                        .select("vehicle_id")
                        .eq("fleetio_issue_id", issue_id)
                    )
                    target_vehicle_ids = [
                        str(r["vehicle_id"]) for r in (tasks_res.data or []) if r.get("vehicle_id")
                    ]
                    _execute_with_retry(
                        lambda: supabase.table("recall_tasks").update({"status": "closed"}).eq(
                            "fleetio_issue_id", issue_id
                        )
                    )

                remedy_text = (
                    f"Resolved in Fleetio (Issue #{issue_id})"
                    if is_issue_resolved
                    else f"Closed in Fleetio (Issue #{issue_id})"
                )
                update_payload = {
                    "compliance_status": "CLEARED",
                    "punitive_exposure": 0,
                    "remedy_logistics": remedy_text,
                    "updated_at": _utc_now_iso(),
                }

                res_veh = None
                if target_vehicle_ids:
                    def _q_by_ids():
                        q = supabase.table("monitored_vehicles").update(update_payload).in_("id", target_vehicle_ids)
                        return q.eq("organization_id", valid_org_uuid) if valid_org_uuid else q
                    res_veh = _execute_with_retry(_q_by_ids)

                if (not res_veh or not res_veh.data) and veh_id:
                    def _q_by_veh():
                        q = supabase.table("monitored_vehicles").update(update_payload).eq("fleetio_vehicle_id", veh_id)
                        return q.eq("organization_id", valid_org_uuid) if valid_org_uuid else q
                    res_veh = _execute_with_retry(_q_by_veh)

                updated_rows = len(res_veh.data or []) if res_veh else 0
                if updated_rows == 0 and veh_name:
                    def _q_by_name():
                        q = supabase.table("monitored_vehicles").update(update_payload).eq("unit_number", veh_name)
                        return q.eq("organization_id", valid_org_uuid) if valid_org_uuid else q
                    fallback_res = _execute_with_retry(_q_by_name)
                    updated_rows = len(fallback_res.data or [])
                    if fallback_res.data:
                        res_veh = fallback_res

                for row in (res_veh.data or []) if res_veh else []:
                    _record_custody_event(
                        supabase,
                        vehicle_id=str(row.get("id") or ""),
                        vin=str(row.get("vin") or ""),
                        organization_id=valid_org_uuid,
                        source="fleetio_webhook",
                        event_type="issue_closed",
                        external_event_id=webhook_id or delivery_id or None,
                        external_ref=f"Issue #{issue_id}" if issue_id else None,
                        title=f"Fleetio Issue Closed (#{issue_id})" if issue_id else "Fleetio Issue Closed",
                        detail=remedy_text,
                        compliance_status="CLEARED",
                        punitive_exposure=0,
                        source_timestamp=webhook_ts,
                        raw_payload=payload,
                    )

                if updated_rows == 0:
                    logger.warning(
                        f"Fleetio issue closeout matched 0 monitored_vehicles rows: issue_id={issue_id}, veh_id={veh_id}, veh_name={veh_name}, org={valid_org_uuid}"
                    )

                return {"received": True, "action": "issue_cleared", "updated_rows": updated_rows}

            if event_type == "issue_updated" and issue_state == "open":
                reopen_text = f"Reopened in Fleetio (Issue #{issue_id})"
                reopen_payload = {
                    "compliance_status": "OPEN",
                    "punitive_exposure": 250000,
                    "remedy_logistics": reopen_text,
                    "updated_at": _utc_now_iso(),
                }
                if issue_id:
                    _execute_with_retry(
                        lambda: supabase.table("recall_tasks").update({"status": "open"}).eq(
                            "fleetio_issue_id", issue_id
                        )
                    )

                res_veh = None
                if veh_id:
                    def _q_reopen_veh():
                        q = supabase.table("monitored_vehicles").update(reopen_payload).eq("fleetio_vehicle_id", veh_id)
                        return q.eq("organization_id", valid_org_uuid) if valid_org_uuid else q
                    res_veh = _execute_with_retry(_q_reopen_veh)

                updated_rows = len(res_veh.data or []) if res_veh else 0
                if updated_rows == 0 and veh_name:
                    def _q_reopen_name():
                        q = supabase.table("monitored_vehicles").update(reopen_payload).eq("unit_number", veh_name)
                        return q.eq("organization_id", valid_org_uuid) if valid_org_uuid else q
                    fallback_res = _execute_with_retry(_q_reopen_name)
                    updated_rows = len(fallback_res.data or [])
                    if fallback_res.data:
                        res_veh = fallback_res

                for row in (res_veh.data or []) if res_veh else []:
                    _record_custody_event(
                        supabase,
                        vehicle_id=str(row.get("id") or ""),
                        vin=str(row.get("vin") or ""),
                        organization_id=valid_org_uuid,
                        source="fleetio_webhook",
                        event_type="issue_reopened",
                        external_event_id=webhook_id or delivery_id or None,
                        external_ref=f"Issue #{issue_id}" if issue_id else None,
                        title=f"Fleetio Issue Reopened (#{issue_id})" if issue_id else "Fleetio Issue Reopened",
                        detail=reopen_text,
                        compliance_status="OPEN",
                        punitive_exposure=250000,
                        source_timestamp=webhook_ts,
                        raw_payload=payload,
                    )

                return {"received": True, "action": "issue_reopened", "updated_rows": updated_rows}

        is_vehicle_event = (
            "vehicle" in event_type
            or (isinstance(data, dict) and data.get("vin") and not data.get("work_order_status"))
        )
        if is_vehicle_event and isinstance(data, dict) and data.get("vin"):
            background_tasks.add_task(
                audit_and_persist_single_vehicle,
                data,
                organization_id=resolved_org_id,
                profile_id=resolved_prof_id,
            )
            return {"received": True, "action": "vehicle_audit_queued"}

        if isinstance(data, dict) and (
            data.get("work_order_status")
            or data.get("work_order_status_name")
            or data.get("state")
            or "work_order" in event_type
            or data.get("status")
        ):
            status_name = (
                data["work_order_status"].get("name", "")
                if isinstance(data.get("work_order_status"), dict)
                else str(
                    data.get("work_order_status_name")
                    or data.get("state")
                    or data.get("status")
                    or ""
                )
            )
            is_completed = any(k in status_name.lower() for k in ["complete", "closed"])
            wo_identifier = re.sub(
                r"^(?:wo\s*#*\s*|#+)+",
                "",
                str(data.get("number") or data.get("id") or "").strip(),
                flags=re.I,
            ).strip()
            veh_id = str(data.get("vehicle_id") or "").strip()
            veh_name = str(data.get("vehicle_name") or "").strip()

            if is_completed and (wo_identifier or veh_id):
                wo_label = f"WO #{wo_identifier}" if wo_identifier else "Fleetio WO"
                remedy_text = f"Completed in Fleetio ({wo_label})"
                wo_ts = data.get("completed_at") or webhook_ts
                update_payload = {
                    "compliance_status": "CLEARED",
                    "punitive_exposure": 0,
                    "remedy_logistics": remedy_text,
                    "last_fleetio_sync_at": wo_ts or _utc_now_iso(),
                    "updated_at": _utc_now_iso(),
                }
                ending_meter = (
                    (data.get("ending_meter_entry") or {}).get("value")
                    if isinstance(data.get("ending_meter_entry"), dict)
                    else None
                )
                parsed_ending_meter: Optional[float] = None
                if ending_meter is not None:
                    try:
                        parsed_ending_meter = float(ending_meter)
                        update_payload["fleetio_meter_reading"] = parsed_ending_meter
                    except (ValueError, TypeError):
                        pass

                valid_org_uuid = _valid_uuid_or_none(resolved_org_id)
                res_wo = None

                if veh_id:
                    def _q_wo_veh():
                        q = supabase.table("monitored_vehicles").update(update_payload).eq("fleetio_vehicle_id", veh_id)
                        return q.eq("organization_id", valid_org_uuid) if valid_org_uuid else q
                    res_wo = _execute_with_retry(_q_wo_veh)

                if (not res_wo or not res_wo.data) and wo_identifier:
                    def _q_wo_label():
                        q = supabase.table("monitored_vehicles").update(update_payload).ilike("work_order_id", f"%{wo_identifier}%")
                        return q.eq("organization_id", valid_org_uuid) if valid_org_uuid else q
                    res_wo = _execute_with_retry(_q_wo_label)

                updated_rows = len(res_wo.data or []) if res_wo else 0
                for row in (res_wo.data or []) if res_wo else []:
                    _record_custody_event(
                        supabase,
                        vehicle_id=str(row.get("id") or ""),
                        vin=str(row.get("vin") or ""),
                        organization_id=valid_org_uuid,
                        source="fleetio_webhook",
                        event_type="wo_completed",
                        external_event_id=(
                            f"fleetio-webhook-{webhook_id}-wo_completed"
                            if webhook_id
                            else (delivery_id or None)
                        ),
                        external_ref=wo_label,
                        title=f"Fleetio Work Order Completed ({wo_label})",
                        detail=remedy_text,
                        compliance_status="CLEARED",
                        punitive_exposure=0,
                        meter_reading=parsed_ending_meter,
                        source_timestamp=wo_ts,
                        raw_payload=payload,
                    )

                if updated_rows == 0:
                    logger.warning(
                        f"Fleetio WO closeout matched 0 monitored_vehicles rows: wo={wo_identifier}, veh_id={veh_id}, veh_name={veh_name}, org={valid_org_uuid}"
                    )

                return {"received": True, "action": "liability_cleared", "updated_rows": updated_rows}

        return {"received": True, "action": "ignored"}
    except HTTPException:
        raise
    except Exception as err:
        logger.error(f"Error handling Fleetio webhook: {err}", exc_info=True)
        return {"received": True}