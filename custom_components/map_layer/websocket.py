"""Websocket commands for Map Layer."""

from __future__ import annotations

from typing import Any

import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import config_validation as cv

from .const import DEFAULT_TOKEN_TTL_SECONDS, DOMAIN, MAX_TOKEN_TTL_SECONDS
from .registry import (
    LayerNotFoundError,
    MapLayerError,
    ProviderNotFoundError,
    validate_requested_dimensions,
)
from .runtime import async_get_runtime


@callback
@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/list_layers",
    }
)
@websocket_api.async_response
async def websocket_list_layers(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Return all registered map layers."""

    runtime = async_get_runtime(hass)
    try:
        layers = await runtime.registry.async_list_layers()
    except MapLayerError as err:
        connection.send_error(msg["id"], "registry_error", str(err))
        return

    connection.send_result(msg["id"], {"layers": [layer.as_dict() for layer in layers]})


@callback
@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/get_tile_template",
        vol.Required("provider_id"): cv.string,
        vol.Required("layer_id"): cv.string,
        vol.Optional("dimensions", default={}): dict,
        vol.Optional("options", default={}): dict,
        vol.Optional("bounds", default=None): object,
        vol.Optional("ttl_seconds", default=DEFAULT_TOKEN_TTL_SECONDS): vol.All(
            vol.Coerce(int), vol.Range(min=1, max=MAX_TOKEN_TTL_SECONDS)
        ),
    }
)
@websocket_api.async_response
async def websocket_get_tile_template(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Issue a short-lived tile URL template."""

    runtime = async_get_runtime(hass)
    provider_id = msg["provider_id"]
    layer_id = msg["layer_id"]

    try:
        _provider, metadata = await runtime.registry.async_get_layer(
            provider_id, layer_id
        )
        dimensions = validate_requested_dimensions(metadata, msg["dimensions"])
    except (ProviderNotFoundError, LayerNotFoundError):
        connection.send_error(msg["id"], "not_found", "Layer not found")
        return
    except MapLayerError as err:
        connection.send_error(msg["id"], "registry_error", str(err))
        return

    user = getattr(connection, "user", None)
    try:
        record = runtime.token_store.issue(
            provider_id=provider_id,
            layer_id=layer_id,
            dimensions=dimensions,
            options=msg["options"],
            bounds=msg["bounds"],
            ttl_seconds=msg["ttl_seconds"],
            user_id=getattr(user, "id", None),
        )
    except MapLayerError as err:
        connection.send_error(msg["id"], "registry_error", str(err))
        return

    result: dict[str, Any] = {
        "url_template": f"/api/{DOMAIN}/tile/{record.token}/{{z}}/{{x}}/{{y}}",
        "dimensions": record.dimensions,
        "expires_at": record.expires_at_iso,
        "ttl_seconds": msg["ttl_seconds"],
    }
    if record.bounds_list is not None:
        result["bounds"] = record.bounds_list

    connection.send_result(
        msg["id"],
        result,
    )


def async_register_websocket_commands(hass: HomeAssistant) -> None:
    """Register websocket commands."""

    websocket_api.async_register_command(hass, websocket_list_layers)
    websocket_api.async_register_command(hass, websocket_get_tile_template)
