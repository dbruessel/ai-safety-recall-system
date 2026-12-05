from __future__ import annotations

import json
import logging
import os
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, BackgroundTasks, HTTPException, Request
from pydantic import BaseModel, Field

from app.routers.fleetio_sync import check_vin_recalls, get_supabase_client
from app.services.samsara_service import SamsaraService

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/integrations/samsara", tags=["Samsara Integration"])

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


def audit_and_persist_samsara_vehicle(
    vehicle_dict: Dict[str, Any],
    api_token: Optional[str] = None,
    organization_id: Optional[str] = None,
    profile_id: Optional[str] = None,
    dvir_defect_note: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """
    Audits a Samsara vehicle against NHTSA, upserts compliance & punitive exposure
    into Supabase, and syncs outbound critical-recall tags in Samsara Cloud.
    """
    vin = (vehicle_dict.get("vin") or "").strip().upper()
    if len(vin) != 17:
        logger.warning(f"Samsara vehicle missing/invalid 17-char VIN ({vin!r}); skipping audit.")
        return None

    samsara_veh_id = str(vehicle_dict.get("samsara_id") or vehicle_dict.get("id") or "")
    resolved_token = (api_token or os.getenv("SAMSARA_API_TOKEN") or "").strip()

    try:
        recalls = check_vin_recalls(vin) or []
    except Exception as err:
        logger.error(f"NHTSA recall lookup failed for VIN {vin}: {err}")
        recalls = []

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

    if not has_defect:
        compliance_status = "CLEARED"
        punitive_exposure = 0
        remedy_logistics = "NHTSA Safety Certified Defect-Free"
    else:
        compliance_status = "OPEN"
        punitive_exposure = 250000 if is_critical else 0
        if dvir_defect_note:
            remedy_logistics = f"Samsara DVIR Flagged: {dvir_defect_note}"
        elif outbound_result.get("status") == "success":
            remedy_logistics = "Samsara Vehicle Tagged [Critical Safety Recall] — Remediation Required"
        else:
            remedy_logistics = "Samsara Telematics Monitored — Remediation Required"

    unit_name = vehicle_dict.get("name") or vehicle_dict.get("unit_number") or f"UNIT-{vin[-4:]}"
    make_name = vehicle_dict.get("make") or "COMMERCIAL"
    model_name = vehicle_dict.get("model") or "POWER UNIT"
    year_val = vehicle_dict.get("year") or 2023
    meter_reading = vehicle_dict.get("meter_reading")

    try:
        parsed_year = int(year_val)
    except (ValueError, TypeError):
        parsed_year = 2023

    vehicle_data: Dict[str, Any] = {
        "vin": vin,
        "unit_number": unit_name,
        "make": str(make_name).upper(),
        "model": str(model_name).upper(),
        "year": parsed_year,
        "samsara_vehicle_id": samsara_veh_id,
        "samsara_meter_reading": meter_reading,
        "telematics_provider": "samsara",
        "campaign_id": campaign_number,
        "safety_recall_details": defect_summary,
        "compliance_status": compliance_status,
        "punitive_exposure": punitive_exposure,
        "remedy_logistics": remedy_logistics,
        "organization_id": organization_id,
        "profile_id": profile_id,
    }

    try:
        supabase = get_supabase_client()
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
                "status": "open",
            }
            supabase.table("recall_tasks").upsert(
                task_data, on_conflict="vehicle_id,campaign_number"
            ).execute()
    except Exception as db_err:
        logger.error(f"Supabase persistence error for Samsara VIN {vin}: {db_err}")

    logger.info(
        f"Audited Samsara VIN {vin}: Status={compliance_status}, Exposure=${punitive_exposure:,}, Outbound={outbound_result.get('status')}"
    )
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


@router.post("/sync")
async def sync_samsara_fleet(
    payload: SamsaraSyncRequest,
    background_tasks: BackgroundTasks,
):
    """Manual/Cron API trigger to run a full fleet sync against Samsara and NHTSA."""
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
    """Pushes or clears 'RecallLogic: Critical Safety Recall' tags in Samsara Cloud."""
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
        query = query.eq("telematics_provider", "samsara")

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
    """
    Samsara Webhooks 2.0 Listener (returns 200 immediately within Samsara's 10s timeout):
    1. VehicleCreated / VehicleUpdated -> Triggers instant NHTSA recall audit + outbound tag sync.
    2. DvirSubmitted -> Cross-checks driver-reported defects against open NHTSA recalls.
    """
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
        data = payload.get("data") or {}
        vehicle_obj = data.get("vehicle") or data

        if event_type in {"VehicleCreated", "VehicleUpdated"}:
            vin = vehicle_obj.get("vin")
            if vin:
                background_tasks.add_task(audit_and_persist_samsara_vehicle, vehicle_obj)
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
                )
                return {"received": True, "action": "dvir_recall_audit_queued"}

        return {"received": True, "action": "ignored"}
    except HTTPException:
        raise
    except Exception as err:
        logger.error(f"Error handling Samsara webhook: {err}", exc_info=True)
        return {"received": True}