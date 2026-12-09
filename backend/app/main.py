import asyncio
from contextlib import asynccontextmanager
import logging
import os
from typing import List, Optional
from urllib.parse import quote
from dotenv import load_dotenv

load_dotenv()

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
import resend
import stripe

from app.config import init_vertex, get_settings
from app.services.pdf_report import router as pdf_router

from app.routers import (
    audit_router,
    metrics,
    batches,
    vins,
    upload,
    recalls,
    webhook_router,
    dashboard_router,
    sandbox,
    stripe_router,
    telematics_router,
    fleetio_sync,
    broker_import,
)

logger = logging.getLogger("uvicorn.error")

init_vertex()

resend.api_key = os.getenv("RESEND_API_KEY")
stripe.api_key = os.getenv("STRIPE_SECRET_KEY")


async def continuous_risk_defense_loop():
    await asyncio.sleep(45)

    while True:
        try:
            logger.info("🛡️ [RECALLLOGIC ENGINE] Initiating scheduled automated fleet safety audit...")

            if os.getenv("FLEETIO_API_KEY") and os.getenv("FLEETIO_ACCOUNT_TOKEN"):
                from app.routers.fleetio_sync import run_fleetio_sync_task
                await asyncio.to_thread(run_fleetio_sync_task)

            logger.info("🛡️ [RECALLLOGIC ENGINE] Scheduled fleet safety audit completed successfully.")
        except Exception as e:
            logger.error(f"⚠️ Scheduled sync error in continuous_risk_defense_loop: {e}", exc_info=True)

        await asyncio.sleep(21600)


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("🚀 Starting RECALLLOGIC Enterprise Loss Control System...")
    audit_task = asyncio.create_task(continuous_risk_defense_loop())
    yield
    logger.info("🛑 Shutting down background tasks...")
    audit_task.cancel()
    try:
        await audit_task
    except asyncio.CancelledError:
        pass


class RecallItem(BaseModel):
    unit_number: Optional[str] = "UNASSIGNED"
    vin: str
    campaign_number: str
    component: str
    summary: str


class AlertDigestRequest(BaseModel):
    email: str
    userTier: Optional[str] = "standard"
    recalls: List[RecallItem]


class BrokerInvitePayload(BaseModel):
    recipient_email: str
    recipient_name: Optional[str] = "Fleet Safety Director"
    fleet_name: str
    broker_name: Optional[str] = "Apex Risk Brokers"
    carrier_goal: Optional[str] = "Travelers Commercial Auto (15% Credit Defense)"
    integration_provider: Optional[str] = "Fleetio"


def create_app() -> FastAPI:
    settings = get_settings()

    app = FastAPI(
        title="RECALLLOGIC — Continuous Risk Defense Platform",
        description="Enterprise Loss Control System",
        version="2026.4.2",
        lifespan=lifespan
    )

    origins = [
        "https://recalllogic.ai",
        "https://www.recalllogic.ai",
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ]

    if hasattr(settings, "frontend_origin") and settings.frontend_origin:
        origins.append(settings.frontend_origin)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.include_router(metrics.router, prefix="/api")
    app.include_router(batches.router, prefix="/api")
    app.include_router(vins.router, prefix="/api")
    app.include_router(upload.router, prefix="/api")
    app.include_router(recalls.router, prefix="/api")
    app.include_router(webhook_router.router, prefix="/api")
    app.include_router(dashboard_router.router, prefix="/api")
    app.include_router(sandbox.router, prefix="/api")
    app.include_router(telematics_router.router, prefix="/api")
    app.include_router(stripe_router.router)
    app.include_router(pdf_router)
    app.include_router(audit_router.router)
    app.include_router(fleetio_sync.router)
    app.include_router(broker_import.router)

    @app.post("/api/broker/invite-client")
    async def send_broker_client_invite(payload: BrokerInvitePayload):
        encoded_fleet = quote(payload.fleet_name)
        encoded_broker = quote(payload.broker_name or "Apex Risk Brokers")
        provider_name = (payload.integration_provider or "Fleetio").strip()
        provider_slug = provider_name.lower()

        onboarding_link = (
            f"https://recalllogic.ai/signup?broker=apex-risk&fleet={encoded_fleet}&broker_name={encoded_broker}&provider={provider_slug}"
        )

        html_content = f"""
        <!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">
        <html xmlns="http://www.w3.org/1999/xhtml">
        <head>
          <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1.0" />
          <title>Loss-Control Audit Authorization</title>
        </head>
        <body style="margin: 0; padding: 0; background-color: #060911; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
          <table border="0" cellpadding="0" cellspacing="0" width="100%" style="background-color: #060911; padding: 30px 15px;">
            <tr>
              <td align="center">
                <table border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width: 600px; background-color: #0C1220; border: 1px solid #1e293b; border-radius: 12px; overflow: hidden; box-shadow: 0 10px 25px rgba(0,0,0,0.5);">
                  <tr>
                    <td style="padding: 24px 32px; background-color: #070B14; border-bottom: 1px solid #1e293b;">
                      <table border="0" cellpadding="0" cellspacing="0" width="100%">
                        <tr>
                          <td>
                            <div style="font-size: 15px; font-weight: 900; letter-spacing: 0.12em; color: #38bdf8; font-family: monospace;">
                              RECALLLOGIC
                            </div>
                            <div style="font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: #94a3b8; margin-top: 3px;">
                              Continuous Risk Defense Platform &bull; Enterprise Loss Control System
                            </div>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>
                  <tr>
                    <td style="padding: 32px;">
                      <table border="0" cellpadding="0" cellspacing="0" style="margin-bottom: 20px;">
                        <tr>
                          <td style="background-color: #082f49; border: 1px solid #0284c7; padding: 5px 12px; border-radius: 9999px;">
                            <span style="color: #38bdf8; font-size: 11px; font-weight: 800; letter-spacing: 0.05em; text-transform: uppercase; font-family: monospace;">
                              🛡️ Pre-Renewal Underwriter Audit
                            </span>
                          </td>
                        </tr>
                      </table>
                      <h1 style="color: #ffffff; font-size: 20px; font-weight: 700; line-height: 1.4; margin: 0 0 16px 0;">
                        Loss-Control Audit Request for {payload.fleet_name}
                      </h1>
                      <p style="color: #cbd5e1; font-size: 14px; line-height: 1.6; margin: 0 0 16px 0;">
                        Hi {payload.recipient_name},
                      </p>
                      <p style="color: #94a3b8; font-size: 14px; line-height: 1.6; margin: 0 0 24px 0;">
                        <strong style="color: #ffffff;">{payload.broker_name}</strong> has provisioned an Underwriter Loss-Control Audit for your power units in direct support of your <strong style="color: #38bdf8;">{payload.carrier_goal}</strong> objective.
                      </p>
                      <table border="0" cellpadding="0" cellspacing="0" width="100%" style="background-color: #070B14; border: 1px solid #1e293b; border-radius: 8px; margin-bottom: 24px;">
                        <tr>
                          <td style="padding: 16px 20px;">
                            <table border="0" cellpadding="0" cellspacing="0" width="100%">
                              <tr>
                                <td style="padding: 6px 0; color: #64748b; font-size: 12px; font-family: monospace; text-transform: uppercase; width: 40%;">Requesting Broker:</td>
                                <td style="padding: 6px 0; color: #f1f5f9; font-size: 12px; font-weight: bold; font-family: monospace;">{payload.broker_name}</td>
                              </tr>
                              <tr>
                                <td style="padding: 6px 0; color: #64748b; font-size: 12px; font-family: monospace; text-transform: uppercase;">Target Fleet:</td>
                                <td style="padding: 6px 0; color: #f1f5f9; font-size: 12px; font-weight: bold; font-family: monospace;">{payload.fleet_name}</td>
                              </tr>
                              <tr>
                                <td style="padding: 6px 0; color: #64748b; font-size: 12px; font-family: monospace; text-transform: uppercase;">Renewal Goal:</td>
                                <td style="padding: 6px 0; color: #34d399; font-size: 12px; font-weight: bold; font-family: monospace;">15% Premium Credit Defense</td>
                              </tr>
                              <tr>
                                <td style="padding: 6px 0; color: #64748b; font-size: 12px; font-family: monospace; text-transform: uppercase;">Legal Exposure:</td>
                                <td style="padding: 6px 0; color: #f87171; font-size: 12px; font-weight: bold; font-family: monospace;">$250k+ Punitive Liability Defense</td>
                              </tr>
                            </table>
                          </td>
                        </tr>
                      </table>
                      <p style="color: #94a3b8; font-size: 13px; line-height: 1.6; margin: 0 0 28px 0;">
                        Operating commercial power units with unaddressed NHTSA safety defects creates uninsurable gross-negligence exposure in accident litigation and prevents carriers from applying maximum renewal credits.
                      </p>
                      <table border="0" cellpadding="0" cellspacing="0" width="100%" style="margin: 28px 0;">
                        <tr>
                          <td align="center">
                            <table border="0" cellpadding="0" cellspacing="0">
                              <tr>
                                <td align="center" style="border-radius: 8px; background-color: #06B6D4;">
                                  <a href="{onboarding_link}" target="_blank" style="display: inline-block; padding: 14px 28px; font-size: 14px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-weight: 800; color: #020617; text-decoration: none; border-radius: 8px; letter-spacing: 0.02em;">
                                    Authorize Read-Only {provider_name} Access (60s) &rarr;
                                  </a>
                                </td>
                              </tr>
                            </table>
                          </td>
                        </tr>
                      </table>
                      <table border="0" cellpadding="0" cellspacing="0" width="100%" style="border-top: 1px solid #1e293b; margin-top: 24px; padding-top: 16px;">
                        <tr>
                          <td style="color: #64748b; font-size: 11px; line-height: 1.5;">
                            🔒 <strong>Enterprise Security:</strong> Read-only access is restricted to VIN inventory and maintenance/inspection status. Zero credit card or software installation required.
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>
                  <tr>
                    <td style="background-color: #070B14; border-top: 1px solid #1e293b; padding: 18px 32px; text-align: center;">
                      <p style="margin: 0; color: #475569; font-size: 11px; font-family: monospace;">
                        RECALLLOGIC Continuous Risk Defense Platform &bull; Enterprise Loss Control System<br/>
                        Automated NHTSA Compliance &bull; Telematics &amp; Work Order Sync &bull; Underwriter Evidence Locker
                      </p>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>
        </body>
        </html>
        """

        try:
            sender_email = os.getenv(
                "BROKER_FROM_EMAIL",
                f"{payload.broker_name} Loss Control <dennis@recalllogic.ai>"
            )
            reply_to_address = os.getenv("RESEND_REPLY_TO", "dennis@recalllogic.ai")

            email_res = resend.Emails.send({
                "from": sender_email,
                "to": [payload.recipient_email],
                "reply_to": reply_to_address,
                "subject": f"Action Required: Authorize {provider_name} Access for {payload.fleet_name}",
                "html": html_content,
            })
            logger.info(f"Broker invite successfully sent to {payload.recipient_email}: {email_res}")
            return {"status": "success", "data": email_res}
        except Exception as e:
            logger.error(f"Failed to dispatch broker client invite to {payload.recipient_email}: {str(e)}")
            raise HTTPException(status_code=500, detail=str(e))

    @app.post("/api/alerts/send-digest")
    async def send_recall_digest(payload: AlertDigestRequest):
        if not payload.recalls:
            return {"status": "skipped", "message": "No actionable recalls to report."}

        recall_rows = ""
        for r in payload.recalls:
            recall_rows += f"""
            <div style="background-color: #070B14; border: 1px solid #1e293b; padding: 14px 16px; border-radius: 8px; margin-bottom: 12px;">
              <div style="color: #ffffff; font-weight: 700; font-size: 13px; font-family: monospace;">
                Unit: {r.unit_number} &bull; VIN: {r.vin}
              </div>
              <div style="color: #ef4444; font-weight: 700; font-size: 12px; margin-top: 4px; font-family: monospace;">
                Campaign #{r.campaign_number} &mdash; {r.component}
              </div>
              <p style="color: #94a3b8; font-size: 12px; line-height: 1.5; margin: 8px 0 0 0;">
                {r.summary}
              </p>
            </div>
            """

        upgrade_banner = ""
        if payload.userTier == "standard":
            upgrade_banner = """
            <table border="0" cellpadding="0" cellspacing="0" width="100%" style="border-top: 1px solid #1e293b; margin-top: 24px; padding-top: 18px;">
              <tr>
                <td style="color: #94a3b8; font-size: 12px; line-height: 1.6;">
                  ⚡ <strong style="color: #ffffff;">Need a Certified Underwriter Evidence Locker for your broker?</strong><br/>
                  <a href="https://recalllogic.ai" style="color: #38bdf8; text-decoration: underline; font-weight: bold;">Upgrade to Growth ($495/mo)</a> to generate instant PDF risk packets and live underwriter access tokens.
                </td>
              </tr>
            </table>
            """

        html_content = f"""
        <!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">
        <html xmlns="http://www.w3.org/1999/xhtml">
        <head>
          <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1.0" />
          <title>RecallLogic Critical Safety Defect Notice</title>
        </head>
        <body style="margin: 0; padding: 0; background-color: #060911; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
          <table border="0" cellpadding="0" cellspacing="0" width="100%" style="background-color: #060911; padding: 30px 15px;">
            <tr>
              <td align="center">
                <table border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width: 600px; background-color: #0C1220; border: 1px solid #1e293b; border-radius: 12px; overflow: hidden; box-shadow: 0 10px 25px rgba(0,0,0,0.5);">
                  <tr>
                    <td style="padding: 24px 32px; background-color: #070B14; border-bottom: 1px solid #1e293b;">
                      <table border="0" cellpadding="0" cellspacing="0" width="100%">
                        <tr>
                          <td>
                            <div style="font-size: 15px; font-weight: 900; letter-spacing: 0.12em; color: #38bdf8; font-family: monospace;">
                              RECALLLOGIC
                            </div>
                            <div style="font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: #94a3b8; margin-top: 3px;">
                              Continuous Risk Defense Platform &bull; Enterprise Loss Control System
                            </div>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>
                  <tr>
                    <td style="padding: 32px;">
                      <table border="0" cellpadding="0" cellspacing="0" style="margin-bottom: 16px;">
                        <tr>
                          <td style="background-color: #450a0a; border: 1px solid #b91c1c; padding: 5px 12px; border-radius: 9999px;">
                            <span style="color: #f87171; font-size: 11px; font-weight: 800; letter-spacing: 0.05em; text-transform: uppercase; font-family: monospace;">
                              🚨 Safety Critical Alert
                            </span>
                          </td>
                        </tr>
                      </table>
                      <h1 style="color: #ffffff; font-size: 20px; font-weight: 700; margin: 0 0 12px 0;">
                        Critical Safety Defect Notice
                      </h1>
                      <p style="color: #94a3b8; font-size: 14px; line-height: 1.6; margin: 0 0 24px 0;">
                        Our continuous NHTSA synchronization identified active, safety-critical recall campaigns requiring immediate shop remediation across your registered power units:
                      </p>
                      <div style="margin: 20px 0;">
                        {recall_rows}
                      </div>
                      <table border="0" cellpadding="0" cellspacing="0" width="100%" style="margin: 28px 0;">
                        <tr>
                          <td align="center">
                            <table border="0" cellpadding="0" cellspacing="0">
                              <tr>
                                <td align="center" style="border-radius: 8px; background-color: #06B6D4;">
                                  <a href="https://recalllogic.ai" target="_blank" style="display: inline-block; padding: 14px 28px; font-size: 14px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-weight: 800; color: #020617; text-decoration: none; border-radius: 8px;">
                                    Open Operations Workspace &rarr;
                                  </a>
                                </td>
                              </tr>
                            </table>
                          </td>
                        </tr>
                      </table>
                      {upgrade_banner}
                    </td>
                  </tr>
                  <tr>
                    <td style="background-color: #070B14; border-top: 1px solid #1e293b; padding: 18px 32px; text-align: center;">
                      <p style="margin: 0; color: #475569; font-size: 11px; font-family: monospace;">
                        RECALLLOGIC Continuous Risk Defense Platform &bull; Enterprise Loss Control System<br/>
                        Automated NHTSA Compliance &bull; Work Order Sync &bull; Underwriter Evidence Locker
                      </p>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>
        </body>
        </html>
        """

        try:
            sender_email = os.getenv(
                "RESEND_FROM_EMAIL",
                "RecallLogic Continuous Risk Defense <dennis@recalllogic.ai>"
            )
            reply_to_address = os.getenv("RESEND_REPLY_TO", "dennis@recalllogic.ai")

            params = {
                "from": sender_email,
                "to": [payload.email],
                "reply_to": reply_to_address,
                "subject": f"🚨 [Safety Notice] {len(payload.recalls)} New Safety Defect(s) Detected",
                "html": html_content,
            }
            email_res = resend.Emails.send(params)
            return {"status": "success", "data": email_res}
        except Exception as e:
            logger.error(f"Failed to dispatch safety digest to {payload.email}: {str(e)}")
            raise HTTPException(status_code=500, detail=str(e))

    return app


app = create_app()