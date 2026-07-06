"""Runtime container for the Map Layer integration."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from .const import DOMAIN, EVENT_REGISTRY_UPDATED
from .registry import MapLayerRegistry
from .tokens import TileTokenStore


@dataclass(slots=True)
class MapLayerRuntime:
    """Runtime objects owned by the integration."""

    registry: MapLayerRegistry
    token_store: TileTokenStore
    api_registered: bool = False


def async_get_or_create_runtime(hass: Any) -> MapLayerRuntime:
    """Return the runtime, creating it if needed."""

    runtime = hass.data.get(DOMAIN)
    if runtime is not None:
        return runtime

    def notify_registry_updated() -> None:
        from homeassistant.helpers.dispatcher import async_dispatcher_send

        async_dispatcher_send(hass, EVENT_REGISTRY_UPDATED)

    runtime = MapLayerRuntime(
        registry=MapLayerRegistry(on_update=notify_registry_updated),
        token_store=TileTokenStore(),
    )
    hass.data[DOMAIN] = runtime
    return runtime


def async_get_runtime(hass: Any) -> MapLayerRuntime:
    """Return the existing runtime."""

    try:
        return hass.data[DOMAIN]
    except KeyError as err:
        raise RuntimeError("map_layer runtime is not initialized") from err
