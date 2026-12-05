from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import os
import time
from typing import Any, Dict, List, Optional
import httpx

SAMSARA_BASE_URL = "https://api.samsara.com"


def verify_samsara_webhook_signature(
    raw_body: bytes,
    timestamp_header: str,
    signature_header: str,
    base64_secret: str,
    tolerance_seconds: int = 300,
) -> bool:
    """
    Verifies Samsara Webhooks 2.0 HMAC-SHA256 signature:
    signed_payload = b"v1:<X-Samsara-Timestamp>:" + raw_body
    """
    if not timestamp_header or not signature_header or not base64_secret:
        return False

    try:
        ts = int(timestamp_header)
    except ValueError:
        return False

    if abs(int(time.time()) - ts) > tolerance_seconds:
        return False

    try:
        secret_bytes = base64.b64decode(base64_secret, validate=True)
    except Exception:
        return False

    signed_payload = f"v1:{timestamp_header}:".encode("utf-8") + raw_body
    digest = hmac.new(secret_bytes, signed_payload, hashlib.sha256).hexdigest()
    expected = f"v1={digest}"
    return hmac.compare_digest(expected, signature_header.strip())


class SamsaraAPIError(Exception):
    def __init__(self, status_code: int, message: str):
        self.status_code = status_code
        super().__init__(f"Samsara API ({status_code}): {message}")


class SamsaraAdapter:
    def __init__(self, api_token: Optional[str] = None, timeout: float = 20.0):
        token = (api_token or os.getenv("SAMSARA_API_TOKEN") or "").strip()
        if not token:
            raise ValueError("Missing Samsara API token. Pass api_token or set SAMSARA_API_TOKEN.")
        self.api_token = token
        self.headers = {
            "Authorization": f"Bearer {self.api_token}",
            "Accept": "application/json",
            "Content-Type": "application/json",
        }
        self.timeout = timeout

    async def _request(
        self,
        method: str,
        path: str,
        params: Optional[Dict[str, Any]] = None,
        json_body: Optional[Dict[str, Any]] = None,
        max_retries: int = 3,
    ) -> Dict[str, Any]:
        url = f"{SAMSARA_BASE_URL}{path}"
        async with httpx.AsyncClient(timeout=self.timeout) as client:
            for _ in range(max_retries):
                resp = await client.request(
                    method, url, headers=self.headers, params=params, json=json_body
                )
                if resp.status_code == 429:
                    retry_after = float(resp.headers.get("Retry-After", "1.0"))
                    await asyncio.sleep(min(max(retry_after, 0.2), 10.0))
                    continue
                if resp.status_code >= 400:
                    raise SamsaraAPIError(resp.status_code, resp.text)
                if not resp.content:
                    return {}
                return resp.json()
        raise SamsaraAPIError(429, "Samsara rate limit exceeded after retries")

    async def verify_connection(self) -> Dict[str, Any]:
        """Lightweight call to validate token scopes (Read Vehicles)."""
        data = await self._request("GET", "/fleet/vehicles", params={"limit": 1})
        return {"connected": True, "sample_count": len(data.get("data", []))}

    async def fetch_all_vehicles(self) -> List[Dict[str, Any]]:
        """Cursor-paginated pull of all fleet vehicles with valid 17-char VINs."""
        vehicles: List[Dict[str, Any]] = []
        after_cursor: Optional[str] = None
        seen_cursors: set[str] = set()

        while True:
            params: Dict[str, Any] = {"limit": 512}
            if after_cursor:
                params["after"] = after_cursor

            payload = await self._request("GET", "/fleet/vehicles", params=params)
            for item in payload.get("data", []):
                vin = (item.get("vin") or "").strip().upper()
                if len(vin) != 17:
                    continue
                vehicles.append(
                    {
                        "external_id": str(item.get("id", "")),
                        "source": "samsara",
                        "vin": vin,
                        "unit_name": item.get("name") or f"Unit-{item.get('id')}",
                        "make": item.get("make"),
                        "model": item.get("model"),
                        "year": item.get("year"),
                        "license_plate": item.get("licensePlate"),
                    }
                )

            pagination = payload.get("pagination") or {}
            next_cursor = pagination.get("endCursor")
            if not pagination.get("hasNextPage") or not next_cursor or next_cursor in seen_cursors:
                break
            seen_cursors.add(next_cursor)
            after_cursor = next_cursor

        return vehicles

    async def fetch_vehicle_telemetry_snapshot(
        self, vehicle_ids: Optional[List[str]] = None
    ) -> List[Dict[str, Any]]:
        """Pulls latest odometer and diagnostic fault codes for risk prioritization."""
        params: Dict[str, Any] = {"types": "obdOdometerMeters,faultCodes"}
        if vehicle_ids:
            params["vehicleIds"] = ",".join(vehicle_ids[:100])
        payload = await self._request("GET", "/fleet/vehicles/stats", params=params)
        return payload.get("data", [])

    async def fetch_vehicle_by_id(self, vehicle_id: str) -> Optional[Dict[str, Any]]:
        """Fetches a single vehicle record by Samsara ID."""
        payload = await self._request("GET", f"/fleet/vehicles/{vehicle_id}")
        item = payload.get("data") or payload
        if not isinstance(item, dict) or not item.get("vin"):
            return None
        vin = str(item["vin"]).strip().upper()
        if len(vin) != 17:
            return None
        return {
            "external_id": str(item.get("id", vehicle_id)),
            "source": "samsara",
            "vin": vin,
            "unit_name": item.get("name") or f"Unit-{vehicle_id}",
            "make": item.get("make"),
            "model": item.get("model"),
            "year": item.get("year"),
            "license_plate": item.get("licensePlate"),
        }

    async def ensure_tag(self, tag_name: str) -> Optional[str]:
        """Finds or creates a tag in Samsara Cloud (requires Write Tags scope)."""
        after_cursor: Optional[str] = None
        seen_cursors: set[str] = set()

        while True:
            params: Dict[str, Any] = {"limit": 512}
            if after_cursor:
                params["after"] = after_cursor

            payload = await self._request("GET", "/tags", params=params)
            for tag in payload.get("data", []):
                if (tag.get("name") or "").strip().lower() == tag_name.lower():
                    return str(tag["id"])

            pagination = payload.get("pagination") or {}
            next_cursor = pagination.get("endCursor")
            if not pagination.get("hasNextPage") or not next_cursor or next_cursor in seen_cursors:
                break
            seen_cursors.add(next_cursor)
            after_cursor = next_cursor

        created = await self._request("POST", "/tags", json_body={"name": tag_name})
        tag_obj = created.get("data") or created
        return str(tag_obj["id"]) if tag_obj.get("id") else None

    async def patch_tag_vehicles(
        self, tag_id: str, vehicle_id: str, action: str
    ) -> Dict[str, Any]:
        """Adds or removes a Samsara vehicle ID on a given tag."""
        return await self._request(
            "PATCH",
            f"/tags/{tag_id}",
            json_body={"vehicles": {action: [str(vehicle_id)]}},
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