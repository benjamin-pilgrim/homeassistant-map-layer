"""Opaque short-lived tile token storage."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
import json
import secrets
from typing import Any

from .bounds import LatLngBounds, bounds_as_list, normalize_bounds
from .const import DEFAULT_TOKEN_TTL_SECONDS, MAX_TOKEN_TTL_SECONDS


@dataclass(frozen=True, slots=True)
class TileTokenRecord:
    """Server-side tile token scope."""

    token: str
    provider_id: str
    layer_id: str
    dimensions: dict[str, Any]
    options: dict[str, Any]
    expires_at: datetime
    bounds: LatLngBounds | None = None
    user_id: str | None = None

    @property
    def expires_at_iso(self) -> str:
        """Return an ISO-8601 UTC expiry for websocket responses."""

        return self.expires_at.isoformat().replace("+00:00", "Z")

    @property
    def bounds_list(self) -> list[list[float]] | None:
        """Return token bounds in Leaflet/websocket format."""

        if self.bounds is None:
            return None
        return bounds_as_list(self.bounds)


class TileTokenStore:
    """In-memory token store for presigned tile URL templates."""

    def __init__(self, default_ttl_seconds: int = DEFAULT_TOKEN_TTL_SECONDS) -> None:
        if default_ttl_seconds < 1:
            raise ValueError("default_ttl_seconds must be positive")
        self.default_ttl_seconds = min(default_ttl_seconds, MAX_TOKEN_TTL_SECONDS)
        self._records: dict[str, TileTokenRecord] = {}

    def issue(
        self,
        *,
        provider_id: str,
        layer_id: str,
        dimensions: Mapping[str, Any] | None = None,
        options: Mapping[str, Any] | None = None,
        bounds: Any = None,
        ttl_seconds: int | None = None,
        user_id: str | None = None,
        now: datetime | None = None,
    ) -> TileTokenRecord:
        """Issue a random opaque token scoped to provider/layer/dimensions/options."""

        self.cleanup(now=now)
        ttl = self._normalize_ttl(ttl_seconds)
        issued_at = now or datetime.now(UTC)
        token = secrets.token_urlsafe(32)
        copied_dimensions = self._copy_json_mapping(dimensions or {})
        copied_options = self._copy_options(options or {})
        normalized_bounds = normalize_bounds(bounds) if bounds is not None else None
        record = TileTokenRecord(
            token=token,
            provider_id=provider_id,
            layer_id=layer_id,
            dimensions=copied_dimensions,
            options=copied_options,
            expires_at=issued_at + timedelta(seconds=ttl),
            bounds=normalized_bounds,
            user_id=user_id,
        )
        self._records[token] = record
        return record

    def get(self, token: str, *, now: datetime | None = None) -> TileTokenRecord | None:
        """Return a valid token record, or None if unknown or expired."""

        record = self._records.get(token)
        if record is None:
            return None

        checked_at = now or datetime.now(UTC)
        if record.expires_at <= checked_at:
            self._records.pop(token, None)
            return None

        return record

    def cleanup(self, *, now: datetime | None = None) -> None:
        """Remove expired tokens."""

        checked_at = now or datetime.now(UTC)
        expired = [
            token
            for token, record in self._records.items()
            if record.expires_at <= checked_at
        ]
        for token in expired:
            self._records.pop(token, None)

    def _normalize_ttl(self, ttl_seconds: int | None) -> int:
        ttl = self.default_ttl_seconds if ttl_seconds is None else ttl_seconds
        if ttl < 1:
            raise ValueError("ttl_seconds must be positive")
        return min(ttl, MAX_TOKEN_TTL_SECONDS)

    @staticmethod
    def _copy_options(options: Mapping[str, Any]) -> dict[str, Any]:
        """Return a JSON-compatible deep copy of options."""

        return TileTokenStore._copy_json_mapping(options)

    @staticmethod
    def _copy_json_mapping(mapping: Mapping[str, Any]) -> dict[str, Any]:
        """Return a JSON-compatible deep copy of a mapping."""

        return json.loads(json.dumps(dict(mapping), sort_keys=True))
