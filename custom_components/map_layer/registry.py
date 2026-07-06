"""Runtime provider registry for map layers."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass
import re
from typing import Any, Protocol

from .const import KIND_XYZ_TILE, PROJECTION_WEB_MERCATOR, TILE_SCHEME_XYZ

_ID_RE = re.compile(r"^[a-z0-9_]+$")


class MapLayerError(Exception):
    """Base error for map-layer registry failures."""


class DuplicateProviderError(MapLayerError):
    """Raised when a provider id is already registered."""


class LayerNotFoundError(MapLayerError):
    """Raised when a layer cannot be found."""


class ProviderNotFoundError(MapLayerError):
    """Raised when a provider cannot be found."""


class MetadataValidationError(MapLayerError, ValueError):
    """Raised when layer metadata is invalid."""


@dataclass(frozen=True, slots=True)
class TimeDimension:
    """Discrete timeline metadata for a layer."""

    values: list[str]
    default: str
    refresh_interval_seconds: int | None = None

    def as_dict(self) -> dict[str, Any]:
        """Return dimension metadata as a websocket-safe dictionary."""

        data: dict[str, Any] = {"values": self.values, "default": self.default}
        if self.refresh_interval_seconds is not None:
            data["refresh_interval_seconds"] = self.refresh_interval_seconds
        return data


@dataclass(frozen=True, slots=True)
class LayerDimensions:
    """Optional dimensions supported by a layer."""

    time: TimeDimension | None = None

    def as_dict(self) -> dict[str, Any]:
        """Return dimension metadata as a websocket-safe dictionary."""

        data: dict[str, Any] = {}
        if self.time is not None:
            data["time"] = self.time.as_dict()
        return data


@dataclass(frozen=True, slots=True)
class MapLayerMetadata:
    """Provider-owned map layer metadata exposed to the frontend."""

    provider_id: str
    layer_id: str
    title: str
    kind: str
    projection: str
    tile_scheme: str
    tile_size: int
    min_zoom: int
    max_zoom: int
    max_native_zoom: int
    attribution: str
    content_type: str
    dimensions: LayerDimensions | None = None

    def as_dict(self) -> dict[str, Any]:
        """Return metadata as a websocket-safe dictionary."""

        data = asdict(self)
        if self.dimensions is None:
            data["dimensions"] = {}
        else:
            data["dimensions"] = self.dimensions.as_dict()
        return data


@dataclass(frozen=True, slots=True)
class TileResponse:
    """Tile bytes returned by a provider."""

    content: bytes = b""
    content_type: str = "image/png"
    status: int = 200
    cache_seconds: int | None = None


class MapLayerProvider(Protocol):
    """Provider contract implemented by integrations that expose layers."""

    provider_id: str

    async def async_list_layers(self) -> list[MapLayerMetadata]:
        """Return metadata for all layers owned by this provider."""

    async def async_get_tile(
        self,
        layer_id: str,
        *,
        z: int,
        x: int,
        y: int,
        dimensions: Mapping[str, Any],
        options: Mapping[str, Any],
    ) -> TileResponse:
        """Return one tile for a registered layer."""


def validate_identifier(value: str, field: str) -> None:
    """Validate provider and layer identifiers."""

    if not isinstance(value, str) or not _ID_RE.fullmatch(value):
        raise MetadataValidationError(
            f"{field} must contain only lowercase letters, numbers, and underscores"
        )


def validate_metadata(metadata: MapLayerMetadata) -> None:
    """Validate v1 layer metadata."""

    validate_identifier(metadata.provider_id, "provider_id")
    validate_identifier(metadata.layer_id, "layer_id")

    if not metadata.title.strip():
        raise MetadataValidationError("title is required")
    if metadata.kind != KIND_XYZ_TILE:
        raise MetadataValidationError(f"unsupported kind: {metadata.kind}")
    if metadata.projection != PROJECTION_WEB_MERCATOR:
        raise MetadataValidationError(f"unsupported projection: {metadata.projection}")
    if metadata.tile_scheme != TILE_SCHEME_XYZ:
        raise MetadataValidationError(f"unsupported tile_scheme: {metadata.tile_scheme}")
    if metadata.tile_size <= 0:
        raise MetadataValidationError("tile_size must be positive")
    if metadata.min_zoom < 0:
        raise MetadataValidationError("min_zoom must be non-negative")
    if metadata.max_zoom < metadata.min_zoom:
        raise MetadataValidationError("max_zoom must be greater than or equal to min_zoom")
    if not metadata.min_zoom <= metadata.max_native_zoom <= metadata.max_zoom:
        raise MetadataValidationError(
            "max_native_zoom must be between min_zoom and max_zoom"
        )
    if not metadata.attribution.strip():
        raise MetadataValidationError("attribution is required")
    if not metadata.content_type.startswith("image/"):
        raise MetadataValidationError("content_type must be an image media type")

    if metadata.dimensions is not None:
        validate_dimensions(metadata.dimensions)


def validate_dimensions(dimensions: LayerDimensions) -> None:
    """Validate layer dimension metadata."""

    if dimensions.time is not None:
        validate_time_dimension(dimensions.time)


def validate_time_dimension(time_dimension: TimeDimension) -> None:
    """Validate discrete timeline metadata."""

    if not time_dimension.values:
        raise MetadataValidationError("time dimension values are required")
    if time_dimension.default not in time_dimension.values:
        raise MetadataValidationError("time dimension default must be in values")
    if len(set(time_dimension.values)) != len(time_dimension.values):
        raise MetadataValidationError("time dimension values must be unique")
    if (
        time_dimension.refresh_interval_seconds is not None
        and time_dimension.refresh_interval_seconds < 1
    ):
        raise MetadataValidationError(
            "time dimension refresh_interval_seconds must be positive"
        )


class MapLayerRegistry:
    """In-memory registry for map layer providers."""

    def __init__(self, on_update: Callable[[], None] | None = None) -> None:
        self._providers: dict[str, MapLayerProvider] = {}
        self._on_update = on_update

    def async_register_provider(self, provider: MapLayerProvider) -> Callable[[], None]:
        """Register a provider and return an unregister callback."""

        validate_identifier(provider.provider_id, "provider_id")
        if provider.provider_id in self._providers:
            raise DuplicateProviderError(
                f"provider_id already registered: {provider.provider_id}"
            )

        self._providers[provider.provider_id] = provider
        self._notify_updated()

        def unregister() -> None:
            if self._providers.get(provider.provider_id) is provider:
                del self._providers[provider.provider_id]
                self._notify_updated()

        return unregister

    async def async_list_layers(self) -> list[MapLayerMetadata]:
        """Return validated metadata for all registered providers."""

        layers: list[MapLayerMetadata] = []
        seen: set[tuple[str, str]] = set()

        for provider in self._providers.values():
            provider_layers = await provider.async_list_layers()
            for metadata in provider_layers:
                validate_metadata(metadata)
                if metadata.provider_id != provider.provider_id:
                    raise MetadataValidationError(
                        "metadata provider_id does not match registered provider"
                    )
                key = (metadata.provider_id, metadata.layer_id)
                if key in seen:
                    raise MetadataValidationError(
                        f"duplicate layer metadata: {metadata.provider_id}/{metadata.layer_id}"
                    )
                seen.add(key)
                layers.append(metadata)

        return sorted(layers, key=lambda item: (item.provider_id, item.layer_id))

    async def async_get_layer(
        self, provider_id: str, layer_id: str
    ) -> tuple[MapLayerProvider, MapLayerMetadata]:
        """Return a provider and layer metadata by id."""

        provider = self._providers.get(provider_id)
        if provider is None:
            raise ProviderNotFoundError(provider_id)

        for metadata in await provider.async_list_layers():
            validate_metadata(metadata)
            if metadata.provider_id == provider_id and metadata.layer_id == layer_id:
                return provider, metadata

        raise LayerNotFoundError(f"{provider_id}/{layer_id}")

    async def async_get_tile(
        self,
        provider_id: str,
        layer_id: str,
        *,
        z: int,
        x: int,
        y: int,
        dimensions: Mapping[str, Any],
        options: Mapping[str, Any],
    ) -> TileResponse:
        """Fetch a tile from the owning provider."""

        provider, metadata = await self.async_get_layer(provider_id, layer_id)
        validated_dimensions = validate_requested_dimensions(metadata, dimensions)
        return await provider.async_get_tile(
            layer_id,
            z=z,
            x=x,
            y=y,
            dimensions=validated_dimensions,
            options=options,
        )

    def _notify_updated(self) -> None:
        if self._on_update is not None:
            self._on_update()


def validate_requested_dimensions(
    metadata: MapLayerMetadata, dimensions: Mapping[str, Any] | None
) -> dict[str, Any]:
    """Validate requested dimensions and apply layer defaults."""

    requested = dict(dimensions or {})
    allowed_dimensions = metadata.dimensions or LayerDimensions()
    result: dict[str, Any] = {}

    unsupported = set(requested) - {"time"}
    if unsupported:
        raise MetadataValidationError(
            f"unsupported dimension(s): {', '.join(sorted(unsupported))}"
        )

    if allowed_dimensions.time is None:
        if "time" in requested:
            raise MetadataValidationError("time dimension is not supported")
    else:
        selected_time = requested.get("time", allowed_dimensions.time.default)
        if selected_time not in allowed_dimensions.time.values:
            raise MetadataValidationError("unsupported time dimension value")
        result["time"] = selected_time

    return result
