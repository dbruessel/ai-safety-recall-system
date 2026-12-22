from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import time
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, BackgroundTasks, HTTPException, Query, Request
from pydantic import BaseModel, Field

from app.routers.fleetio_sync import check_vin_recalls, get_supabase_client
from app.services.samsara_service import SamsaraService

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/integrations/samsara", tags=["Samsara Integration"])

UUID_REGEX = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)
_RECENT_WEBHOOK_KEYS: Dict[str, float] = {}
_WEBHOOK_DEDUP_TTL_SECONDS = 120.0

CRITICAL_DEFECT_KEYWORDS = [
    "brake",
    "steering",
    "airbag",
    "fire",
    "fuel",
    "suspension",
    "drag link",
    "wheel",
    "axle",
    "tire",
]


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _valid_uuid_or_none(val: Optional[str]) -> Optional[str]:
    if not val:
        return None
    cleaned = str(val).strip()
    return cleaned if UUID_REGEX.match(cleaned) else None


def _is_duplicate_webhook(key: str) -> bool:
    now = time.monotonic()
    for k in [k for k, ts in _RECENT_WEBHOOK_KEYS.items() if now - ts > _WEBHOOK_DEDUP_TTL_SECONDS]:
        _RECENT_WEBHOOK_KEYS.pop(k, None)
    if key in _RECENT_WEBHOOK_KEYS:
        return True
    _RECENT_WEBHOOK_KEYS[key] = now
    return False


def _extract_recalls_and_specs(vin: str, vehicle_dict: Dict[str, Any]) -> tuple[List[Dict[str, Any]], Dict[str, Any]]:
    lookup = check_vin_recalls(
        vin=vin,
        fallback_make=vehicle_dict.get("make"),
        fallback_model=vehicle_dict.get("model"),
        fallback_year=vehicle_dict.get("year"),
    )
    if isinstance(lookup, dict):
        return lookup.get("recalls") or [], lookup.get("decoded") or {}
    if isinstance(lookup, list):
        return lookup, {}
    return [], {}


def _record_samsara_custody_event(
    supabase: Any,
    *,
    vehicle_id: Optional[str],
    vin: str,
    organization_id: Optional[str],
    event_type: str,
    title: str,
    detail: str,
    external_event_id: Optional[str] = None,
    external_ref: Optional[str] = None,
    compliance_status: Optional[str] = None,
    punitive_exposure: Optional[float] = None,
    meter_reading: Optional[float] = None,
    source_timestamp: Optional[str] = None,
    raw_payload: Optional[Dict[str, Any]] = None,
) -> None:
    clean_vin = vin.strip().upper()
    canonical = json.dumps(raw_payload or {}, sort_keys=True, default=str)
    payload_hash = hashlib.sha256(canonical.encode("utf-8")).hexdigest()

    row = {
        "vehicle_id": _valid_uuid_or_none(vehicle_id),
        "vin": clean_vin,
        "organization_id": _valid_uuid_or_none(organization_id),
        "source": "samsara_webhook" if external_event_id else "samsara_sync",
        "event_type": event_type,
        "external_event_id": str(external_event_id).strip() if external_event_id else None,
        "external_ref": str(external_ref).strip() if external_ref else None,
        "title": title,
        "detail": detail,
        "compliance_status": compliance_status,
        "punitive_exposure": punitive_exposure,
        "meter_reading": meter_reading,
        "source_timestamp": source_timestamp or _utc_now_iso(),
        "received_at": _utc_now_iso(),
        "payload_hash": payload_hash,
        "raw_payload": raw_payload,
    }

    try:
        if row["external_event_id"]:
            existing = (
                supabase.table("custody_events")
                .select("id")
                .eq("source", row["source"])
                .eq("external_event_id", row["external_event_id"])
                .limit(1)
                .execute()
            )
            if existing.data:
                return
        supabase.table("custody_events").insert(row).execute()
    except Exception as exc:
        msg = str(exc)
        if "23505" in msg or "duplicate key" in msg.lower():
            return
        logger.error(f"Failed to append Samsara custody_event for {clean_vin} ({event_type}): {exc}")
        raise


def audit_and_persist_samsara_vehicle(
    vehicle_dict: Dict[str, Any],
    api_token: Optional[str] = None,
    organization_id: Optional[str] = None,
    profile_id: Optional[str] = None,
    dvir_defect_note: Optional[str] = None,
    webhook_event_id: Optional[str] = None,
    webhook_event_type: Optional[str] = None,
    source_timestamp: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    vin = (vehicle_dict.get("vin") or "").strip().upper()
    if len(vin) != 17:
        logger.warning(f"Samsara vehicle missing/invalid 17-char VIN ({vin!r}); skipping audit.")
        return None

    samsara_veh_id = str(vehicle_dict.get("samsara_id") or vehicle_dict.get("id") or "").strip()
    resolved_token = (api_token or os.getenv("SAMSARA_API_TOKEN") or "").strip()
    supabase = get_supabase_client()

    existing_row: Dict[str, Any] = {}
    try:
        existing_res = (
            supabase.table("monitored_vehicles")
            .select(
                "id, organization_id, profile_id, unit_number, fleetio_vehicle_id, "
                "work_order_id, fleetio_work_order_id, fleetio_wo_url, compliance_status"
            )
            .eq("vin", vin)
            .limit(1)
            .execute()
        )
        if existing_res.data:
            existing_row = existing_res.data[0]
    except Exception as lookup_err:
        logger.debug(f"Could not load existing monitored_vehicles row for {vin}: {lookup_err}")

    recalls, decoded = _extract_recalls_and_specs(vin, vehicle_dict)
    active_recalls = [r for r in recalls if r.get("status") == "open"]
    has_defect = len(active_recalls) > 0
    primary_recall = active_recalls[0] if has_defect else {}

    component_str = str(primary_recall.get("component") or "").lower()
    is_critical = any(kw in component_str for kw in CRITICAL_DEFECT_KEYWORDS)

    campaign_number = primary_recall.get("campaign_number", "CLEAN")
    component_display = primary_recall.get("component", "No Open NHTSA Defect Campaigns")
    defect_summary = (
        f"{campaign_number} — {component_display}"
        if has_defect
        else "No Open NHTSA Defect Campaigns"
    )

    outbound_result: Dict[str, Any] = {"status": "skipped"}
    if resolved_token and samsara_veh_id:
        samsara = SamsaraService(api_token=resolved_token)
        outbound_result = samsara.sync_vehicle_recall_tag(
            samsara_vehicle_id=samsara_veh_id,
            has_critical_recall=(has_defect and is_critical),
        )

    has_active_fleetio_closeout = (
        existing_row.get("compliance_status") == "CLEARED"
        and bool(existing_row.get("fleetio_work_order_id"))
        and not dvir_defect_note
    )

    if not has_defect or has_active_fleetio_closeout:
        compliance_status = "CLEARED"
        punitive_exposure = 0
        remedy_logistics = (
            existing_row.get("remedy_logistics")
            if has_active_fleetio_closeout
            else "NHTSA Safety Certified Defect-Free"
        )
    else:
        compliance_status = "OPEN"
        punitive_exposure = 250000 if is_critical else 0
        if dvir_defect_note:
            remedy_logistics = f"Samsara DVIR Flagged: {dvir_defect_note}"
        elif outbound_result.get("status") == "success":
            remedy_logistics = "Samsara Vehicle Tagged [Critical Safety Recall] — Remediation Required"
        else:
            remedy_logistics = "Samsara Telematics Monitored — Remediation Required"

    unit_name = (
        vehicle_dict.get("name")
        or vehicle_dict.get("unit_number")
        or existing_row.get("unit_number")
        or f"UNIT-{vin[-4:]}"
    )
    make_name = decoded.get("make") or vehicle_dict.get("make") or "COMMERCIAL"
    model_name = decoded.get("model") or vehicle_dict.get("model") or "POWER UNIT"
    year_val = decoded.get("year") or vehicle_dict.get("year") or 2023

    raw_meter = (
        vehicle_dict.get("meter_reading")
        if vehicle_dict.get("meter_reading") is not None
        else vehicle_dict.get("samsara_meter_reading")
    )
    parsed_meter: Optional[float] = None
    if raw_meter is not None:
        try:
            parsed_meter = float(raw_meter)
        except (ValueError, TypeError):
            parsed_meter = None

    try:
        parsed_year = int(year_val)
    except (ValueError, TypeError):
        parsed_year = 2023

    resolved_org_id = _valid_uuid_or_none(organization_id) or existing_row.get("organization_id")
    resolved_prof_id = _valid_uuid_or_none(profile_id) or existing_row.get("profile_id")

    vehicle_data: Dict[str, Any] = {
        "vin": vin,
        "unit_number": unit_name,
        "make": str(make_name).upper(),
        "model": str(model_name).upper(),
        "year": parsed_year,
        "samsara_vehicle_id": samsara_veh_id or existing_row.get("samsara_vehicle_id"),
        "samsara_meter_reading": parsed_meter,
        "telematics_provider": "Samsara",
        "campaign_id": campaign_number,
        "safety_recall_details": defect_summary,
        "compliance_status": compliance_status,
        "punitive_exposure": punitive_exposure,
        "remedy_logistics": remedy_logistics,
        "updated_at": _utc_now_iso(),
    }
    if resolved_org_id:
        vehicle_data["organization_id"] = resolved_org_id
    if resolved_prof_id:
        vehicle_data["profile_id"] = resolved_prof_id

    saved_vehicle_id: Optional[str] = existing_row.get("id")
    try:
        vehicle_res = (
            supabase.table("monitored_vehicles")
            .upsert(vehicle_data, on_conflict="vin")
            .execute()
        )
        if vehicle_res.data:
            saved_vehicle_id = vehicle_res.data[0].get("id") or saved_vehicle_id

        if saved_vehicle_id and has_defect:
            task_data = {
                "vehicle_id": saved_vehicle_id,
                "campaign_number": campaign_number,
                "component": primary_recall.get("component"),
                "summary": primary_recall.get("summary"),
                "remedy": primary_recall.get("remedy"),
                "severity_score": 9.5 if is_critical else 6.0,
                "nuclear_liability_flag": is_critical,
                "status": "closed" if has_active_fleetio_closeout else "open",
            }
            supabase.table("recall_tasks").upsert(
                task_data, on_conflict="vehicle_id,campaign_number"
            ).execute()

        ext_event_id = (
            f"samsara-webhook-{webhook_event_id}-{(webhook_event_type or 'sync').lower()}"
            if webhook_event_id
            else (f"samsara-veh-{samsara_veh_id}" if samsara_veh_id else None)
        )
        event_type = (
            "dvir_defect_flagged"
            if dvir_defect_note
            else ("telemetry_linked" if not webhook_event_id else "telemetry_updated")
        )
        _record_samsara_custody_event(
            supabase,
            vehicle_id=saved_vehicle_id,
            vin=vin,
            organization_id=resolved_org_id,
            event_type=event_type,
            external_event_id=ext_event_id,
            external_ref=f"Samsara #{samsara_veh_id}" if samsara_veh_id else vin,
            title=f"Samsara Telemetry Synced ({unit_name})",
            detail=remedy_logistics,
            compliance_status=compliance_status,
            punitive_exposure=float(punitive_exposure),
            meter_reading=parsed_meter,
            source_timestamp=source_timestamp or _utc_now_iso(),
            raw_payload=vehicle_dict,
        )
    except Exception as db_err:
        logger.error(f"Supabase persistence error for Samsara VIN {vin}: {db_err}")

    return vehicle_data


def run_samsara_sync_task(
    api_token: Optional[str] = None,
    organization_id: Optional[str] = None,
    profile_id: Optional[str] = None,
):
    try:
        resolved_token = (api_token or os.getenv("SAMSARA_API_TOKEN") or "").strip()
        samsara = SamsaraService(api_token=resolved_token)
        vehicles = samsara.fetch_active_vehicles(include_odometer=True)

        synced_count = 0
        for v in vehicles:
            if v.get("vin"):
                audit_and_persist_samsara_vehicle(
                    vehicle_dict=v,
                    api_token=resolved_token,
                    organization_id=organization_id,
                    profile_id=profile_id,
                )
                synced_count += 1

        logger.info(f"Samsara batch sync finished: {synced_count} vehicles audited.")
    except Exception as e:
        logger.error(f"Error during Samsara background sync: {str(e)}", exc_info=True)


class SamsaraSyncRequest(BaseModel):
    api_token: Optional[str] = Field(None, description="Samsara API Token (defaults to env)")
    organization_id: Optional[str] = Field(None, description="Supabase Organization ID")
    profile_id: Optional[str] = Field(None, description="Supabase Profile ID")


class SamsaraOutboundAlertRequest(BaseModel):
    api_token: Optional[str] = Field(None, description="Samsara API Token (defaults to env)")
    samsara_vehicle_id: Optional[str] = Field(
        None,
        description="Specific Samsara Vehicle ID to tag/untag (omit to sync all monitored Samsara vehicles)",
    )
    vin: Optional[str] = Field(None, description="Optional VIN lookup if samsara_vehicle_id is omitted")
    force_clear: bool = Field(
        False, description="Set true to remove the RecallLogic critical alert tag from the Samsara vehicle"
    )


@router.get("/status")
async def samsara_connection_status(organization_id: Optional[str] = Query(None)):
    configured = bool((os.getenv("SAMSARA_API_TOKEN") or "").strip())
    return {
        "connected": configured,
        "mode": "api_token" if configured else None,
        "organization_id": organization_id,
    }


@router.post("/sync")
async def sync_samsara_fleet(
    payload: SamsaraSyncRequest,
    background_tasks: BackgroundTasks,
):
    resolved_token = (payload.api_token or os.getenv("SAMSARA_API_TOKEN") or "").strip()
    if not resolved_token:
        raise HTTPException(
            status_code=400,
            detail="Missing Samsara credentials. Provide api_token in request or configure SAMSARA_API_TOKEN.",
        )

    try:
        samsara = SamsaraService(api_token=resolved_token)
        await samsara.fetch_active_vehicles_async(include_odometer=False)
    except Exception as e:
        raise HTTPException(
            status_code=400,
            detail=f"Samsara API connection or authentication failed: {str(e)}",
        )

    background_tasks.add_task(
        run_samsara_sync_task,
        api_token=resolved_token,
        organization_id=payload.organization_id,
        profile_id=payload.profile_id,
    )

    return {
        "status": "processing",
        "message": "Samsara sync running in background. Vehicles and telemetry are updating.",
    }


@router.post("/push-alerts")
async def push_samsara_outbound_alerts(payload: SamsaraOutboundAlertRequest):
    resolved_token = (payload.api_token or os.getenv("SAMSARA_API_TOKEN") or "").strip()
    if not resolved_token:
        raise HTTPException(
            status_code=400,
            detail="Missing Samsara credentials. Provide api_token or configure SAMSARA_API_TOKEN.",
        )

    samsara = SamsaraService(api_token=resolved_token)

    if payload.samsara_vehicle_id:
        res = await samsara.sync_vehicle_recall_tag_async(
            samsara_vehicle_id=payload.samsara_vehicle_id,
            has_critical_recall=not payload.force_clear,
        )
        return {"status": "completed", "results": [res]}

    supabase = get_supabase_client()
    query = supabase.table("monitored_vehicles").select(
        "vin, samsara_vehicle_id, compliance_status, punitive_exposure"
    )
    if payload.vin:
        query = query.eq("vin", payload.vin.strip().upper())
    else:
        query = query.ilike("telematics_provider", "samsara")

    rows = query.execute().data or []
    results: List[Dict[str, Any]] = []

    for row in rows:
        veh_id = row.get("samsara_vehicle_id")
        if not veh_id:
            continue
        is_open_critical = (
            not payload.force_clear
            and row.get("compliance_status") == "OPEN"
            and (row.get("punitive_exposure") or 0) > 0
        )
        tag_res = await samsara.sync_vehicle_recall_tag_async(
            samsara_vehicle_id=str(veh_id),
            has_critical_recall=is_open_critical,
        )
        tag_res["vin"] = row.get("vin")
        results.append(tag_res)

    return {
        "status": "completed",
        "processed_count": len(results),
        "results": results,
    }


@router.post("/webhook")
async def samsara_webhook_listener(
    request: Request,
    background_tasks: BackgroundTasks,
):
    try:
        raw_body = await request.body()
        secret = (os.getenv("SAMSARA_WEBHOOK_SECRET") or "").strip()

        if secret:
            ts_header = request.headers.get("X-Samsara-Timestamp", "")
            sig_header = request.headers.get("X-Samsara-Signature", "")
            if not SamsaraService.verify_webhook_signature(
                raw_body=raw_body,
                timestamp_header=ts_header,
                signature_header=sig_header,
                base64_secret=secret,
            ):
                raise HTTPException(status_code=401, detail="Invalid Samsara webhook signature")

        payload = json.loads(raw_body.decode("utf-8"))
        event_type = str(
            payload.get("eventType") or request.headers.get("X-Samsara-Event-Type") or ""
        )
        event_id = str(payload.get("eventId") or payload.get("id") or "").strip() or None
        event_ts = payload.get("eventTime") or payload.get("timestamp") or _utc_now_iso()

        body_hash = hashlib.sha256(raw_body).hexdigest()[:16]
        dedup_key = event_id or f"{event_type}:{body_hash}"
        if _is_duplicate_webhook(dedup_key):
            return {"received": True, "action": "deduplicated"}

        data = payload.get("data") or {}
        vehicle_obj = data.get("vehicle") or data

        if event_type in {"VehicleCreated", "VehicleUpdated"}:
            vin = vehicle_obj.get("vin")
            if vin:
                background_tasks.add_task(
                    audit_and_persist_samsara_vehicle,
                    vehicle_obj,
                    None,
                    None,
                    None,
                    None,
                    event_id,
                    event_type,
                    event_ts,
                )
                return {"received": True, "action": "vehicle_audit_queued"}

        if event_type == "DvirSubmitted":
            defects = data.get("defects") or []
            veh_id = str(vehicle_obj.get("id", ""))
            vin = vehicle_obj.get("vin")

            if not vin and veh_id:
                samsara = SamsaraService()
                fetched = await samsara.fetch_vehicle_by_id_async(veh_id)
                if fetched:
                    vehicle_obj = fetched
                    vin = fetched.get("vin")

            if vin:
                defect_summary = (
                    ", ".join(
                        d.get("comment") or d.get("defectType") or "DVIR Defect" for d in defects
                    )
                    if defects
                    else "DVIR Inspection Logged"
                )
                background_tasks.add_task(
                    audit_and_persist_samsara_vehicle,
                    vehicle_obj,
                    None,
                    None,
                    None,
                    defect_summary,
                    event_id,
                    event_type,
                    event_ts,
                )
                return {"received": True, "action": "dvir_recall_audit_queued"}

        return {"received": True, "action": "ignored"}
    except HTTPException:
        raise
    except Exception as err:
        logger.error(f"Error handling Samsara webhook: {err}", exc_info=True)
        return {"received": True}