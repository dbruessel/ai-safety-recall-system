import base64
import hashlib
import hmac
import io
import json
import os
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

import requests
from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from reportlab.graphics.barcode.qr import QrCodeWidget
from reportlab.graphics.shapes import Drawing
from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.pdfgen import canvas
from reportlab.platypus import (
    HRFlowable,
    Image,
    KeepTogether,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

router = APIRouter(prefix="/api/broker", tags=["Broker Reports"])

# Environment configuration
SUPABASE_URL = os.getenv("SUPABASE_URL", "").rstrip("/")
SUPABASE_KEY = (
    os.getenv("SUPABASE_SERVICE_ROLE_KEY")
    or os.getenv("SUPABASE_SERVICE_KEY")
    or os.getenv("SUPABASE_KEY", "")
)
SIGNING_KEY_ID = os.getenv("RECALLLOGIC_SIGNING_KID", "rl-cert-2027-01")
ED25519_PRIV_PEM = os.getenv("RECALLLOGIC_ED25519_PRIVATE_KEY_PEM", "")
ED25519_PUB_PEM = os.getenv("RECALLLOGIC_ED25519_PUBLIC_KEY_PEM", "")
HMAC_SECRET = os.getenv("RECALLLOGIC_HMAC_FALLBACK_SECRET", "")
VERIFY_BASE_URL = os.getenv("RECALLLOGIC_VERIFY_BASE_URL", "https://recalllogic.ai/audit/verify").rstrip("/")


def get_headers() -> Dict[str, str]:
    return {
        "apikey": SUPABASE_KEY,
        "Authorization": f"Bearer {SUPABASE_KEY}",
        "Content-Type": "application/json",
    }


def canonical_json_bytes(payload: Dict[str, Any]) -> bytes:
    return json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def canonical_sha256(payload: Dict[str, Any]) -> str:
    return hashlib.sha256(canonical_json_bytes(payload)).hexdigest()


def sign_manifest_server_side(manifest: Dict[str, Any]) -> Dict[str, str]:
    raw = canonical_json_bytes(manifest)
    digest_hex = hashlib.sha256(raw).hexdigest()

    if ED25519_PRIV_PEM:
        try:
            from cryptography.hazmat.primitives.serialization import load_pem_private_key

            priv_key = load_pem_private_key(ED25519_PRIV_PEM.encode("utf-8"), password=None)
            sig = priv_key.sign(raw)
            return {
                "alg": "Ed25519",
                "kid": SIGNING_KEY_ID,
                "manifest_sha256": f"sha256:{digest_hex}",
                "sig": base64.b64encode(sig).decode("ascii"),
            }
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"Ed25519 signing failed: {exc}")

    if HMAC_SECRET:
        mac = hmac.new(HMAC_SECRET.encode("utf-8"), raw, hashlib.sha256).hexdigest()
        return {
            "alg": "HMAC-SHA256-DEV",
            "kid": SIGNING_KEY_ID,
            "manifest_sha256": f"sha256:{digest_hex}",
            "sig": mac,
        }

    raise HTTPException(
        status_code=503,
        detail="Server-side signing key not configured (set RECALLLOGIC_ED25519_PRIVATE_KEY_PEM).",
    )


def build_qr_drawing(url: str, dim: float = 48) -> Drawing:
    qr_widget = QrCodeWidget(url)
    bounds = qr_widget.getBounds()
    qr_w = max(bounds[2] - bounds[0], 1.0)
    qr_h = max(bounds[3] - bounds[1], 1.0)
    drawing = Drawing(dim, dim, transform=[dim / qr_w, 0, 0, dim / qr_h, 0, 0])
    drawing.add(qr_widget)
    return drawing


def draw_canvas_chrome(
    canvas_obj: canvas.Canvas,
    doc,
    watermark_text: Optional[str],
    footer_line: str,
) -> None:
    canvas_obj.saveState()
    width, height = letter

    # Subtle background wash + corner indicator (never cuts across ledger rows)
    if watermark_text:
        canvas_obj.setFont("Helvetica-Bold", 7.5)
        canvas_obj.setFillColor(colors.HexColor("#B45309"))
        canvas_obj.setFillAlpha(0.9)
        canvas_obj.drawRightString(width - 36, height - 16, watermark_text)

        canvas_obj.setFont("Helvetica-Bold", 40)
        canvas_obj.setFillColor(colors.HexColor("#94A3B8"))
        canvas_obj.setFillAlpha(0.065)
        canvas_obj.translate(width / 2, height / 2)
        canvas_obj.rotate(32)
        canvas_obj.drawCentredString(0, 0, watermark_text)
        canvas_obj.restoreState()
        canvas_obj.saveState()

    canvas_obj.setFont("Helvetica", 6.5)
    canvas_obj.setFillColor(colors.HexColor("#64748B"))
    canvas_obj.drawString(36, 14, footer_line)
    canvas_obj.drawRightString(width - 36, 14, f"Page {doc.page}")
    canvas_obj.restoreState()


# ==============================================================================
# REQUEST / RESPONSE MODELS
# ==============================================================================
class FleetSummaryItem(BaseModel):
    organization_id: str
    fleet_name: str
    subscription_tier: Optional[str] = "Standard"
    total_vins: int
    open_recalls: int
    scheduled_recalls: int
    cleared_recalls: int
    safety_score: int


class PortfolioAuditRequest(BaseModel):
    broker_name: Optional[str] = "Apex Risk Brokers"
    fleets: List[FleetSummaryItem]
    sealed: bool = False


class SubmissionVehicleItem(BaseModel):
    vin_masked_or_full: str
    equipment_unit: str
    campaign_defect: str
    custody_state: str
    audit_posture: str
    control_action: str
    closeout_window: str
    work_order_ref: Optional[str] = None
    source_type: str = "ILLUSTRATIVE_MOCK"


class BrokerSubmissionPacketRequest(BaseModel):
    insured_name: str
    broker_name: str = "RecallLogic Brokerage Practice"
    renewal_window_days: Optional[int] = 19
    classification: str = "PROFESSIONAL TIER"
    custody_score: int = 58
    monitored_vins: int = 210
    cleared_units: int = 196
    open_recalls: int = 14
    scheduled_units: int = 0
    is_paid_practice: bool = False
    has_live_nhtsa_match: bool = False
    has_work_order_attachment: bool = False
    vehicles: Optional[List[SubmissionVehicleItem]] = None


class SealBundleRequest(BaseModel):
    manifest: Dict[str, Any]


class VerifyBundleRequest(BaseModel):
    manifest: Dict[str, Any]
    signing: Dict[str, str]


# ==============================================================================
# SEALING & VERIFICATION ENDPOINTS
# ==============================================================================
@router.post("/proof-bundles/seal")
async def seal_proof_bundle(req: SealBundleRequest):
    manifest = dict(req.manifest or {})
    tasks = manifest.get("tasks") or []
    is_paid = bool(manifest.get("is_paid"))
    is_demo = bool(manifest.get("is_demo_mode"))
    has_mock = any(t.get("source_type") == "ILLUSTRATIVE_MOCK" for t in tasks if isinstance(t, dict))
    has_wo = any(
        bool(t.get("fleetio_work_order") or t.get("work_order_ref"))
        for t in tasks
        if isinstance(t, dict)
    )

    missing_prereqs: List[str] = []
    if not is_paid:
        missing_prereqs.append("Paid RecallLogic account / brokerage practice required")
    if is_demo or has_mock or len(tasks) == 0:
        missing_prereqs.append("Live VIN scrub & NHTSA campaign match required")
    if not has_wo:
        missing_prereqs.append("At least one work-order / custody attachment required")

    sealed = len(missing_prereqs) == 0
    manifest["sealed_for_underwriting"] = sealed
    manifest["sealed_at_utc"] = datetime.now(timezone.utc).isoformat()

    signing = sign_manifest_server_side(manifest)
    return {
        "sealed": sealed,
        "missing_prerequisites": missing_prereqs,
        "manifest": manifest,
        "signing": signing,
    }


@router.post("/proof-bundles/verify")
async def verify_proof_bundle(req: VerifyBundleRequest):
    raw = canonical_json_bytes(req.manifest or {})
    expected_digest = f"sha256:{hashlib.sha256(raw).hexdigest()}"
    alg = (req.signing or {}).get("alg", "")
    sig = (req.signing or {}).get("sig", "")
    claimed_digest = (req.signing or {}).get("manifest_sha256", "")

    if claimed_digest != expected_digest:
        return {"valid": False, "reason": "MANIFEST_HASH_MISMATCH", "expected_sha256": expected_digest}

    if alg == "Ed25519" and ED25519_PUB_PEM:
        try:
            from cryptography.hazmat.primitives.serialization import load_pem_public_key

            pub_key = load_pem_public_key(ED25519_PUB_PEM.encode("utf-8"))
            pub_key.verify(base64.b64decode(sig), raw)
            return {"valid": True, "alg": "Ed25519", "manifest_sha256": expected_digest}
        except Exception:
            return {"valid": False, "reason": "INVALID_SIGNATURE", "manifest_sha256": expected_digest}

    if alg == "HMAC-SHA256-DEV" and HMAC_SECRET:
        expected_mac = hmac.new(HMAC_SECRET.encode("utf-8"), raw, hashlib.sha256).hexdigest()
        return {
            "valid": hmac.compare_digest(expected_mac, sig),
            "alg": alg,
            "manifest_sha256": expected_digest,
        }

    return {"valid": False, "reason": "VERIFIER_NOT_CONFIGURED", "manifest_sha256": expected_digest}


# ==============================================================================
# 1. CONSOLIDATED MULTI-FLEET PORTFOLIO AUDIT REPORT
# ==============================================================================
@router.post("/portfolio-audit/pdf")
async def generate_portfolio_audit_pdf(payload: PortfolioAuditRequest):
    fleets = payload.fleets
    broker_name = payload.broker_name or "Apex Risk Brokers"
    now_utc = datetime.now(timezone.utc)
    as_of_iso = now_utc.strftime("%Y-%m-%dT%H:%M:%SZ")

    total_fleets = len(fleets)
    total_vins = sum(f.total_vins for f in fleets)
    total_open = sum(f.open_recalls for f in fleets)
    avg_score = round(sum(f.safety_score for f in fleets) / total_fleets) if total_fleets > 0 else 0

    manifest_digest = canonical_sha256({
        "broker_name": broker_name,
        "as_of": as_of_iso,
        "sealed": payload.sealed,
        "fleets": [f.model_dump() for f in fleets],
    })

    buffer = io.BytesIO()
    doc = SimpleDocTemplate(
        buffer,
        pagesize=letter,
        rightMargin=36,
        leftMargin=36,
        topMargin=32,
        bottomMargin=36,
    )
    story = []
    styles = getSampleStyleSheet()

    PRIMARY = colors.HexColor("#0B132B")
    ACCENT = colors.HexColor("#0284C7")
    SUCCESS = colors.HexColor("#059669")
    WARNING = colors.HexColor("#DC2626")

    title_style = ParagraphStyle(
        "TitleStyle",
        parent=styles["Normal"],
        fontName="Helvetica-Bold",
        fontSize=11.5,
        textColor=PRIMARY,
        alignment=2,
        leading=14,
    )
    heading_style = ParagraphStyle(
        "HeadingStyle",
        parent=styles["Normal"],
        fontName="Helvetica-Bold",
        fontSize=10,
        textColor=PRIMARY,
        leading=14,
    )
    cell_bold = ParagraphStyle(
        "CellBold",
        parent=styles["Normal"],
        fontName="Helvetica-Bold",
        fontSize=8,
        textColor=PRIMARY,
        leading=11,
    )

    logo_path = os.path.join(os.path.dirname(__file__), "..", "assets", "recall-logo.png")
    if os.path.exists(logo_path):
        logo_img = Image(logo_path, width=150, height=40)
    else:
        logo_img = Paragraph(
            "<b>RECALLLOGIC™</b><br/><font size=7 color='#64748B'>Continuous Risk Defense</font>",
            cell_bold,
        )

    header_text = Paragraph(
        "<b>PORTFOLIO UNDERWRITER AUDIT REPORT</b><br/>"
        f"<font size=7.5 color='#64748B'>Book-of-Business Loss Control • <b>{broker_name}</b> • {as_of_iso}</font>",
        title_style,
    )

    header_table = Table([[logo_img, header_text]], colWidths=[185, 355])
    header_table.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("ALIGN", (1, 0), (1, 0), "RIGHT"),
    ]))
    story.append(header_table)
    story.append(Spacer(1, 6))
    story.append(HRFlowable(width="100%", thickness=1.5, color=ACCENT, spaceAfter=10))

    kpi_data = [
        ["Active Fleets Audited", "Managed Power Units", "Portfolio Safety Index", "Active Critical Defect Items"],
        [f"{total_fleets}", f"{total_vins:,}", f"{avg_score} / 100", f"{total_open}"],
    ]
    kpi_table = Table(kpi_data, colWidths=[135, 135, 135, 135])
    kpi_table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), PRIMARY),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, 0), 8),
        ("ALIGN", (0, 0), (-1, -1), "CENTER"),
        ("BACKGROUND", (0, 1), (-1, 1), colors.HexColor("#F8FAFC")),
        ("FONTNAME", (0, 1), (-1, 1), "Helvetica-Bold"),
        ("FONTSIZE", (0, 1), (-1, 1), 12),
        ("TEXTCOLOR", (2, 1), (2, 1), SUCCESS if avg_score >= 80 else WARNING),
        ("TEXTCOLOR", (3, 1), (3, 1), WARNING if total_open > 0 else SUCCESS),
        ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#CBD5E1")),
        ("PADDING", (0, 0), (-1, -1), 6),
    ]))
    story.append(kpi_table)
    story.append(Spacer(1, 14))

    story.append(Paragraph("Client Fleet Loss Control & Risk Breakdown", heading_style))
    story.append(Spacer(1, 6))

    fleet_table_data = [["Insured Commercial Fleet", "Tier", "Total VINs", "Open Recalls", "Cleared", "Safety Score"]]
    for f in fleets:
        fleet_table_data.append([
            f.fleet_name,
            f.subscription_tier or "Standard",
            str(f.total_vins),
            str(f.open_recalls),
            str(f.cleared_recalls),
            f"{f.safety_score} / 100",
        ])

    fleet_table = Table(fleet_table_data, colWidths=[170, 70, 75, 75, 75, 75])
    fleet_table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1E293B")),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, 0), 8),
        ("ALIGN", (1, 0), (-1, -1), "CENTER"),
        ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#E2E8F0")),
        ("PADDING", (0, 0), (-1, -1), 5),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
    ]))
    story.append(fleet_table)

    watermark = None if payload.sealed else "SANDBOX PREVIEW"
    footer_line = f"kid={SIGNING_KEY_ID} | sha256={manifest_digest[:16]}... | fleets={total_fleets}"

    doc.build(
        story,
        onFirstPage=lambda c, d: draw_canvas_chrome(c, d, watermark, footer_line),
        onLaterPages=lambda c, d: draw_canvas_chrome(c, d, watermark, footer_line),
    )
    buffer.seek(0)

    return StreamingResponse(
        buffer,
        media_type="application/pdf",
        headers={"Content-Disposition": "attachment; filename=RecallLogic_Portfolio_Underwriter_Audit.pdf"},
    )


# ==============================================================================
# 2. /BROKERS UNDERWRITING SUBMISSION PACKET (ACORD 125/127 SUPPLEMENT)
# ==============================================================================
@router.post("/submission-packet/pdf")
async def generate_broker_submission_packet_pdf(payload: BrokerSubmissionPacketRequest):
    now_utc = datetime.now(timezone.utc)
    as_of_iso = now_utc.strftime("%Y-%m-%dT%H:%M:%SZ")
    issued_date = now_utc.strftime("%B %-d, %Y") if os.name != "nt" else now_utc.strftime("%B %d, %Y")

    vehicles = payload.vehicles or [
        SubmissionVehicleItem(
            vin_masked_or_full="1XKDD49X5PJ******",
            equipment_unit="Unit #501 • '23 Kenworth T680",
            campaign_defect="Illustrative Sample — Air Brake Circuit",
            custody_state="OPEN",
            audit_posture="MODELED ($250k cap)",
            control_action="Routed to shop WO; odometer & closeout pending",
            closeout_window="Prior to Binding (14 Days)",
            source_type="ILLUSTRATIVE_MOCK",
        ),
        SubmissionVehicleItem(
            vin_masked_or_full="2NKHHM6X7PM******",
            equipment_unit="Unit #518 • '23 Peterbilt 567",
            campaign_defect="Illustrative Sample — Air Brake Circuit",
            custody_state="OPEN",
            audit_posture="MODELED ($250k cap)",
            control_action="Routed to shop WO; odometer & closeout pending",
            closeout_window="Prior to Binding (14 Days)",
            source_type="ILLUSTRATIVE_MOCK",
        ),
    ]

    has_mock = any(v.source_type == "ILLUSTRATIVE_MOCK" for v in vehicles)
    sealed = (
        payload.is_paid_practice
        and payload.has_live_nhtsa_match
        and payload.has_work_order_attachment
        and not has_mock
    )

    manifest_core = {
        "as_of_utc": as_of_iso,
        "insured_name": payload.insured_name,
        "broker_name": payload.broker_name,
        "classification": payload.classification,
        "custody_score": payload.custody_score,
        "monitored_vins": payload.monitored_vins,
        "cleared_units": payload.cleared_units,
        "open_recalls": payload.open_recalls,
        "scheduled_units": payload.scheduled_units,
        "sealed_for_underwriting": sealed,
        "vehicles": [v.model_dump() for v in vehicles],
    }
    manifest_sha = canonical_sha256(manifest_core)
    bundle_id = f"PKT-{now_utc.year}-{manifest_sha[:8].upper()}"
    verify_url = (
        f"{VERIFY_BASE_URL}?bundle={bundle_id}&sha256={manifest_sha[:24]}"
        f"&mode={'sealed' if sealed else 'preview'}"
    )

    qr_drawing = build_qr_drawing(verify_url, dim=44)

    buffer = io.BytesIO()
    doc = SimpleDocTemplate(
        buffer,
        pagesize=letter,
        rightMargin=36,
        leftMargin=36,
        topMargin=26,
        bottomMargin=34,
    )
    story = []
    styles = getSampleStyleSheet()

    PRIMARY = colors.HexColor("#0F172A")
    ACCENT = colors.HexColor("#0284C7")
    AMBER_BG = colors.HexColor("#FFFBEB")
    AMBER_BORDER = colors.HexColor("#F59E0B")
    SUCCESS_BG = colors.HexColor("#ECFDF5")
    BG_LIGHT = colors.HexColor("#F8FAFC")
    BORDER = colors.HexColor("#CBD5E1")

    h_title = ParagraphStyle("HTitle", parent=styles["Normal"], fontName="Helvetica-Bold", fontSize=11, textColor=PRIMARY, alignment=2, leading=13)
    h_sec = ParagraphStyle("HSec", parent=styles["Normal"], fontName="Helvetica-Bold", fontSize=8.5, textColor=PRIMARY, leading=12)
    txt = ParagraphStyle("Txt", parent=styles["Normal"], fontName="Helvetica", fontSize=7.3, textColor=colors.HexColor("#334155"), leading=9.8)
    kpi_lbl = ParagraphStyle("KpiLbl", parent=styles["Normal"], fontName="Helvetica-Bold", fontSize=6.5, textColor=colors.HexColor("#64748B"), leading=8.5)
    kpi_val = ParagraphStyle("KpiVal", parent=styles["Normal"], fontName="Helvetica-Bold", fontSize=12, textColor=PRIMARY, leading=14)

    if not sealed:
        checks = [
            f"{'✓' if payload.is_paid_practice else '○'} Paid Brokerage Practice ($995/mo)",
            f"{'✓' if payload.has_live_nhtsa_match and not has_mock else '○'} Live VIN/NHTSA Match",
            f"{'✓' if payload.has_work_order_attachment else '○'} Work-Order Custody Link",
        ]
        banner = Table(
            [[Paragraph(
                "<b>SANDBOX PREVIEW — UNSEALED SUBMISSION PACKET</b><br/>"
                f"<font size=7>How to reach Sealed: {' · '.join(checks)}</font>",
                ParagraphStyle("Banner", parent=styles["Normal"], fontSize=7.5, textColor=colors.HexColor("#92400E"), alignment=1, leading=10),
            )]],
            colWidths=[540],
        )
        banner.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, -1), AMBER_BG),
            ("BOX", (0, 0), (-1, -1), 0.75, AMBER_BORDER),
            ("PADDING", (0, 0), (-1, -1), 5),
        ]))
        story.append(banner)
        story.append(Spacer(1, 6))

    header = Table(
        [[
            Paragraph(
                f"<font size=6.5 color='#FFFFFF'><b>COMMERCIAL AUTO UNDERWRITING SUBMISSION PACKET</b></font><br/>"
                f"<font size=14 color='#0F172A'><b>{payload.insured_name}</b></font><br/>"
                f"<font size=7 color='#64748B'>Broker: {payload.broker_name} · Renewal Window: {payload.renewal_window_days or 'N/A'} Days · {payload.classification}</font>",
                txt,
            ),
            Paragraph(
                f"<b>RecallLogic</b><br/>"
                f"<font size=7.5 color='#475569'>Chain of Custody<br/>Summary Report</font><br/>"
                f"<font size=7 color='#64748B'>Issued: {issued_date}</font>",
                h_title,
            ),
        ]],
        colWidths=[370, 170],
    )
    header.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LINEBELOW", (0, 0), (-1, -1), 1.5, PRIMARY),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
    ]))
    story.append(header)
    story.append(Spacer(1, 8))

    story.append(Paragraph("1. EXECUTIVE RISK SUMMARY & ACORD 125 / 127 LOSS-CONTROL SUPPLEMENT", h_sec))
    story.append(Spacer(1, 4))

    kpi_row = [[
        Paragraph(f"<font size=6.5 color='#64748B'><b>CUSTODY SCORE</b></font><br/><font size=12 color='#0F172A'><b>{payload.custody_score} / 100</b></font>", txt),
        Paragraph(f"<font size=6.5 color='#64748B'><b>MONITORED SCHEDULE</b></font><br/><font size=12 color='#0F172A'><b>{payload.monitored_vins} VINs</b></font>", txt),
        Paragraph(f"<font size=6.5 color='#64748B'><b>CLEARED / VERIFIED</b></font><br/><font size=12 color='#059669'><b>{payload.cleared_units} Units</b></font>", txt),
        Paragraph(f"<font size=6.5 color='#64748B'><b>OPEN RECALLS</b></font><br/><font size=12 color='#DC2626'><b>{payload.open_recalls} Open</b></font>", txt),
    ]]
    kpi_tbl = Table(kpi_row, colWidths=[135, 135, 135, 135])
    kpi_tbl.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), BG_LIGHT),
        ("GRID", (0, 0), (-1, -1), 0.5, BORDER),
        ("PADDING", (0, 0), (-1, -1), 6),
    ]))
    story.append(kpi_tbl)
    story.append(Spacer(1, 5))

    reconciliation_note = (
        f"Schedule reconciliation: {payload.cleared_units} cleared + {payload.open_recalls} open "
        f"(incl. {payload.scheduled_units} scheduled/in-remediation) = {payload.monitored_vins} total VINs. "
        "Modeled severity tiers are indicative and distinct from verified repair invoices or carrier rate credits."
    )
    story.append(Paragraph(reconciliation_note, ParagraphStyle("RecNote", parent=txt, fontSize=6.8, textColor=colors.HexColor("#475569"))))
    story.append(Spacer(1, 8))

    story.append(Paragraph("2. VIN CUSTODY LEDGER & NHTSA AUDIT SAMPLE", h_sec))
    story.append(Spacer(1, 3))

    ledger_rows = [["VIN", "EQUIPMENT / UNIT", "CAMPAIGN & DEFECT", "STATE", "MODELED POSTURE"]]
    for v in vehicles:
        ledger_rows.append([
            v.vin_masked_or_full,
            v.equipment_unit,
            v.campaign_defect,
            v.custody_state,
            v.audit_posture,
        ])
    ledger_tbl = Table(ledger_rows, colWidths=[105, 125, 165, 60, 85])
    ledger_tbl.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), PRIMARY),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, -1), 7),
        ("GRID", (0, 0), (-1, -1), 0.5, BORDER),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, BG_LIGHT]),
        ("PADDING", (0, 0), (-1, -1), 4),
    ]))
    story.append(ledger_tbl)
    story.append(Spacer(1, 8))

    story.append(Paragraph("3. OPEN-RECALL REMEDIATION & SHOP CLOSEOUT SCHEDULE", h_sec))
    story.append(Spacer(1, 3))

    sched_rows = [["FLAGGED VIN", "DEFECT SUMMARY", "ACTIVE CUSTODY CONTROL", "TARGET CLOSEOUT"]]
    for v in vehicles:
        sched_rows.append([v.vin_masked_or_full, v.campaign_defect, v.control_action, v.closeout_window])
    sched_tbl = Table(sched_rows, colWidths=[105, 145, 185, 105])
    sched_tbl.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), PRIMARY),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, -1), 7),
        ("GRID", (0, 0), (-1, -1), 0.5, BORDER),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, BG_LIGHT]),
        ("PADDING", (0, 0), (-1, -1), 4),
    ]))
    story.append(sched_tbl)
    story.append(Spacer(1, 10))

    verify_box = Table(
        [[
            Paragraph(
                f"<b>Manifest Verification Portal:</b> <a href='{verify_url}' color='#0284C7'><u>{bundle_id}</u></a><br/>"
                f"<font size=6.8 color='#475569'>SHA-256: {manifest_sha[:24]}... · Key: {SIGNING_KEY_ID} · Snapshot: {as_of_iso}</font>",
                txt,
            ),
            qr_drawing,
        ]],
        colWidths=[488, 52],
    )
    verify_box.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), SUCCESS_BG if sealed else BG_LIGHT),
        ("BOX", (0, 0), (-1, -1), 0.6, BORDER),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("PADDING", (0, 0), (-1, -1), 6),
    ]))
    story.append(KeepTogether([verify_box]))

    watermark = None if sealed else "SANDBOX PREVIEW"
    footer_line = f"bundle={bundle_id} | kid={SIGNING_KEY_ID} | sha256={manifest_sha[:16]}..."

    doc.build(
        story,
        onFirstPage=lambda c, d: draw_canvas_chrome(c, d, watermark, footer_line),
        onLaterPages=lambda c, d: draw_canvas_chrome(c, d, watermark, footer_line),
    )
    buffer.seek(0)

    slug = payload.insured_name.replace(" ", "_")
    return StreamingResponse(
        buffer,
        media_type="application/pdf",
        headers={"Content-Disposition": f"attachment; filename=RecallLogic_Submission_Packet_{slug}.pdf"},
    )


# ==============================================================================
# 3. INDIVIDUAL FLEET LOSS-CONTROL CERTIFICATE REPORT
# ==============================================================================
@router.get("/compliance-report/{fleet_id}/pdf")
async def generate_fleet_compliance_pdf(
    fleet_id: str,
    broker_name: str = "Apex Risk Brokers",
    include_manifest: bool = Query(default=False, description="Return JSON proof bundle instead of PDF"),
):
    raw_id = fleet_id.strip()
    if "dennis" in raw_id.lower():
        fleet_name = "Dennis Enterprise Fleet"
    elif raw_id.startswith("Fleet #"):
        fleet_name = raw_id.replace("Fleet #", "").strip()
    else:
        fleet_name = raw_id

    now_utc = datetime.now(timezone.utc)
    date_stamp = now_utc.strftime("%Y-%m-%d")
    time_stamp_utc = now_utc.strftime("%Y-%m-%d %H:%M:%S UTC")

    data_source = "ILLUSTRATIVE_FALLBACK_NON_NHTSA"
    roster_vehicles = [
        {
            "unit": "UNIT-101",
            "vin": "1FUJGLDR5MLKE1234",
            "details": "2023 Freightliner Cascadia",
            "campaign": "DEMO-PENDING-NHTSA",
            "component": "Awaiting live NHTSA VIN-to-campaign match",
            "logistics": "Connect Fleetio WO + Telematics for custody proof",
            "status": "UNVERIFIED",
            "custody_links": "1/4",
        },
        {
            "unit": "UNIT-204",
            "vin": "1FT8W1Y85PKA54321",
            "details": "2022 Ford Transit Van",
            "campaign": "DEMO-PENDING-NHTSA",
            "component": "Awaiting live NHTSA VIN-to-campaign match",
            "logistics": "Connect Fleetio WO + Telematics for custody proof",
            "status": "SCHEDULED",
            "custody_links": "2/4",
        },
    ]

    active_unresolved = 0
    in_progress = 1
    cleared_recalls = 0
    monitored_recalls = 0

    if SUPABASE_URL and SUPABASE_KEY:
        try:
            resp = requests.get(
                f"{SUPABASE_URL}/rest/v1/monitored_vehicles?select=*&or=(fleet_id.eq.{fleet_id},terminal.ilike.*{fleet_name}*)",
                headers=get_headers(),
                timeout=3,
            )
            if resp.status_code == 200 and len(resp.json()) > 0:
                live_items = resp.json()
                data_source = "SUPABASE_LIVE_LEDGER"
                roster_vehicles = [
                    {
                        "unit": v.get("unit_number") or v.get("id", "UNIT"),
                        "vin": v.get("vin", "UNKNOWN"),
                        "details": v.get("vehicle_description") or "Commercial Power Unit",
                        "campaign": v.get("campaign_number") or "NONE",
                        "component": v.get("defect_summary") or "No open campaign recorded",
                        "logistics": v.get("work_order_ref") or "Pending closeout link",
                        "status": v.get("compliance_status") or "OPEN",
                        "custody_links": v.get("custody_completeness") or "2/4",
                    }
                    for v in live_items
                ]
                active_unresolved = sum(1 for v in roster_vehicles if v["status"] == "OPEN")
                in_progress = sum(1 for v in roster_vehicles if v["status"] == "SCHEDULED")
                cleared_recalls = sum(1 for v in roster_vehicles if v["status"] == "CLEARED")
        except Exception as exc:
            print(f"Supabase connection notice: using fallback sample records: {exc}")

    total_vehicles = len(roster_vehicles)
    is_sealed = data_source == "SUPABASE_LIVE_LEDGER" and active_unresolved == 0
    resolution_rate = round(((total_vehicles - active_unresolved) / total_vehicles) * 100, 1) if total_vehicles else 0.0

    manifest_payload = {
        "fleet_id": fleet_id,
        "fleet_name": fleet_name,
        "broker_name": broker_name,
        "as_of_utc": now_utc.isoformat(),
        "data_source": data_source,
        "sealed": is_sealed,
        "kid": SIGNING_KEY_ID,
        "artifact_count": len(roster_vehicles),
        "vehicles": roster_vehicles,
    }
    manifest_sha = canonical_sha256(manifest_payload)
    audit_ref = f"CERT-{now_utc.year}-RL-{manifest_sha[:6].upper()}"
    evidence_url = f"{VERIFY_BASE_URL}?manifest={manifest_sha[:24]}&mode={'sealed' if is_sealed else 'preview'}"

    if include_manifest:
        return {
            "audit_ref": audit_ref,
            "manifest_sha256": f"sha256:{manifest_sha}",
            "manifest": manifest_payload,
        }

    qr_drawing = build_qr_drawing(evidence_url, dim=48)

    buffer = io.BytesIO()
    doc = SimpleDocTemplate(
        buffer,
        pagesize=letter,
        rightMargin=36,
        leftMargin=36,
        topMargin=28,
        bottomMargin=34,
    )
    story = []
    styles = getSampleStyleSheet()

    PRIMARY = colors.HexColor("#0B132B")
    SLATE = colors.HexColor("#1E293B")
    TEXT_MUTED = colors.HexColor("#475569")
    BORDER_LIGHT = colors.HexColor("#CBD5E1")
    BG_LIGHT = colors.HexColor("#F8FAFC")
    ACCENT_CYAN = colors.HexColor("#0284C7")
    SUCCESS = colors.HexColor("#059669")
    SUCCESS_BG = colors.HexColor("#ECFDF5")
    AMBER_BG = colors.HexColor("#FFFBEB")
    WARNING = colors.HexColor("#DC2626")

    heading_sec = ParagraphStyle("HeadingSec", parent=styles["Normal"], fontName="Helvetica-Bold", fontSize=9.5, textColor=PRIMARY, leading=13)
    meta_label = ParagraphStyle("MetaLabel", parent=styles["Normal"], fontName="Helvetica-Bold", fontSize=7.5, textColor=TEXT_MUTED, leading=10)
    meta_val = ParagraphStyle("MetaVal", parent=styles["Normal"], fontName="Helvetica-Bold", fontSize=8, textColor=PRIMARY, leading=11)
    body_txt = ParagraphStyle("BodyTxt", parent=styles["Normal"], fontName="Helvetica", fontSize=7.5, textColor=SLATE, leading=10)
    badge_txt = ParagraphStyle("BadgeTxt", parent=styles["Normal"], fontName="Helvetica-Bold", fontSize=8.5, textColor=SUCCESS if is_sealed else colors.HexColor("#B45309"), alignment=1, leading=12)
    warranty_txt = ParagraphStyle("WarrantyTxt", parent=styles["Normal"], fontName="Helvetica", fontSize=6.8, textColor=TEXT_MUTED, leading=9.2)
    sig_txt = ParagraphStyle("SigTxt", parent=styles["Normal"], fontName="Helvetica", fontSize=6.5, textColor=SLATE, leading=8.5)

    logo_path = os.path.join(os.path.dirname(__file__), "..", "assets", "recall-logo.png")
    if os.path.exists(logo_path):
        brand_cell = Image(logo_path, width=145, height=38)
    else:
        brand_cell = Paragraph(
            "<b><font size=12 color='#0284C7'>RECALLLOGIC™</font></b><br/>"
            "<font size=7 color='#64748B'>CONTINUOUS RISK DEFENSE PLATFORM</font>",
            meta_val,
        )

    header_meta = Paragraph(
        f"<b><font size=11 color='#0B132B'>LOSS-CONTROL COMPLIANCE CERTIFICATE</font></b><br/>"
        f"<font size=7.5 color='#64748B'>Audit Reference: <b>{audit_ref}</b> • Issued: <b>{date_stamp}</b></font><br/>"
        f"<font size=7 color='#64748B'>Ledger Verification: <a href='{evidence_url}' color='#0284C7'><b><u>recalllogic.ai/audit/verify</u></b></a></font>",
        ParagraphStyle("HeaderMeta", parent=styles["Normal"], alignment=2, leading=11),
    )

    header_table = Table([[brand_cell, header_meta]], colWidths=[190, 350])
    header_table.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
    ]))
    story.append(header_table)
    story.append(HRFlowable(width="100%", thickness=1.5, color=ACCENT_CYAN, spaceBefore=3, spaceAfter=7))

    banner_headline = (
        "CUSTODY-VERIFIED LOSS-CONTROL RECORD (SUBJECT TO CARRIER RATE APPROVAL)"
        if is_sealed
        else "UNSEALED / ILLUSTRATIVE PREVIEW — LIVE VIN & WORK-ORDER ATTESTATION REQUIRED"
    )
    status_content = Paragraph(
        f"<b>{banner_headline}</b><br/>"
        f"<font size=7.5 color='#475569'>Source: <b>{data_source}</b> • Snapshot UTC: <b>{time_stamp_utc}</b> • Cleared: <b>{cleared_recalls}</b></font>",
        badge_txt,
    )
    status_table = Table([[status_content]], colWidths=[540])
    status_table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), SUCCESS_BG if is_sealed else AMBER_BG),
        ("BOX", (0, 0), (-1, -1), 1, colors.HexColor("#10B981") if is_sealed else colors.HexColor("#F59E0B")),
        ("PADDING", (0, 0), (-1, -1), 5),
        ("ALIGN", (0, 0), (-1, -1), "CENTER"),
    ]))
    story.append(status_table)
    story.append(Spacer(1, 7))

    meta_matrix = [
        [
            Paragraph("INSURED COMMERCIAL ENTITY:", meta_label),
            Paragraph(fleet_name, meta_val),
            Paragraph("BROKER OF RECORD:", meta_label),
            Paragraph(broker_name, meta_val),
        ],
        [
            Paragraph("DATA PROVENANCE:", meta_label),
            Paragraph(data_source, meta_val),
            Paragraph("MONITORED POWER UNITS:", meta_label),
            Paragraph(f"{total_vehicles} Active Power Units", meta_val),
        ],
        [
            Paragraph("INTEGRATION ECOSYSTEM:", meta_label),
            Paragraph("Fleetio 2-Way API • Telematics", meta_val),
            Paragraph("NHTSA REGISTRY SCOPE:", meta_label),
            Paragraph(f"{monitored_recalls:,} Live Matched" if monitored_recalls else "Pending Live Sync", meta_val),
        ],
    ]
    meta_table = Table(meta_matrix, colWidths=[130, 140, 130, 140])
    meta_table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), BG_LIGHT),
        ("GRID", (0, 0), (-1, -1), 0.5, BORDER_LIGHT),
        ("PADDING", (0, 0), (-1, -1), 4),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
    ]))
    story.append(meta_table)
    story.append(Spacer(1, 9))

    story.append(Paragraph("Executive Actuarial Risk Scorecard", heading_sec))
    story.append(Spacer(1, 4))

    kpi_matrix = [
        ["Fleet Loss Control Rating", "Open Critical Items", "Remediations In-Progress", "Modeled Severity Note"],
        [f"{resolution_rate}%", f"{active_unresolved} Open", f"{in_progress} Unit (Queued)", "See Attestation Scope"],
    ]
    kpi_table = Table(kpi_matrix, colWidths=[135, 135, 135, 135])
    kpi_table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), PRIMARY),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, 0), 7.5),
        ("ALIGN", (0, 0), (-1, -1), "CENTER"),
        ("BACKGROUND", (0, 1), (-1, 1), BG_LIGHT),
        ("FONTNAME", (0, 1), (-1, 1), "Helvetica-Bold"),
        ("FONTSIZE", (0, 1), (-1, 1), 11),
        ("TEXTCOLOR", (0, 1), (0, 1), SUCCESS if is_sealed else colors.HexColor("#B45309")),
        ("TEXTCOLOR", (1, 1), (1, 1), SUCCESS if active_unresolved == 0 else WARNING),
        ("TEXTCOLOR", (2, 1), (2, 1), ACCENT_CYAN),
        ("TEXTCOLOR", (3, 1), (3, 1), TEXT_MUTED),
        ("GRID", (0, 0), (-1, -1), 0.5, BORDER_LIGHT),
        ("PADDING", (0, 0), (-1, -1), 4.5),
    ]))
    story.append(kpi_table)
    story.append(Spacer(1, 9))

    story.append(Paragraph("Audited Power Unit Compliance Ledger (Custody & Provenance)", heading_sec))
    story.append(Spacer(1, 4))

    ledger_data = [[
        Paragraph("<b>UNIT / VIN</b>", body_txt),
        Paragraph("<b>POWER UNIT MAKE / MODEL</b>", body_txt),
        Paragraph("<b>CAMPAIGN &amp; DEFECT</b>", body_txt),
        Paragraph("<b>REMEDY / CUSTODY</b>", body_txt),
        Paragraph("<b>CHAIN / STATUS</b>", body_txt),
    ]]

    for item in roster_vehicles:
        status_color = "#047857" if item["status"] == "CLEARED" else "#B45309"
        unit_cell = Paragraph(f"<b>{item['unit']}</b><br/><font color='#64748B'>{item['vin']}</font>", body_txt)
        model_cell = Paragraph(f"<b>{item['details']}</b>", body_txt)
        recall_cell = Paragraph(f"<font color='#0F172A'><b>{item['campaign']}</b></font><br/>{item['component']}", body_txt)
        logistics_cell = Paragraph(item["logistics"], body_txt)
        status_cell = Paragraph(f"<font color='{status_color}'><b>{item['custody_links']} • {item['status']}</b></font>", body_txt)
        ledger_data.append([unit_cell, model_cell, recall_cell, logistics_cell, status_cell])

    ledger_table = Table(ledger_data, colWidths=[100, 110, 130, 120, 80])
    ledger_table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1E293B")),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#E2E8F0")),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, BG_LIGHT]),
        ("PADDING", (0, 0), (-1, -1), 4),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("ALIGN", (4, 0), (4, -1), "CENTER"),
    ]))
    story.append(ledger_table)
    story.append(Spacer(1, 8))

    warranty_clause = Paragraph(
        "<b>UNDERWRITER CUSTODY ATTESTATION &amp; SCOPE:</b><br/>"
        "This export summarizes recall and work-order provenance available at the snapshot timestamp. It does not constitute "
        "binding coverage, legal advice, or guaranteed rate credits; underwriting eligibility, severity modeling, and "
        "subrogation rights remain solely with the issuing carrier and applicable policy terms.",
        warranty_txt,
    )

    qr_label = Paragraph(
        "<b>MANIFEST DIGEST</b><br/>"
        "<font color='#0284C7'><b>Verify via JSON Bundle</b></font><br/>"
        f"SHA-256: {manifest_sha[:16]}...<br/>"
        f"Key ID: {SIGNING_KEY_ID}",
        sig_txt,
    )

    verification_subtable = Table([[qr_drawing, qr_label]], colWidths=[52, 134])
    verification_subtable.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("PADDING", (0, 0), (-1, -1), 1),
    ]))

    cert_box = Table([[warranty_clause, verification_subtable]], colWidths=[348, 192])
    cert_box.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#F1F5F9")),
        ("BOX", (0, 0), (-1, -1), 0.5, BORDER_LIGHT),
        ("PADDING", (0, 0), (-1, -1), 5),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
    ]))
    story.append(KeepTogether([cert_box]))

    watermark = None if is_sealed else "SANDBOX PREVIEW"
    footer_line = f"kid={SIGNING_KEY_ID} | sha256={manifest_sha[:16]}... | artifacts={len(roster_vehicles)}"

    doc.build(
        story,
        onFirstPage=lambda c, d: draw_canvas_chrome(c, d, watermark, footer_line),
        onLaterPages=lambda c, d: draw_canvas_chrome(c, d, watermark, footer_line),
    )
    buffer.seek(0)

    file_slug = fleet_name.replace(" ", "_")
    return StreamingResponse(
        buffer,
        media_type="application/pdf",
        headers={"Content-Disposition": f"attachment; filename=RecallLogic_Loss_Control_Certificate_{file_slug}.pdf"},
    )