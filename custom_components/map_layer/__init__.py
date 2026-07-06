"""Generic map layer registry and tile proxy for Home Assistant."""

from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path
from typing import Any

from .const import DOMAIN
from .registry import (
    LayerDimensions,
    MapLayerMetadata,
    MapLayerProvider,
    TileResponse,
    TimeDimension,
)
from .runtime import async_get_or_create_runtime, async_get_runtime
from .tile_cache import MemoryTileCache
from .tile_coords import xyz_tile_lon_lat_bounds

__all__ = [
    "DOMAIN",
    "LayerDimensions",
    "MapLayerMetadata",
    "MapLayerProvider",
    "MemoryTileCache",
    "TileResponse",
    "TimeDimension",
    "async_get_registry",
    "xyz_tile_lon_lat_bounds",
]


def async_get_registry(hass: Any):
    """Return the public map-layer provider registry."""

    return async_get_runtime(hass).registry


async def async_setup(hass: Any, config: Mapping[str, Any]) -> bool:
    """Set up global map-layer API resources."""

    runtime = async_get_or_create_runtime(hass)
    if not runtime.api_registered:
        from homeassistant.components.http import StaticPathConfig

        from .views import MapLayerCardView, MapLayerTileView
        from .websocket import async_register_websocket_commands

        hass.http.register_view(MapLayerCardView)
        hass.http.register_view(MapLayerTileView)
        await hass.http.async_register_static_paths(
            [
                StaticPathConfig(
                    f"/api/{DOMAIN}/static/vendor",
                    str(Path(__file__).parent / "frontend" / "vendor"),
                    False,
                )
            ]
        )
        async_register_websocket_commands(hass)
        runtime.api_registered = True

    return True


async def async_setup_entry(hass: Any, entry: Any) -> bool:
    """Set up a map-layer config entry."""

    async_get_or_create_runtime(hass)
    return True


async def async_unload_entry(hass: Any, entry: Any) -> bool:
    """Unload a map-layer config entry."""

    return True
