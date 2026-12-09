import asyncio
import io
import os
import re
from typing import Any, Dict, List, Optional
import httpx
import pandas as pd
from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from pydantic import BaseModel
from pypdf import PdfReader
from supabase import create_client

router = APIRouter(prefix="/api/broker", tags=["broker-import"])

# 49 CFR Part 565 VIN Transliteration & Position Weights
VIN_TRANSLITERATION = {
    "A": 1, "B": 2, "C": 3, "D": 4, "E": 5, "F": 6, "G": 7, "H": 8,
    "J": 1, "K": 2, "L": 3, "M": 4, "N": 5, "P": 7, "R": 9,
    "S": 2, "T": 3, "U": 4, "V": 5, "W": 6, "X": 7, "Y": 8, "Z": 9,
    **{str(d): d for d in range(10)},
}
VIN_WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2]
CANDIDATE_VIN_PATTERN = re.compile(r"\b[A-Z0-9]{15,18}\b")


def _get_supabase():
    url = os.getenv("SUPABASE_URL")
    key = (
        os.getenv("SUPABASE_SERVICE_KEY")
        or os.getenv("SUPABASE_SERVICE_ROLE_KEY")
        or os.getenv("SUPABASE_KEY")
    )
    if not url or not key:
        raise HTTPException(status_code=500, detail="Supabase credentials not configured on server.")
    return create_client(url, key)


def validate_vin_49_cfr_565(raw_vin: str) -> Dict[str, Any]:
    vin = re.sub(r"[^A-Z0-9]", "", (raw_vin or "").upper())
    if len(vin) != 17:
        return {
            "vin": vin,
            "is_valid": False,
            "error": f"Invalid length ({len(vin)} chars; must be 17)",
        }

    illegal = [ch for ch in vin if ch in {"I", "O", "Q"}]
    if illegal:
        return {
            "vin": vin,
            "is_valid": False,
            "error": f"Contains illegal VIN characters: {', '.join(sorted(set(illegal)))}",
        }

    total = sum(VIN_TRANSLITERATION[ch] * VIN_WEIGHTS[idx] for idx, ch in enumerate(vin))
    remainder = total % 11
    expected_check = "X" if remainder == 10 else str(remainder)
    actual_check = vin[8]

    if actual_check != expected_check:
        return {
            "vin": vin,
            "is_valid": False,
            "error": f"49 CFR 565 check-digit mismatch at pos 9 (found '{actual_check}', expected '{expected_check}')",
        }

    return {"vin": vin, "is_valid": True, "error": None}


def _extract_from_pdf(file_bytes: bytes) -> Dict[str, Any]:
    reader = PdfReader(io.BytesIO(file_bytes))
    full_text = "\n".join(page.extract_text() or "" for page in reader.pages)
    upper_text = full_text.upper()

    insured_match = re.search(
        r"(?:NAMED INSURED|APPLICANT\s*/\s*FIRST NAMED INSURED)[:\s]+([^\n\r]+)",
        full_text,
        re.IGNORECASE,
    )
    detected_fleet_name = insured_match.group(1).strip() if insured_match else None

    seen = set()
    vehicles: List[Dict[str, Any]] = []

    for line in upper_text.splitlines():
        candidates = CANDIDATE_VIN_PATTERN.findall(line)
        for cand in candidates:
            if cand.isdigit() or not any(c.isalpha() for c in cand):
                continue
            if cand in seen:
                continue
            seen.add(cand)

            year_match = re.search(r"\b(19[89]\d|20[0-3]\d)\b", line)
            year = int(year_match.group(1)) if year_match else None
            validation = validate_vin_49_cfr_565(cand)

            vehicles.append({
                "vin": validation["vin"],
                "year": year,
                "make": None,
                "model": None,
                "unit_number": None,
                "is_valid_vin": validation["is_valid"],
                "validation_error": validation["error"],
                "source_snippet": line.strip()[:120],
            })

    return {
        "detected_fleet_name": detected_fleet_name,
        "page_count": len(reader.pages),
        "vehicles": vehicles,
    }


def _extract_from_tabular(file_bytes: bytes, filename: str) -> Dict[str, Any]:
    if filename.lower().endswith(".csv"):
        raw_df = pd.read_csv(
            io.BytesIO(file_bytes),
            sep=None,
            engine="python",
            header=None,
            encoding="utf-8-sig",
        )
    else:
        raw_df = pd.read_excel(io.BytesIO(file_bytes), header=None)

    vin_aliases = {"vin", "vehicleidentificationnumber", "serial", "serialnumber", "vinnumber"}
    header_row_idx: Optional[int] = None
    for idx in range(min(10, len(raw_df))):
        row_norms = {
            re.sub(r"[^a-z0-9]", "", str(val).lower())
            for val in raw_df.iloc[idx].tolist()
            if pd.notna(val)
        }
        if row_norms & vin_aliases:
            header_row_idx = idx
            break

    if header_row_idx is not None:
        df = raw_df.iloc[header_row_idx + 1 :].copy()
        df.columns = [str(c).strip() for c in raw_df.iloc[header_row_idx].tolist()]
    else:
        seen = set()
        fallback_vehicles: List[Dict[str, Any]] = []
        for _, row in raw_df.iterrows():
            for val in row.tolist():
                if pd.isna(val):
                    continue
                token = re.sub(r"[^A-Z0-9]", "", str(val).upper())
                if 15 <= len(token) <= 18 and any(c.isalpha() for c in token) and any(c.isdigit() for c in token):
                    if token in seen:
                        continue
                    seen.add(token)
                    validation = validate_vin_49_cfr_565(token)
                    fallback_vehicles.append({
                        "vin": validation["vin"],
                        "year": None,
                        "make": None,
                        "model": None,
                        "unit_number": None,
                        "is_valid_vin": validation["is_valid"],
                        "validation_error": validation["error"],
                    })
        if not fallback_vehicles:
            raise HTTPException(
                status_code=400,
                detail="Could not locate a VIN column or valid vehicle rows in the uploaded file.",
            )
        return {"detected_fleet_name": None, "page_count": 1, "vehicles": fallback_vehicles}

    col_map: Dict[str, str] = {}
    for col in df.columns:
        norm = re.sub(r"[^a-z0-9]", "", str(col).lower())
        if norm in vin_aliases:
            col_map["vin"] = col
        elif norm in {"year", "yr", "modelyear"}:
            col_map["year"] = col
        elif norm in {"make", "manufacturer", "mfg"}:
            col_map["make"] = col
        elif norm in {"model", "mdl"}:
            col_map["model"] = col
        elif norm in {"unit", "unitnumber", "unitno", "vehicle", "veh"}:
            col_map["unit_number"] = col

    seen = set()
    vehicles: List[Dict[str, Any]] = []
    for _, row in df.iterrows():
        raw_vin = str(row.get(col_map["vin"], "")).strip()
        if not raw_vin or raw_vin.lower() == "nan":
            continue
        validation = validate_vin_49_cfr_565(raw_vin)
        if validation["vin"] in seen:
            continue
        seen.add(validation["vin"])

        year_val = None
        if "year" in col_map and pd.notna(row.get(col_map["year"])):
            try:
                year_val = int(float(str(row[col_map["year"]]).strip()))
            except ValueError:
                year_val = None

        vehicles.append({
            "vin": validation["vin"],
            "year": year_val,
            "make": str(row[col_map["make"]]).strip() if "make" in col_map and pd.notna(row.get(col_map["make"])) else None,
            "model": str(row[col_map["model"]]).strip() if "model" in col_map and pd.notna(row.get(col_map["model"])) else None,
            "unit_number": str(row[col_map["unit_number"]]).strip() if "unit_number" in col_map and pd.notna(row.get(col_map["unit_number"])) else None,
            "is_valid_vin": validation["is_valid"],
            "validation_error": validation["error"],
        })

    return {"detected_fleet_name": None, "page_count": 1, "vehicles": vehicles}


@router.post("/import-schedule/preview")
async def preview_broker_schedule(
    file: UploadFile = File(...),
    fleet_name: Optional[str] = Form(None),
):
    filename = file.filename or "upload"
    content = await file.read()

    if filename.lower().endswith(".pdf"):
        parsed = _extract_from_pdf(content)
    elif filename.lower().endswith((".csv", ".xlsx", ".xls")):
        parsed = _extract_from_tabular(content, filename)
    else:
        raise HTTPException(status_code=400, detail="Unsupported file type. Upload PDF, CSV, or XLSX.")

    valid_vehicles = [v for v in parsed["vehicles"] if v["is_valid_vin"]]
    flagged_vehicles = [v for v in parsed["vehicles"] if not v["is_valid_vin"]]

    return {
        "fleet_name": fleet_name or parsed["detected_fleet_name"] or "Unnamed Client Fleet",
        "total_extracted": len(parsed["vehicles"]),
        "valid_count": len(valid_vehicles),
        "flagged_count": len(flagged_vehicles),
        "valid_vehicles": valid_vehicles,
        "flagged_vehicles": flagged_vehicles,
    }


class CommitVehicleItem(BaseModel):
    vin: str
    year: Optional[int] = None
    make: Optional[str] = None
    model: Optional[str] = None
    unit_number: Optional[str] = None


class BrokerScheduleCommitRequest(BaseModel):
    master_profile_id: str
    fleet_name: str
    dot_number: Optional[str] = None
    underwriter_rep: Optional[str] = None
    vehicles: List[CommitVehicleItem]


async def _decode_and_check_nhtsa(client: httpx.AsyncClient, v: CommitVehicleItem) -> Dict[str, Any]:
    vin = v.vin.strip().upper()
    year = v.year
    make = v.make
    model = v.model

    # 1. Decode missing Year/Make/Model via NHTSA vPIC (critical for ACORD 127 PDFs)
    if not (year and make and model):
        try:
            vpic_res = await client.get(
                f"https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/{vin}?format=json",
                timeout=10.0,
            )
            if vpic_res.status_code == 200:
                results = vpic_res.json().get("Results", [])
                if results:
                    row = results[0]
                    if not year and str(row.get("ModelYear", "")).isdigit():
                        year = int(row["ModelYear"])
                    if not make and row.get("Make"):
                        make = row["Make"].strip().title()
                    if not model and row.get("Model"):
                        model = row["Model"].strip()
        except Exception:
            pass

    # 2. Check active NHTSA recalls by Year/Make/Model
    recalls: List[Dict[str, Any]] = []
    if year and make and model:
        try:
            rec_res = await client.get(
                "https://api.nhtsa.gov/recalls/recallsByVehicle",
                params={"make": make, "model": model, "modelYear": year},
                timeout=10.0,
            )
            if rec_res.status_code == 200:
                recalls = rec_res.json().get("results", []) or []
        except Exception:
            pass

    return {
        "vin": vin,
        "year": year,
        "make": make,
        "model": model,
        "unit_number": v.unit_number,
        "open_recalls_count": len(recalls),
        "recalls": [
            {
                "campaign_number": r.get("NHTSACampaignNumber"),
                "component": r.get("Component"),
                "summary": r.get("Summary"),
                "consequence": r.get("Consequence"),
                "remedy": r.get("Remedy"),
            }
            for r in recalls
        ],
    }


@router.post("/import-schedule/commit")
async def commit_broker_schedule(payload: BrokerScheduleCommitRequest):
    """
    Step 2: Create the client fleet under public.managed_fleets, decode VINs via NHTSA vPIC,
    upsert into public.monitored_vehicles (unique_profile_vin), and return NHTSA recall findings.
    """
    valid_items = [v for v in payload.vehicles if validate_vin_49_cfr_565(v.vin)["is_valid"]]
    if not valid_items:
        raise HTTPException(status_code=400, detail="No valid 49 CFR 565 VINs provided to import.")

    supabase = _get_supabase()

    # Decode & scrub NHTSA recalls concurrently (bounded to 8 concurrent requests)
    semaphore = asyncio.Semaphore(8)
    async with httpx.AsyncClient() as client:
        async def bounded_check(item: CommitVehicleItem):
            async with semaphore:
                return await _decode_and_check_nhtsa(client, item)

        enriched_vehicles = await asyncio.gather(*(bounded_check(v) for v in valid_items))

    total_recalls = sum(ev["open_recalls_count"] for ev in enriched_vehicles)
    vehicles_with_recalls = sum(1 for ev in enriched_vehicles if ev["open_recalls_count"] > 0)

    clean_ratio = (len(enriched_vehicles) - vehicles_with_recalls) / len(enriched_vehicles)
    safety_score = max(0, min(100, round(clean_ratio * 100)))
    punitive_exposure = total_recalls * 250000
    fleet_status = "review_required" if total_recalls > 0 else "active"
    clean_fleet_name = payload.fleet_name.strip()

    try:
        # 1. Insert into public.managed_fleets
        fleet_res = (
            supabase.table("managed_fleets")
            .insert({
                "master_profile_id": payload.master_profile_id,
                "fleet_name": clean_fleet_name,
                "dot_number": payload.dot_number.strip() if payload.dot_number else None,
                "vin_count": len(enriched_vehicles),
                "safety_score": safety_score,
                "punitive_exposure": punitive_exposure,
                "status": fleet_status,
                "ecosystem_feeds": ["ACORD_127_IMPORT"],
                "underwriter_rep": payload.underwriter_rep.strip() if payload.underwriter_rep else None,
            })
            .execute()
        )
        if not fleet_res.data:
            raise HTTPException(status_code=500, detail="Failed to create managed fleet in Supabase.")

        fleet_id = fleet_res.data[0]["id"]

        # 2. Upsert power units into public.monitored_vehicles (on_conflict="profile_id,vin")
        vehicle_rows = [
            {
                "profile_id": payload.master_profile_id,
                "vin": ev["vin"],
                "year": ev["year"],
                "make": ev["make"],
                "model": ev["model"],
                "terminal": ev["unit_number"] or "General Fleet",
                "division": clean_fleet_name,
                "telematics_provider": "acord_127_import",
            }
            for ev in enriched_vehicles
        ]
        supabase.table("monitored_vehicles").upsert(
            vehicle_rows, on_conflict="profile_id,vin"
        ).execute()
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Supabase write error: {str(e)}")

    return {
        "status": "imported",
        "fleet_id": fleet_id,
        "fleet_name": clean_fleet_name,
        "fleet_status": fleet_status,
        "safety_score": safety_score,
        "punitive_exposure": punitive_exposure,
        "vehicles_imported": len(enriched_vehicles),
        "total_open_recalls": total_recalls,
        "vehicles": enriched_vehicles,
    }