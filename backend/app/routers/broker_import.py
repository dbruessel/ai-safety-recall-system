import asyncio
import csv
import io
import os
import re
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

import httpx
from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from pydantic import BaseModel

try:
    import pypdf
except ImportError:
    pypdf = None

try:
    import openpyxl
except ImportError:
    openpyxl = None

from supabase import Client, create_client

router = APIRouter(prefix="/api/broker", tags=["Broker Schedule Importer"])


def get_supabase() -> Client:
    url = (
        os.getenv("SUPABASE_URL")
        or os.getenv("VITE_SUPABASE_URL")
        or ""
    ).strip()
    key = (
        os.getenv("SUPABASE_SERVICE_KEY")
        or os.getenv("SUPABASE_SERVICE_ROLE_KEY")
        or os.getenv("SUPABASE_KEY")
        or os.getenv("SUPABASE_ANON_KEY")
        or ""
    ).strip()

    if not url or not key:
        raise HTTPException(
            status_code=500,
            detail="Supabase credentials not configured on server.",
        )
    return create_client(url, key)


# ---------------------------------------------------------------------------
# 49 CFR Part 565 VIN Check-Digit & Format Validator
# ---------------------------------------------------------------------------
VIN_TRANSLITERATION = {
    "A": 1, "B": 2, "C": 3, "D": 4, "E": 5, "F": 6, "G": 7, "H": 8,
    "J": 1, "K": 2, "L": 3, "M": 4, "N": 5, "P": 7, "R": 9,
    "S": 2, "T": 3, "U": 4, "V": 5, "W": 6, "X": 7, "Y": 8, "Z": 9,
    "0": 0, "1": 1, "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7, "8": 8, "9": 9,
}
VIN_WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2]
CANDIDATE_VIN_REGEX = re.compile(r"\b[A-Z0-9]{15,19}\b")


def validate_vin_49_cfr_565(raw_vin: str) -> Tuple[bool, Optional[str]]:
    vin = re.sub(r"[^A-Z0-9]", "", (raw_vin or "").upper())
    if len(vin) != 17:
        return False, f"Invalid length ({len(vin)} chars; expected 17)"
    if any(ch in vin for ch in ("I", "O", "Q")):
        return False, "Contains illegal VIN character (I, O, or Q)"

    total = 0
    for idx, ch in enumerate(vin):
        val = VIN_TRANSLITERATION.get(ch)
        if val is None:
            return False, f"Invalid character '{ch}' at position {idx + 1}"
        total += val * VIN_WEIGHTS[idx]

    remainder = total % 11
    expected_check = "X" if remainder == 10 else str(remainder)
    actual_check = vin[8]
    if actual_check != expected_check:
        return False, f"Failed 49 CFR 565 check-digit (pos 9 is '{actual_check}', expected '{expected_check}')"

    return True, None


# ---------------------------------------------------------------------------
# Multi-Format Schedule Parsers (ACORD 127 PDF, CSV/TSV, XLSX)
# ---------------------------------------------------------------------------
def _normalize_header(h: str) -> str:
    return re.sub(r"[^a-z0-9]", "", (h or "").lower())


def _extract_rows_from_table(headers: List[str], rows: List[List[Any]]) -> List[Dict[str, Any]]:
    norm_headers = [_normalize_header(h) for h in headers]

    def find_col(candidates: List[str]) -> Optional[int]:
        for idx, nh in enumerate(norm_headers):
            if any(c == nh or c in nh for c in candidates):
                return idx
        return None

    vin_col = find_col(["vin", "vehicleidentification", "serial"])
    year_col = find_col(["year", "yr", "modelyear"])
    make_col = find_col(["make", "manufacturer", "mfr"])
    model_col = find_col(["model", "bodytype"])
    unit_col = find_col(["unit", "unitnumber", "unitno", "vehno", "vehicle", "fleetid", "truck"])

    extracted: List[Dict[str, Any]] = []
    for row in rows:
        if not row or all(str(cell or "").strip() == "" for cell in row):
            continue

        raw_vin = ""
        if vin_col is not None and vin_col < len(row):
            raw_vin = str(row[vin_col] or "").strip().upper()
        else:
            for cell in row:
                token = re.sub(r"[^A-Z0-9]", "", str(cell or "").upper())
                if 15 <= len(token) <= 19 and any(c.isdigit() for c in token):
                    raw_vin = token
                    break

        if not raw_vin:
            continue

        year_val = None
        if year_col is not None and year_col < len(row):
            yr_str = re.sub(r"[^0-9]", "", str(row[year_col] or ""))
            if len(yr_str) == 4:
                year_val = int(yr_str)

        make_val = str(row[make_col] or "").strip() if make_col is not None and make_col < len(row) else ""
        model_val = str(row[model_col] or "").strip() if model_col is not None and model_col < len(row) else ""
        unit_val = str(row[unit_col] or "").strip() if unit_col is not None and unit_col < len(row) else ""

        extracted.append({
            "vin": raw_vin,
            "year": year_val,
            "make": make_val or None,
            "model": model_val or None,
            "unit_number": unit_val or None,
        })
    return extracted


def parse_csv_bytes(content: bytes) -> List[Dict[str, Any]]:
    text = content.decode("utf-8-sig", errors="replace")

    # Unwrap lines where an entire CSV row was wrapped in outer quotes by Excel/Notepad
    cleaned_lines = []
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith('"') and stripped.endswith('"') and "," in stripped:
            stripped = stripped[1:-1].replace('""', '"')
        cleaned_lines.append(stripped)
    text = "\n".join(cleaned_lines)

    sample = "\n".join(cleaned_lines[:5])

    # Auto-detect delimiter (tab, semicolon, pipe, or comma)
    delimiter = ","
    for candidate in ("\t", ";", "|", ","):
        if sample.count(candidate) > 0:
            try:
                dialect = csv.Sniffer().sniff(sample, delimiters=",\t;|")
                delimiter = dialect.delimiter
            except csv.Error:
                delimiter = candidate
            break

    reader = list(csv.reader(io.StringIO(text), delimiter=delimiter))
    if not reader:
        return []

    extracted = _extract_rows_from_table(reader[0], reader[1:])

    # Fallback: if a cell still contains multiple tokens (e.g., space-delimited line), extract the VIN token
    for item in extracted:
        raw = (item.get("vin") or "").upper()
        if " " in raw or len(re.sub(r"[^A-Z0-9]", "", raw)) > 19:
            match = CANDIDATE_VIN_REGEX.search(raw)
            if match:
                item["vin"] = match.group(0)

    return extracted


def parse_xlsx_bytes(content: bytes) -> List[Dict[str, Any]]:
    if openpyxl is None:
        raise HTTPException(status_code=500, detail="openpyxl is not installed on the backend.")
    wb = openpyxl.load_workbook(io.BytesIO(content), read_only=True, data_only=True)
    ws = wb.active
    rows = [[cell for cell in row] for row in ws.iter_rows(values_only=True)]
    if not rows:
        return []
    return _extract_rows_from_table([str(c or "") for c in rows[0]], rows[1:])


def parse_pdf_bytes(content: bytes) -> Tuple[List[Dict[str, Any]], Optional[str], Optional[str]]:
    if pypdf is None:
        raise HTTPException(status_code=500, detail="pypdf is not installed on the backend.")
    reader = pypdf.PdfReader(io.BytesIO(content))
    full_text = "\n".join(page.extract_text() or "" for page in reader.pages)

    dot_match = re.search(r"(?:US\s*DOT|DOT\s*#|DOT\s*NO\.?)[:\s#]*([0-9]{5,8})", full_text, re.IGNORECASE)
    detected_dot = dot_match.group(1) if dot_match else None

    insured_match = re.search(r"(?:NAMED\s+INSURED|APPLICANT|INSURED\s+NAME)[:\s]+([^\n\r]{3,65})", full_text, re.IGNORECASE)
    detected_name = insured_match.group(1).strip() if insured_match else None

    seen = set()
    vehicles: List[Dict[str, Any]] = []
    for line in full_text.splitlines():
        upper_line = line.upper()
        for match in CANDIDATE_VIN_REGEX.finditer(upper_line):
            token = match.group(0)
            if not any(c.isdigit() for c in token) or not any(c.isalpha() for c in token):
                continue
            if token in seen:
                continue
            seen.add(token)

            yr_match = re.search(r"\b(19[89][0-9]|20[0-3][0-9])\b", upper_line)
            unit_match = re.search(r"(?:UNIT|VEH|#)\s*([A-Z0-9-]{1,12})", upper_line)
            vehicles.append({
                "vin": token,
                "year": int(yr_match.group(1)) if yr_match else None,
                "make": None,
                "model": None,
                "unit_number": unit_match.group(1) if unit_match else None,
            })

    return vehicles, detected_name, detected_dot


# ---------------------------------------------------------------------------
# NHTSA vPIC Decode & ODI Open Recalls Helpers
# ---------------------------------------------------------------------------
async def decode_and_scrub_vin(client: httpx.AsyncClient, item: Dict[str, Any]) -> Dict[str, Any]:
    vin = item["vin"]
    year = item.get("year")
    make = item.get("make")
    model = item.get("model")

    try:
        vpic_url = f"https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValuesExtended/{vin}?format=json"
        vpic_resp = await client.get(vpic_url, timeout=8.0)
        if vpic_resp.status_code == 200:
            results = vpic_resp.json().get("Results", [])
            if results:
                r = results[0]
                if not year and r.get("ModelYear") and str(r["ModelYear"]).isdigit():
                    year = int(r["ModelYear"])
                if not make and r.get("Make"):
                    make = r["Make"].strip().title()
                if not model and r.get("Model"):
                    model = r["Model"].strip()
    except Exception:
        pass

    recalls: List[Dict[str, Any]] = []
    if year and make and model:
        try:
            odi_url = (
                f"https://api.nhtsa.gov/recalls/recallsByVehicle"
                f"?make={make}&model={model}&modelYear={year}"
            )
            odi_resp = await client.get(odi_url, timeout=8.0)
            if odi_resp.status_code == 200:
                for rec in odi_resp.json().get("results", []):
                    recalls.append({
                        "campaign_number": rec.get("NHTSACampaignNumber"),
                        "component": rec.get("Component"),
                        "summary": rec.get("Summary"),
                        "consequence": rec.get("Consequence"),
                        "remedy": rec.get("Remedy"),
                    })
        except Exception:
            pass

    return {
        "vin": vin,
        "year": year,
        "make": make or "Unknown",
        "model": model or "Commercial Unit",
        "unit_number": item.get("unit_number"),
        "open_recalls_count": len(recalls),
        "recalls": recalls,
    }


# ---------------------------------------------------------------------------
# Endpoints: Preview (with Mid-Term Diff) & Commit
# ---------------------------------------------------------------------------
@router.post("/import-schedule/preview")
async def preview_broker_schedule(
    file: UploadFile = File(...),
    master_profile_id: Optional[str] = Form(None),
    existing_fleet_name: Optional[str] = Form(None),
):
    """
    Step 1: Parse ACORD 127 PDF, CSV/TSV, or XLSX, validate every VIN under 49 CFR Part 565,
    and optionally diff against an existing fleet's active monitored_vehicles roster.
    """
    filename = (file.filename or "").lower()
    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")

    detected_fleet_name = None
    detected_dot = None

    if filename.endswith(".pdf"):
        raw_vehicles, detected_fleet_name, detected_dot = parse_pdf_bytes(content)
        source_format = "ACORD_127_PDF"
    elif filename.endswith(".xlsx") or filename.endswith(".xls"):
        raw_vehicles = parse_xlsx_bytes(content)
        source_format = "AMS_XLSX_SCHEDULE"
    elif filename.endswith(".csv") or filename.endswith(".txt") or filename.endswith(".tsv"):
        raw_vehicles = parse_csv_bytes(content)
        source_format = "AMS_CSV_SCHEDULE"
    else:
        raise HTTPException(
            status_code=400,
            detail="Unsupported file type. Upload an ACORD 127 PDF (.pdf), Excel (.xlsx), or CSV (.csv).",
        )

    valid_vehicles: List[Dict[str, Any]] = []
    flagged_vehicles: List[Dict[str, Any]] = []
    seen_vins = set()

    for idx, item in enumerate(raw_vehicles, start=1):
        clean_vin = re.sub(r"[^A-Z0-9]", "", (item.get("vin") or "").upper())
        if not clean_vin:
            continue
        if clean_vin in seen_vins:
            flagged_vehicles.append({
                "row": idx,
                "vin": clean_vin,
                "unit_number": item.get("unit_number"),
                "reason": "Duplicate VIN in uploaded schedule",
            })
            continue
        seen_vins.add(clean_vin)

        is_valid, reason = validate_vin_49_cfr_565(clean_vin)
        if is_valid:
            valid_vehicles.append({
                "vin": clean_vin,
                "year": item.get("year"),
                "make": item.get("make"),
                "model": item.get("model"),
                "unit_number": item.get("unit_number"),
            })
        else:
            flagged_vehicles.append({
                "row": idx,
                "vin": clean_vin,
                "unit_number": item.get("unit_number"),
                "reason": reason,
            })

    # Optional Mid-Term Schedule Diff against existing monitored_vehicles
    diff_summary = None
    if master_profile_id and existing_fleet_name:
        sb = get_supabase()
        existing_res = (
            sb.table("monitored_vehicles")
            .select("id, vin, year, make, model, terminal")
            .eq("profile_id", master_profile_id)
            .eq("division", existing_fleet_name.strip())
            .execute()
        )
        existing_rows = existing_res.data or []
        existing_by_vin = {r["vin"].upper(): r for r in existing_rows if r.get("vin")}
        uploaded_by_vin = {v["vin"]: v for v in valid_vehicles}

        added_vehicles = [
            v for vin, v in uploaded_by_vin.items() if vin not in existing_by_vin
        ]
        removed_vehicles = [
            {
                "id": r["id"],
                "vin": r["vin"],
                "year": r.get("year"),
                "make": r.get("make"),
                "model": r.get("model"),
                "unit_number": r.get("terminal"),
            }
            for vin, r in existing_by_vin.items()
            if vin not in uploaded_by_vin
        ]
        unchanged_vehicles = [
            v for vin, v in uploaded_by_vin.items() if vin in existing_by_vin
        ]

        diff_summary = {
            "existing_fleet_name": existing_fleet_name.strip(),
            "prior_active_count": len(existing_rows),
            "added_count": len(added_vehicles),
            "removed_count": len(removed_vehicles),
            "unchanged_count": len(unchanged_vehicles),
            "added_vehicles": added_vehicles,
            "removed_vehicles": removed_vehicles,
            "unchanged_vehicles": unchanged_vehicles,
        }

    return {
        "source_format": source_format,
        "filename": file.filename,
        "detected_fleet_name": detected_fleet_name,
        "detected_dot": detected_dot,
        "total_rows_parsed": len(raw_vehicles),
        "valid_count": len(valid_vehicles),
        "flagged_count": len(flagged_vehicles),
        "valid_vehicles": valid_vehicles,
        "flagged_vehicles": flagged_vehicles,
        "diff": diff_summary,
    }


class VehicleCommitItem(BaseModel):
    vin: str
    year: Optional[int] = None
    make: Optional[str] = None
    model: Optional[str] = None
    unit_number: Optional[str] = None


class ScheduleCommitRequest(BaseModel):
    master_profile_id: str
    fleet_name: str
    dot_number: Optional[str] = None
    underwriter_rep: Optional[str] = None
    import_mode: str = "create"  # "create" | "diff_update"
    existing_fleet_id: Optional[str] = None
    remove_missing_vins: bool = True
    vehicles: List[VehicleCommitItem]


@router.post("/import-schedule/commit")
async def commit_broker_schedule(payload: ScheduleCommitRequest):
    """
    Step 2: Create or diff-update a client fleet under managed_fleets, decode VINs via NHTSA vPIC,
    sync monitored_vehicles (adding new units & optionally removing retired units),
    and return immediate NHTSA recall findings + mid-term diff metrics.
    """
    if not payload.vehicles:
        raise HTTPException(status_code=400, detail="No valid vehicles provided for import.")

    try:
        sb = get_supabase()
        clean_fleet_name = payload.fleet_name.strip()

        prior_vins_set = set()
        if payload.import_mode == "diff_update":
            prior_res = (
                sb.table("monitored_vehicles")
                .select("vin")
                .eq("profile_id", payload.master_profile_id)
                .eq("division", clean_fleet_name)
                .execute()
            )
            prior_vins_set = {r["vin"].upper() for r in (prior_res.data or []) if r.get("vin")}

        async with httpx.AsyncClient() as client:
            tasks = [
                decode_and_scrub_vin(client, v.model_dump())
                for v in payload.vehicles[:250]
            ]
            enriched_vehicles = await asyncio.gather(*tasks)

        for ev in enriched_vehicles:
            ev["is_newly_added"] = (
                payload.import_mode == "diff_update" and ev["vin"] not in prior_vins_set
            )

        total_open_recalls = sum(v["open_recalls_count"] for v in enriched_vehicles)
        newly_added_vehicles = [v for v in enriched_vehicles if v["is_newly_added"]]
        newly_added_open_recalls = sum(v["open_recalls_count"] for v in newly_added_vehicles)

        uploaded_vins_set = {v["vin"] for v in enriched_vehicles}
        removed_vins = sorted(list(prior_vins_set - uploaded_vins_set))
        if payload.import_mode == "diff_update" and payload.remove_missing_vins and removed_vins:
            (
                sb.table("monitored_vehicles")
                .delete()
                .eq("profile_id", payload.master_profile_id)
                .eq("division", clean_fleet_name)
                .in_("vin", removed_vins)
                .execute()
            )

        punitive_exposure = total_open_recalls * 250000
        safety_score = max(0, min(100, 100 - (total_open_recalls * 4)))
        fleet_status = "review_required" if total_open_recalls > 0 else "active"

        now_iso = datetime.now(timezone.utc).isoformat()
        fleet_record = {
            "master_profile_id": payload.master_profile_id,
            "fleet_name": clean_fleet_name,
            "dot_number": payload.dot_number.strip() if payload.dot_number else None,
            "underwriter_rep": payload.underwriter_rep.strip() if payload.underwriter_rep else None,
            "vin_count": len(enriched_vehicles),
            "safety_score": safety_score,
            "punitive_exposure": punitive_exposure,
            "status": fleet_status,
            "ecosystem_feeds": ["ACORD_127_IMPORT"],
            "last_audit_at": now_iso,
        }

        fleet_id = payload.existing_fleet_id
        if payload.import_mode == "diff_update" and fleet_id:
            fleet_res = (
                sb.table("managed_fleets")
                .update(fleet_record)
                .eq("id", fleet_id)
                .execute()
            )
            if not fleet_res.data:
                fleet_res = sb.table("managed_fleets").insert(fleet_record).execute()
                fleet_id = fleet_res.data[0]["id"] if fleet_res.data else fleet_id
        else:
            fleet_res = sb.table("managed_fleets").insert(fleet_record).execute()
            if not fleet_res.data:
                raise HTTPException(status_code=500, detail="Failed to create managed_fleets record.")
            fleet_id = fleet_res.data[0]["id"]

        vehicle_rows = [
            {
                "profile_id": payload.master_profile_id,
                "vin": v["vin"],
                "year": v["year"],
                "make": v["make"],
                "model": v["model"],
                "terminal": v["unit_number"] or "Main Terminal",
                "division": clean_fleet_name,
                "telematics_provider": "acord_127_import",
            }
            for v in enriched_vehicles
        ]

        # Try composite upsert first; if no unique index exists on (profile_id, vin), delete+insert cleanly
        try:
            sb.table("monitored_vehicles").upsert(
                vehicle_rows,
                on_conflict="profile_id,vin",
            ).execute()
        except Exception:
            vins_to_replace = [r["vin"] for r in vehicle_rows]
            (
                sb.table("monitored_vehicles")
                .delete()
                .eq("profile_id", payload.master_profile_id)
                .in_("vin", vins_to_replace)
                .execute()
            )
            sb.table("monitored_vehicles").insert(vehicle_rows).execute()

        return {
            "status": "diff_updated" if payload.import_mode == "diff_update" else "imported",
            "import_mode": payload.import_mode,
            "fleet_id": fleet_id,
            "fleet_name": clean_fleet_name,
            "fleet_status": fleet_status,
            "safety_score": safety_score,
            "punitive_exposure": punitive_exposure,
            "vehicles_imported": len(enriched_vehicles),
            "total_open_recalls": total_open_recalls,
            "diff_metrics": {
                "added_count": len(newly_added_vehicles),
                "added_open_recalls": newly_added_open_recalls,
                "removed_count": len(removed_vins) if payload.remove_missing_vins else 0,
                "removed_vins": removed_vins if payload.remove_missing_vins else [],
                "unchanged_count": len(enriched_vehicles) - len(newly_added_vehicles),
            } if payload.import_mode == "diff_update" else None,
            "vehicles": enriched_vehicles,
        }
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Schedule commit error: {str(exc)}")