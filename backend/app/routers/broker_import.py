import io
import re
from typing import Any, Dict, List, Optional
import pandas as pd
from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from pypdf import PdfReader

router = APIRouter(prefix="/api/broker", tags=["broker-import"])

# 49 CFR Part 565 VIN Transliteration & Position Weights
VIN_TRANSLITERATION = {
    "A": 1, "B": 2, "C": 3, "D": 4, "E": 5, "F": 6, "G": 7, "H": 8,
    "J": 1, "K": 2, "L": 3, "M": 4, "N": 5, "P": 7, "R": 9,
    "S": 2, "T": 3, "U": 4, "V": 5, "W": 6, "X": 7, "Y": 8, "Z": 9,
    **{str(d): d for d in range(10)},
}
VIN_WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2]
VIN_PATTERN = re.compile(r"\b[A-HJ-NPR-Z0-9]{17}\b")
CANDIDATE_VIN_PATTERN = re.compile(r"\b[A-Z0-9]{15,18}\b")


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

    # Attempt Named Insured extraction from ACORD 125/127 header
    insured_match = re.search(
        r"(?:NAMED INSURED|APPLICANT\s*/\s*FIRST NAMED INSURED)[:\s]+([^\n\r]+)",
        full_text,
        re.IGNORECASE,
    )
    detected_fleet_name = insured_match.group(1).strip() if insured_match else None

    seen = set()
    vehicles: List[Dict[str, Any]] = []

    # Scan line-by-line to capture Year / Make / Model context near each VIN
    for line in upper_text.splitlines():
        candidates = CANDIDATE_VIN_PATTERN.findall(line)
        for cand in candidates:
            # Skip pure numeric strings (policy numbers, phone numbers, dollar totals)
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
        df = pd.read_csv(io.BytesIO(file_bytes))
    else:
        df = pd.read_excel(io.BytesIO(file_bytes))

    col_map: Dict[str, str] = {}
    for col in df.columns:
        norm = re.sub(r"[^a-z0-9]", "", str(col).lower())
        if norm in {"vin", "vehicleidentificationnumber", "serial", "serialnumber", "vinnumber"}:
            col_map["vin"] = col
        elif norm in {"year", "yr", "modelyear"}:
            col_map["year"] = col
        elif norm in {"make", "manufacturer", "mfg"}:
            col_map["make"] = col
        elif norm in {"model", "mdl"}:
            col_map["model"] = col
        elif norm in {"unit", "unitnumber", "unitno", "vehicle", "veh"}:
            col_map["unit_number"] = col

    if "vin" not in col_map:
        raise HTTPException(
            status_code=400,
            detail="Could not locate a VIN / Serial Number column in the uploaded spreadsheet.",
        )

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

        vehicles.append({
            "vin": validation["vin"],
            "year": int(row[col_map["year"]]) if "year" in col_map and pd.notna(row.get(col_map["year"])) else None,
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
    """
    Step 1: Parse ACORD 127/129 PDF or CSV/XLSX schedule and run 49 CFR 565 VIN validation
    before committing vehicles to Supabase or running NHTSA recall checks.
    """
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