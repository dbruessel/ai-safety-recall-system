import io
import os
import json
import hashlib
import requests
from datetime import datetime, timezone
from typing import List, Optional
from fastapi import APIRouter, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from reportlab.lib.pagesizes import letter
from reportlab.lib import colors
from reportlab.pdfgen import canvas
from reportlab.platypus import (
    SimpleDocTemplate,
    Paragraph,
    Spacer,
    Table,
    TableStyle,
    HRFlowable,
    Image,
    KeepTogether,
)
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.graphics.shapes import Drawing
from reportlab.graphics.barcode.qr import QrCodeWidget

router = APIRouter(prefix="/api/broker", tags=["Broker Reports"])

SUPABASE_URL = os.getenv("SUPABASE_URL", "").rstrip("/")
SUPABASE_KEY = (
    os.getenv("SUPABASE_SERVICE_ROLE_KEY")
    or os.getenv("SUPABASE_SERVICE_KEY")
    or os.getenv("SUPABASE_KEY", "")
)
SIGNING_KEY_ID = os.getenv("RECALLLOGIC_SIGNING_KID", "rl-cert-2027-01")


def get_headers():
    return {
        "apikey": SUPABASE_KEY,
        "Authorization": f"Bearer {SUPABASE_KEY}",
        "Content-Type": "application/json",
    }


def canonical_sha256(payload: dict) -> str:
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(canonical).hexdigest()


def draw_canvas_chrome(canvas_obj: canvas.Canvas, doc, watermark_text: Optional[str], footer_line: str):
    canvas_obj.saveState()
    width, height = letter

    # Subtle, low-opacity header/corner preview stamp (never cuts across ledger rows)
    if watermark_text:
        canvas_obj.setFont("Helvetica-Bold", 8)
        canvas_obj.setFillColor(colors.HexColor("#B91C1C"))
        canvas_obj.setFillAlpha(0.85)
        canvas_obj.drawRightString(width - 36, height - 16, watermark_text)

        canvas_obj.setFont("Helvetica-Bold", 44)
        canvas_obj.setFillColor(colors.HexColor("#94A3B8"))
        canvas_obj.setFillAlpha(0.07)
        canvas_obj.translate(width / 2, height / 2)
        canvas_obj.rotate(32)
        canvas_obj.drawCentredString(0, 0, watermark_text)
        canvas_obj.restoreState()
        canvas_obj.saveState()

    # Crisp bottom page/manifest line
    canvas_obj.setFont("Helvetica", 6.5)
    canvas_obj.setFillColor(colors.HexColor("#64748B"))
    canvas_obj.drawString(36, 14, footer_line)
    canvas_obj.drawRightString(width - 36, 14, f"Page {doc.page}")
    canvas_obj.restoreState()


# Data Models for Multi-Fleet Portfolio Request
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
    total_cleared = sum(f.cleared_recalls for f in fleets)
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

    title_style = ParagraphStyle("TitleStyle", parent=styles["Normal"], fontName="Helvetica-Bold", fontSize=12, textColor=PRIMARY, alignment=2, leading=15)
    heading_style = ParagraphStyle("HeadingStyle", parent=styles["Normal"], fontName="Helvetica-Bold", fontSize=10, textColor=PRIMARY, leading=14)
    cell_bold = ParagraphStyle("CellBold", parent=styles["Normal"], fontName="Helvetica-Bold", fontSize=8, textColor=PRIMARY, leading=11)

    logo_path = os.path.join(os.path.dirname(__file__), "..", "assets", "recall-logo.png")
    if os.path.exists(logo_path):
        logo_img = Image(logo_path, width=150, height=40)
    else:
        logo_img = Paragraph("<b>RECALLLOGIC™</b><br/><font size=7 color='#64748B'>Continuous Risk Defense</font>", cell_bold)

    header_text = Paragraph(
        "<b>PORTFOLIO UNDERWRITER AUDIT REPORT</b><br/>"
        f"<font size=8 color='#64748B'>Book-of-Business Loss Control • <b>{broker_name}</b> • As of {as_of_iso}</font>",
        title_style,
    )

    header_table = Table([[logo_img, header_text]], colWidths=[200, 340])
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
# 2. INDIVIDUAL FLEET LOSS-CONTROL CERTIFICATE REPORT (WITH MANIFEST DIGEST)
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

    total_vehicles = len(roster_vehicles)
    active_unresolved = 0
    in_progress = 1
    cleared_recalls = 0
    monitored_recalls = 0

    if SUPABASE_URL and SUPABASE_KEY:
        try:
            headers = get_headers()
            veh_resp = requests.get(
                f"{SUPABASE_URL}/rest/v1/monitored_vehicles?select=*&or=(fleet_id.eq.{fleet_id},terminal.ilike.*{fleet_name}*)",
                headers=headers,
                timeout=3,
            )
            if veh_resp.status_code == 200 and len(veh_resp.json()) > 0:
                live_items = veh_resp.json()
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
                total_vehicles = len(roster_vehicles)
                active_unresolved = sum(1 for v in roster_vehicles if v["status"] == "OPEN")
                in_progress = sum(1 for v in roster_vehicles if v["status"] == "SCHEDULED")
                cleared_recalls = sum(1 for v in roster_vehicles if v["status"] == "CLEARED")
        except Exception as e:
            print(f"Supabase connection notice: using fallback sample records: {e}")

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
    evidence_url = f"https://recalllogic.ai/audit/evidence-locker?manifest={manifest_sha[:24]}"

    if include_manifest:
        return {
            "audit_ref": audit_ref,
            "manifest_sha256": f"sha256:{manifest_sha}",
            "manifest": manifest_payload,
        }

    qr_widget = QrCodeWidget(evidence_url)
    bounds = qr_widget.getBounds()
    qr_w = bounds[2] - bounds[0]
    qr_h = bounds[3] - bounds[1]
    qr_dim = 48
    qr_drawing = Drawing(qr_dim, qr_dim, transform=[qr_dim / qr_w, 0, 0, qr_dim / qr_h, 0, 0])
    qr_drawing.add(qr_widget)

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
        f"<font size=7 color='#64748B'>Ledger Verification: <a href='{evidence_url}' color='#0284C7'><b><u>recalllogic.ai/audit/evidence-locker</u></b></a></font>",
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