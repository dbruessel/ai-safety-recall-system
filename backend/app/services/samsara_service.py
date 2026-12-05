from __future__ import annotations

import asyncio
import logging
import os
from typing import Any, Dict, List, Optional
import requests

from app.services.samsara_adapter import (
    SamsaraAdapter,
    SamsaraAPIError,
    verify_samsara_webhook_signature,
)

logger = logging.getLogger(__name__)

SAMSARA_BASE_URL = "https://api.samsara.com"
RECALL_CRITICAL_TAG_NAME = "RecallLogic: Critical Safety Recall"


def _run_coro_sync(coro: Any) -> Any:
    """Runs an async coroutine safely whether or not an event loop is already running."""
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(coro)

    import concurrent.futures

    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        return pool.submit(asyncio.run, coro).result()


class SamsaraService:
    def __init__(self, api_token: Optional[str] = None):
        self.api_token = (api_token or os.getenv("SAMSARA_API_TOKEN") or "").strip()
        self.headers = {
            "Authorization": f"Bearer {self.api_token}",
            "Accept": "application/json",
            "Content-Type": "application/json",
        }
        self._adapter: Optional[SamsaraAdapter] = (
            SamsaraAdapter(api_token=self.api_token) if self.api_token else None
        )

    def _request(
        self,
        method: str,
        path: str,
        params: Optional[Dict[str, Any]] = None,
        json_body: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        url = f"{SAMSARA_BASE_URL}{path}"
        for _ in range(3):
            resp = requests.request(
                method=method,
                url=url,
                headers=self.headers,
                params=params,
                json=json_body,
                timeout=15,
            )
            if resp.status_code == 429:
                retry_after = float(resp.headers.get("Retry-After", "1.0"))
                import time

                time.sleep(min(max(retry_after, 0.2), 10.0))
                continue
            resp.raise_for_status()
            if not resp.content:
                return {}
            return resp.json()
        raise RuntimeError("Samsara API rate limit (429) exceeded after retries.")

    def _get(self, path: str, params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        return self._request("GET", path, params=params)

    def _post(self, path: str, json_body: Dict[str, Any]) -> Dict[str, Any]:
        return self._request("POST", path, json_body=json_body)

    def _patch(self, path: str, json_body: Dict[str, Any]) -> Dict[str, Any]:
        return self._request("PATCH", path, json_body=json_body)

    async def fetch_odometer_map_async(self) -> Dict[str, float]:
        """Async pull of OBD/GPS odometer readings (meters -> miles) keyed by vehicle ID."""
        odometer_by_id: Dict[str, float] = {}
        if not self._adapter:
            return odometer_by_id
        try:
            payload = await self._adapter._request(
                "GET",
                "/fleet/vehicles/stats",
                params={"types": "obdOdometerMeters,gpsOdometerMeters"},
            )
            for entry in payload.get("data", []):
                veh_id = str(entry.get("id", ""))
                obd = entry.get("obdOdometerMeters") or entry.get("gpsOdometerMeters")
                if veh_id and isinstance(obd, dict) and obd.get("value") is not None:
                    odometer_by_id[veh_id] = round(float(obd["value"]) / 1609.344, 1)
        except Exception as err:
            logger.warning(f"Could not fetch Samsara odometer stats (continuing without meters): {err}")
        return odometer_by_id

    def fetch_odometer_map(self) -> Dict[str, float]:
        """Sync wrapper for odometer readings."""
        return _run_coro_sync(self.fetch_odometer_map_async())

    async def fetch_active_vehicles_async(self, include_odometer: bool = True) -> List[Dict[str, Any]]:
        """Async cursor-paginated pull of all fleet vehicles normalized for RecallLogic."""
        if not self._adapter:
            raise ValueError("Missing Samsara API token.")

        odometer_map = await self.fetch_odometer_map_async() if include_odometer else {}
        raw_vehicles = await self._adapter.fetch_all_vehicles()

        normalized_vehicles: List[Dict[str, Any]] = []
        for item in raw_vehicles:
            samsara_id = str(item.get("external_id") or "")
            normalized_vehicles.append(
                {
                    "samsara_id": samsara_id,
                    "id": samsara_id,
                    "vin": item["vin"],
                    "name": item.get("unit_name"),
                    "make": item.get("make"),
                    "model": item.get("model"),
                    "year": item.get("year"),
                    "license_plate": item.get("license_plate"),
                    "meter_reading": odometer_map.get(samsara_id),
                }
            )
        return normalized_vehicles

    def fetch_active_vehicles(self, include_odometer: bool = True) -> List[Dict[str, Any]]:
        """Sync wrapper for active vehicles."""
        return _run_coro_sync(self.fetch_active_vehicles_async(include_odometer=include_odometer))

    async def fetch_vehicle_by_id_async(self, vehicle_id: str) -> Optional[Dict[str, Any]]:
        """Fetches a single vehicle from Samsara when a webhook omits VIN metadata."""
        if not self._adapter:
            return None
        try:
            item = await self._adapter.fetch_vehicle_by_id(vehicle_id)
            if not item:
                return None
            veh_id = str(item.get("external_id") or vehicle_id)
            return {
                "samsara_id": veh_id,
                "id": veh_id,
                "vin": item["vin"],
                "name": item.get("unit_name"),
                "make": item.get("make"),
                "model": item.get("model"),
                "year": item.get("year"),
            }
        except Exception as err:
            logger.error(f"Error fetching Samsara vehicle {vehicle_id}: {err}")
            return None

    def fetch_vehicle_by_id(self, vehicle_id: str) -> Optional[Dict[str, Any]]:
        return _run_coro_sync(self.fetch_vehicle_by_id_async(vehicle_id))

    async def ensure_recall_alert_tag_async(
        self, tag_name: str = RECALL_CRITICAL_TAG_NAME
    ) -> Optional[str]:
        if not self._adapter:
            return None
        return await self._adapter.ensure_tag(tag_name)

    def ensure_recall_alert_tag(self, tag_name: str = RECALL_CRITICAL_TAG_NAME) -> Optional[str]:
        return _run_coro_sync(self.ensure_recall_alert_tag_async(tag_name=tag_name))

    async def sync_vehicle_recall_tag_async(
        self,
        samsara_vehicle_id: str,
        has_critical_recall: bool,
        tag_name: str = RECALL_CRITICAL_TAG_NAME,
    ) -> Dict[str, Any]:
        """
        Closed-loop outbound sync:
        - Attaches 'RecallLogic: Critical Safety Recall' when an open critical recall exists.
        - Removes the tag once the recall is cleared/remediated.
        """
        if not self.api_token or not self._adapter or not samsara_vehicle_id:
            return {"status": "skipped", "reason": "missing_token_or_vehicle_id"}

        try:
            tag_id = await self._adapter.ensure_tag(tag_name)
            if not tag_id:
                return {"status": "skipped", "reason": "tag_unavailable"}

            op = "add" if has_critical_recall else "remove"
            await self._adapter.patch_tag_vehicles(
                tag_id=tag_id,
                vehicle_id=str(samsara_vehicle_id),
                action=op,
            )
            action = "tagged_critical_recall" if has_critical_recall else "cleared_recall_tag"
            logger.info(
                f"Samsara outbound alert synced for vehicle {samsara_vehicle_id}: {action} (tag_id={tag_id})"
            )
            return {
                "status": "success",
                "action": action,
                "tag_id": tag_id,
                "tag_name": tag_name,
                "samsara_vehicle_id": str(samsara_vehicle_id),
            }
        except SamsaraAPIError as api_err:
            if api_err.status_code in (401, 403):
                logger.warning(
                    f"Samsara token lacks Write Tags permission (HTTP {api_err.status_code}); skipping outbound vehicle tag."
                )
                return {"status": "skipped_insufficient_scope", "http_status": api_err.status_code}
            logger.error(f"Samsara outbound tag HTTP error for vehicle {samsara_vehicle_id}: {api_err}")
            return {"status": "error", "detail": str(api_err)}
        except Exception as err:
            logger.error(f"Samsara outbound tag error for vehicle {samsara_vehicle_id}: {err}")
            return {"status": "error", "detail": str(err)}

    def sync_vehicle_recall_tag(
        self,
        samsara_vehicle_id: str,
        has_critical_recall: bool,
        tag_name: str = RECALL_CRITICAL_TAG_NAME,
    ) -> Dict[str, Any]:
        return _run_coro_sync(
            self.sync_vehicle_recall_tag_async(
                samsara_vehicle_id=samsara_vehicle_id,
                has_critical_recall=has_critical_recall,
                tag_name=tag_name,
            )
        )

    @staticmethod
    def verify_webhook_signature(
        raw_body: bytes,
        timestamp_header: str,
        signature_header: str,
        base64_secret: str,
        tolerance_seconds: int = 300,
    ) -> bool:
        return verify_samsara_webhook_signature(
            raw_body=raw_body,
            timestamp_header=timestamp_header,
            signature_header=signature_header,
            base64_secret=base64_secret,
            tolerance_seconds=tolerance_seconds,
        )