import logging
import os
from datetime import datetime, timezone, timedelta
from typing import List, Dict, Any, Optional
import requests
from app.config import settings

logger = logging.getLogger(__name__)

FLEETIO_BASE_URL = "https://secure.fleetio.com/api/v1"
FLEETIO_OAUTH_TOKEN_URL = "https://secure.fleetio.com/oauth/token"


class FleetioService:
    def __init__(
        self,
        api_token: Optional[str] = None,
        account_token: Optional[str] = None,
        access_token: Optional[str] = None,
    ):
        """
        Initializes the Fleetio API Service supporting both OAuth 2.0 (Bearer)
        and legacy/sandbox static API Keys (Token).
        Falls back to environment variables or settings if parameters are omitted.
        """
        raw_account_token = (
            account_token
            or os.getenv("FLEETIO_ACCOUNT_TOKEN")
            or getattr(settings, "FLEETIO_ACCOUNT_TOKEN", "")
        )

        if not raw_account_token:
            raise ValueError(
                "Fleetio credentials missing: account_token (or FLEETIO_ACCOUNT_TOKEN) is required."
            )

        self.account_token = raw_account_token.strip()

        if access_token:
            clean_bearer = access_token.strip()
            auth_header = (
                clean_bearer
                if clean_bearer.startswith("Bearer ")
                else f"Bearer {clean_bearer}"
            )
        else:
            raw_api_key = (
                api_token
                or os.getenv("FLEETIO_API_KEY")
                or getattr(settings, "FLEETIO_API_KEY", "")
            )
            if not raw_api_key:
                raise ValueError(
                    "Fleetio credentials missing: Provide either access_token or api_token (FLEETIO_API_KEY)."
                )
            clean_api_key = raw_api_key.strip()
            auth_header = (
                clean_api_key
                if clean_api_key.startswith(("Token ", "Bearer "))
                else f"Token {clean_api_key}"
            )

        self.headers = {
            "Authorization": auth_header,
            "Account-Token": self.account_token,
            "Content-Type": "application/json",
            "Accept": "application/json",
        }

    # =====================================================================
    # OAUTH 2.0 TOKEN EXCHANGE & REFRESH HELPERS
    # =====================================================================
    @staticmethod
    def exchange_oauth_code(code: str, redirect_uri: Optional[str] = None) -> Dict[str, Any]:
        """
        Exchanges a Fleetio OAuth 2.0 authorization code for access_token,
        refresh_token, expires_at, and account_token.
        """
        client_id = os.getenv("FLEETIO_CLIENT_ID") or getattr(settings, "FLEETIO_CLIENT_ID", "")
        client_secret = os.getenv("FLEETIO_CLIENT_SECRET") or getattr(settings, "FLEETIO_CLIENT_SECRET", "")
        resolved_redirect = (
            redirect_uri
            or os.getenv("FLEETIO_REDIRECT_URI")
            or getattr(settings, "FLEETIO_REDIRECT_URI", "")
        )

        if not client_id or not client_secret or not resolved_redirect:
            raise ValueError(
                "Missing Fleetio OAuth env vars: FLEETIO_CLIENT_ID, FLEETIO_CLIENT_SECRET, and FLEETIO_REDIRECT_URI are required."
            )

        payload = {
            "grant_type": "authorization_code",
            "code": code,
            "client_id": client_id.strip(),
            "client_secret": client_secret.strip(),
            "redirect_uri": resolved_redirect.strip(),
        }

        res = requests.post(FLEETIO_OAUTH_TOKEN_URL, data=payload, timeout=15)
        if not res.ok:
            logger.error(f"Fleetio OAuth token exchange failed ({res.status_code}): {res.text}")
            raise Exception(f"Fleetio OAuth token exchange failed: {res.text}")

        token_data = res.json()
        expires_in = token_data.get("expires_in")
        expires_at = None
        if expires_in:
            expires_at = (
                datetime.now(timezone.utc) + timedelta(seconds=int(expires_in))
            ).isoformat()

        return {
            "access_token": token_data.get("access_token"),
            "refresh_token": token_data.get("refresh_token"),
            "account_token": token_data.get("account_token"),
            "expires_at": expires_at,
            "raw": token_data,
        }

    @staticmethod
    def refresh_oauth_token(refresh_token: str) -> Dict[str, Any]:
        """
        Refreshes an expired Fleetio OAuth 2.0 access_token using refresh_token.
        """
        client_id = os.getenv("FLEETIO_CLIENT_ID") or getattr(settings, "FLEETIO_CLIENT_ID", "")
        client_secret = os.getenv("FLEETIO_CLIENT_SECRET") or getattr(settings, "FLEETIO_CLIENT_SECRET", "")

        if not client_id or not client_secret:
            raise ValueError("Missing FLEETIO_CLIENT_ID or FLEETIO_CLIENT_SECRET for token refresh.")

        payload = {
            "grant_type": "refresh_token",
            "refresh_token": refresh_token.strip(),
            "client_id": client_id.strip(),
            "client_secret": client_secret.strip(),
        }

        res = requests.post(FLEETIO_OAUTH_TOKEN_URL, data=payload, timeout=15)
        if not res.ok:
            logger.error(f"Fleetio OAuth token refresh failed ({res.status_code}): {res.text}")
            raise Exception(f"Fleetio OAuth token refresh failed: {res.text}")

        token_data = res.json()
        expires_in = token_data.get("expires_in")
        expires_at = None
        if expires_in:
            expires_at = (
                datetime.now(timezone.utc) + timedelta(seconds=int(expires_in))
            ).isoformat()

        return {
            "access_token": token_data.get("access_token"),
            "refresh_token": token_data.get("refresh_token") or refresh_token,
            "account_token": token_data.get("account_token"),
            "expires_at": expires_at,
        }

    # =====================================================================
    # CONNECTION & VEHICLE SYNC / PROVISIONING
    # =====================================================================
    def test_connection(self) -> Dict[str, Any]:
        """
        Validates credentials against Fleetio endpoint.
        Used for onboarding handshakes and setting checks.
        """
        url = f"{FLEETIO_BASE_URL}/vehicles"
        try:
            res = requests.get(url, headers=self.headers, params={"per_page": 1}, timeout=10)
            if res.status_code == 200:
                return {"valid": True, "error": None}
            if res.status_code == 401:
                return {"valid": False, "error": "Invalid Fleetio token or Account Token."}
            return {"valid": False, "error": f"Fleetio returned HTTP {res.status_code}"}
        except Exception as e:
            logger.error(f"Failed to connect to Fleetio: {str(e)}")
            return {"valid": False, "error": str(e)}

    @staticmethod
    def _normalize_vehicle(v: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        raw_vin = v.get("vin")
        status = str(v.get("vehicle_status_name", "")).strip().lower()
        if not raw_vin:
            return None
        clean_vin = raw_vin.strip().upper()
        if len(clean_vin) != 17:
            return None
        if status and status != "active":
            return None
        return {
            "fleetio_id": str(v.get("id")),
            "vin": clean_vin,
            "make": v.get("make"),
            "model": v.get("model"),
            "year": v.get("year"),
            "meter_reading": v.get("primary_meter_value"),
            "name": v.get("name"),
            "vehicle_type_name": v.get("vehicle_type_name"),
        }

    def fetch_vehicle_by_id(self, fleetio_vehicle_id: str) -> Optional[Dict[str, Any]]:
        """
        Fetches a single vehicle record by Fleetio ID for targeted webhook audits.
        """
        url = f"{FLEETIO_BASE_URL}/vehicles/{fleetio_vehicle_id}"
        try:
            res = requests.get(url, headers=self.headers, timeout=15)
            if res.status_code == 200:
                data = res.json()
                record = data.get("record") if isinstance(data, dict) and "record" in data else data
                if isinstance(record, dict):
                    normalized = self._normalize_vehicle(record)
                    return normalized or {
                        "fleetio_id": str(record.get("id") or fleetio_vehicle_id),
                        "vin": str(record.get("vin") or "").strip().upper(),
                        "make": record.get("make"),
                        "model": record.get("model"),
                        "year": record.get("year"),
                        "meter_reading": record.get("primary_meter_value"),
                        "name": record.get("name"),
                        "vehicle_type_name": record.get("vehicle_type_name"),
                    }
        except Exception as e:
            logger.error(f"Error fetching Fleetio vehicle ID {fleetio_vehicle_id}: {e}")
        return None

    def fetch_active_vehicles(self) -> List[Dict[str, Any]]:
        """
        Fetches active highway vehicles from Fleetio, handling pagination automatically.
        Enforces 17-character standard automotive VINs to filter out shop equipment/forklifts.
        """
        url = f"{FLEETIO_BASE_URL}/vehicles"
        params: Dict[str, Any] = {"per_page": 100}
        parsed_vehicles: List[Dict[str, Any]] = []
        next_cursor = None

        while True:
            if next_cursor:
                params["start_cursor"] = next_cursor

            try:
                response = requests.get(url, headers=self.headers, params=params, timeout=15)
                response.raise_for_status()
                data = response.json()
            except requests.exceptions.RequestException as e:
                logger.error(f"Error communicating with Fleetio API: {str(e)}")
                raise Exception(f"Fleetio API Request failed: {str(e)}")

            vehicles = data if isinstance(data, list) else data.get("records", [])

            for v in vehicles:
                raw_vin = v.get("vin")
                status = str(v.get("vehicle_status_name", "")).strip().lower()

                if not raw_vin:
                    continue

                clean_vin = raw_vin.strip().upper()

                if len(clean_vin) != 17:
                    logger.debug(f"Skipping non-standard VIN asset: {v.get('name')} ({clean_vin})")
                    continue

                if status != "active":
                    continue

                normalized = self._normalize_vehicle(v)
                if normalized:
                    parsed_vehicles.append(normalized)

            if isinstance(data, dict) and data.get("next_cursor"):
                next_cursor = data.get("next_cursor")
            else:
                break

        logger.info(f"Successfully fetched {len(parsed_vehicles)} active highway vehicles from Fleetio.")
        return parsed_vehicles

    def get_default_vehicle_type_id(self, preferred_type: Optional[str] = None) -> Optional[int]:
        """
        Fetches valid vehicle_types from the customer's Fleetio account so
        POST /api/v1/vehicles never fails due to a mismatched vehicle_type_name.
        """
        url = f"{FLEETIO_BASE_URL}/vehicle_types"
        try:
            res = requests.get(url, headers=self.headers, params={"per_page": 50}, timeout=10)
            if res.status_code == 200:
                data = res.json()
                records = data if isinstance(data, list) else data.get("records", [])

                if preferred_type:
                    pref_lower = preferred_type.strip().lower()
                    for vt in records:
                        if pref_lower == str(vt.get("name", "")).strip().lower():
                            return vt.get("id")

                for keyword in ("semi truck", "truck", "tractor", "van", "car"):
                    for vt in records:
                        if keyword in str(vt.get("name", "")).lower():
                            return vt.get("id")

                if records:
                    return records[0].get("id")
        except Exception as e:
            logger.warning(f"Could not fetch Fleetio vehicle_types: {e}")
        return None

    def find_vehicle_by_vin(self, vin: str) -> Optional[Dict[str, Any]]:
        """
        Looks up an existing vehicle in Fleetio by exact VIN to avoid duplicates.
        """
        clean_vin = vin.strip().upper()
        url = f"{FLEETIO_BASE_URL}/vehicles"
        params = {"q[vin_eq]": clean_vin, "per_page": 1}
        try:
            res = requests.get(url, headers=self.headers, params=params, timeout=15)
            if res.status_code == 200:
                payload = res.json()
                records = payload.get("records") if isinstance(payload, dict) else payload
                if records and len(records) > 0:
                    return records[0]
        except Exception as e:
            logger.error(f"Error looking up Fleetio vehicle by VIN {clean_vin}: {e}")
        return None

    def create_or_find_vehicle(self, vehicle_dict: Dict[str, Any]) -> Dict[str, Any]:
        """
        Finds an existing vehicle in Fleetio by VIN, or provisions a new vehicle
        via POST /api/v1/vehicles when a fleet manager uploads a CSV roster.
        Returns {"vehicle": dict | None, "error": str | None}.
        """
        vin = str(vehicle_dict.get("vin") or "").strip().upper()
        if not vin:
            return {"vehicle": None, "error": "Missing VIN"}

        existing = self.find_vehicle_by_vin(vin)
        if existing:
            return {"vehicle": existing, "error": None}

        unit_name = (
            vehicle_dict.get("unit_number")
            or vehicle_dict.get("name")
            or f"UNIT-{vin[-4:]}"
        )
        year_raw = vehicle_dict.get("year")
        year_val = int(year_raw) if str(year_raw).isdigit() else 2023

        body: Dict[str, Any] = {
            "name": str(unit_name).strip(),
            "vin": vin,
            "year": year_val,
            "make": str(vehicle_dict.get("make") or "COMMERCIAL").strip().upper(),
            "model": str(vehicle_dict.get("model") or "POWER UNIT").strip().upper(),
            "vehicle_status_name": "Active",
        }

        vtype_id = self.get_default_vehicle_type_id(vehicle_dict.get("vehicle_type_name"))
        if vtype_id:
            body["vehicle_type_id"] = vtype_id
        else:
            body["vehicle_type_name"] = vehicle_dict.get("vehicle_type_name") or "Semi Truck"

        meter_val = vehicle_dict.get("fleetio_meter_reading") or vehicle_dict.get("meter_reading")
        if meter_val is not None and str(meter_val).strip().isdigit():
            body["primary_meter_value"] = int(str(meter_val).strip())
            body["primary_meter_unit"] = "mi"

        url = f"{FLEETIO_BASE_URL}/vehicles"
        try:
            res = requests.post(url, headers=self.headers, json=body, timeout=15)
            if res.status_code in (200, 201):
                created = res.json()
                logger.info(f"Created new Fleetio vehicle #{created.get('id')} for VIN {vin}")
                return {"vehicle": created, "error": None}

            err_text = res.text[:240]
            logger.error(f"Fleetio create_vehicle failed for VIN {vin} ({res.status_code}): {err_text}")
            return {"vehicle": None, "error": f"Fleetio HTTP {res.status_code}: {err_text}"}
        except Exception as e:
            logger.error(f"Exception creating Fleetio vehicle for VIN {vin}: {e}")
            return {"vehicle": None, "error": str(e)}

    # =====================================================================
    # ISSUES & WORK ORDERS
    # =====================================================================
    def get_vehicle_issues(self, fleetio_vehicle_id: str) -> List[Dict[str, Any]]:
        """
        Queries Fleetio for all issues (open, closed, resolved) tied to a vehicle.
        """
        url = f"{FLEETIO_BASE_URL}/issues"
        try:
            res = requests.get(
                url,
                headers=self.headers,
                params={"q[vehicle_id_eq]": fleetio_vehicle_id, "per_page": 100},
                timeout=15,
            )
            if res.status_code == 200:
                data = res.json()
                return data.get("records", []) if isinstance(data, dict) else data
        except Exception as e:
            logger.error(f"Failed to query Fleetio issues for vehicle {fleetio_vehicle_id}: {e}")
        return []

    def check_existing_issue(self, fleetio_vehicle_id: str, campaign_number: str) -> Optional[Dict[str, Any]]:
        """
        Deduplication Check: Queries Fleetio issues for a vehicle using Ransack syntax (q[vehicle_id_eq])
        to verify if an issue with the campaign ID already exists.
        """
        url = f"{FLEETIO_BASE_URL}/issues"
        params = {"q[vehicle_id_eq]": fleetio_vehicle_id}

        try:
            res = requests.get(url, headers=self.headers, params=params, timeout=10)
            if res.status_code == 200:
                data = res.json()
                issues = data.get("records", []) if isinstance(data, dict) else data

                for issue in issues:
                    summary = issue.get("summary", "")
                    desc = issue.get("description", "")
                    state = str(issue.get("state", "")).lower()

                    if (campaign_number in summary or campaign_number in desc) and state != "resolved":
                        logger.info(
                            f"Existing open issue #{issue.get('id')} found for Campaign {campaign_number}. Skipping creation."
                        )
                        return issue
        except Exception as e:
            logger.error(f"Error querying existing Fleetio issues for vehicle {fleetio_vehicle_id}: {str(e)}")

        return None

    def create_safety_recall_issue(self, fleetio_vehicle_id: str, recall: Dict[str, Any]) -> Optional[str]:
        """
        Creates an Issue in Fleetio with required ISO-8601 reported_at timestamp
        and deduplication guard.
        """
        campaign_number = str(recall.get("campaign_number", "N/A")).strip()

        existing = self.check_existing_issue(fleetio_vehicle_id, campaign_number)
        if existing:
            return str(existing.get("id"))

        url = f"{FLEETIO_BASE_URL}/issues"
        component = recall.get("component", "SAFETY RECALL").upper()
        summary_text = recall.get("summary", "No summary provided.")
        remedy = recall.get("remedy", "Contact authorized OEM dealer for remedy.")

        now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        v_id = int(fleetio_vehicle_id) if str(fleetio_vehicle_id).isdigit() else fleetio_vehicle_id

        payload = {
            "vehicle_id": v_id,
            "summary": f"SAFETY RECALL: NHTSA #{campaign_number} - {component}",
            "description": (
                f"RecallLogic detected an active unaddressed safety recall.\n\n"
                f"Component: {component}\n"
                f"NHTSA Campaign: {campaign_number}\n"
                f"Summary: {summary_text}\n"
                f"Required Remedy: {remedy}\n\n"
                f"Verified automatically via RecallLogic Intelligence."
            ),
            "reported_at": now_iso,
        }

        response = None
        try:
            response = requests.post(url, headers=self.headers, json=payload, timeout=15)
            response.raise_for_status()
            issue_data = response.json()
            issue_id = str(issue_data.get("id"))
            logger.info(f"Successfully created Fleetio Issue #{issue_id} for Vehicle ID {fleetio_vehicle_id}")
            return issue_id
        except requests.exceptions.RequestException as e:
            err_msg = response.text if response is not None else str(e)
            logger.error(f"Failed to create Fleetio Issue for Vehicle ID {fleetio_vehicle_id}: {err_msg}")
            return None

    def get_vehicle_work_orders(self, fleetio_vehicle_id: str) -> List[Dict[str, Any]]:
        """
        Queries Fleetio for existing work orders tied to a specific vehicle.
        """
        url = f"{FLEETIO_BASE_URL}/work_orders"
        try:
            res = requests.get(
                url,
                headers=self.headers,
                params={"q[vehicle_id_eq]": fleetio_vehicle_id},
                timeout=15,
            )
            if res.status_code == 200:
                data = res.json()
                return data.get("records", []) if isinstance(data, dict) else data
        except Exception as e:
            logger.error(f"Failed to query Fleetio work orders for vehicle {fleetio_vehicle_id}: {e}")
        return []

    def get_open_work_order_status_id(self) -> Optional[int]:
        """
        Queries Fleetio work order statuses to resolve the ID for the 'Open' state.
        """
        url = f"{FLEETIO_BASE_URL}/work_order_statuses"
        try:
            res = requests.get(url, headers=self.headers, timeout=10)
            res.raise_for_status()
            data = res.json()
            records = data if isinstance(data, list) else data.get("records", [])

            for status in records:
                if "open" in str(status.get("name", "")).lower():
                    return status.get("id")

            if records:
                return records[0].get("id")
            return None
        except Exception as e:
            logger.error(f"Failed to query Fleetio work order statuses: {str(e)}")
            return None

    def create_work_order(
        self,
        fleetio_vehicle_id: str,
        recall: Dict[str, Any],
        vin: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        """
        Generates a live Fleetio Work Order with required issued_at and status fields.
        """
        url = f"{FLEETIO_BASE_URL}/work_orders"
        open_status_id = self.get_open_work_order_status_id()

        if not open_status_id:
            logger.error("Cannot create Fleetio Work Order: No valid open status ID found.")
            return None

        component = recall.get("component", "SAFETY RECALL").upper()
        campaign_number = recall.get("campaign_number", "N/A")
        summary = recall.get("summary", "Safety defect identified by NHTSA.")
        remedy = recall.get("remedy", "Contact authorized OEM dealer for campaign remediation.")
        target_vin = vin or recall.get("vin", "")
        issued_at_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

        dossier_url = (
            f"https://recalllogic.ai/vehicles/{target_vin}"
            if target_vin
            else "https://recalllogic.ai"
        )

        description_text = (
            f"RECALLLOGIC DEFECT REMEDIATION: NHTSA Campaign #{campaign_number} ({component})\n\n"
            f"Summary:\n{summary}\n\n"
            f"Required Remedy:\n{remedy}\n\n"
            f"Compliance Defense Dossier: {dossier_url}\n\n"
            f"Note: Marking this Work Order 'Completed' or 'Closed' automatically verifies compliance."
        )

        payload = {
            "vehicle_id": int(fleetio_vehicle_id) if str(fleetio_vehicle_id).isdigit() else fleetio_vehicle_id,
            "work_order_status_id": open_status_id,
            "issued_at": issued_at_iso,
            "description": description_text,
        }

        response = None
        try:
            response = requests.post(url, headers=self.headers, json=payload, timeout=15)
            response.raise_for_status()
            wo_data = response.json()
            wo_id = str(wo_data.get("id"))
            wo_number = str(wo_data.get("number", wo_id))
            wo_url = f"https://secure.fleetio.com/{self.account_token}/work_orders/{wo_id}"

            logger.info(
                f"Successfully created Fleetio Work Order #{wo_number} (ID: {wo_id}) for Vehicle ID {fleetio_vehicle_id}"
            )
            return {"id": wo_id, "number": wo_number, "url": wo_url}
        except requests.exceptions.RequestException as e:
            error_details = response.text if response is not None else str(e)
            logger.error(f"Failed to create Fleetio Work Order for Vehicle {fleetio_vehicle_id}: {error_details}")
            return None