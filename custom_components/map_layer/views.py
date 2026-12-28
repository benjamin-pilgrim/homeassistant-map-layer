"""HTTP views for Map Layer."""

from __future__ import annotations

from base64 import b64decode
from pathlib import Path

from aiohttp import web

from homeassistant.components.http import HomeAssistantView

from .bounds import tile_intersects_bounds
from .const import DOMAIN
from .registry import LayerNotFoundError, MapLayerError, ProviderNotFoundError
from .runtime import async_get_runtime
from .tile_coords import valid_tile_coordinates, wrap_x_coordinate

# Leaflet sizes the image to the tile. A 204 instead triggers an image error.
_EMPTY_TILE = b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII="
)


def _empty_tile() -> web.Response:
    return web.Response(
        body=_EMPTY_TILE,
        content_type="image/png",
        headers={"Cache-Control": "private, no-store"},
    )


class MapLayerCardView(HomeAssistantView):
    """Serve the Lovelace card module with development-friendly cache headers."""

    url = f"/api/{DOMAIN}/static/map-layer-card.js"
    name = f"api:{DOMAIN}:card"
    requires_auth = False

    async def get(self, request: web.Request) -> web.FileResponse:
        """Return the Lovelace card JavaScript module."""

        return web.FileResponse(
            Path(__file__).parent / "frontend" / "map-layer-card.js",
            headers={
                "Cache-Control": "no-store, max-age=0",
                "Pragma": "no-cache",
                "Expires": "0",
            },
        )


class MapLayerTileView(HomeAssistantView):
    """Unauthenticated tile endpoint authorized by opaque token possession."""

    url = f"/api/{DOMAIN}/tile/{{token}}/{{z}}/{{x}}/{{y}}"
    name = f"api:{DOMAIN}:tile"
    requires_auth = False

    async def get(
        self, request: web.Request, token: str, z: str, x: str, y: str
    ) -> web.Response:
        """Return a proxied provider tile."""

        hass = request.app["hass"]
        runtime = async_get_runtime(hass)
        record = runtime.token_store.get(token)
        if record is None:
            return web.Response(status=403)

        try:
            z_int = int(z)
            x_int = int(x)
            y_int = int(y)
        except ValueError:
            return web.Response(status=400)

        try:
            _provider, metadata = await runtime.registry.async_get_layer(
                record.provider_id, record.layer_id
            )
        except (ProviderNotFoundError, LayerNotFoundError):
            return web.Response(status=404)
        except MapLayerError:
            return web.Response(status=502)

        if not valid_tile_coordinates(
            z=z_int,
            y=y_int,
            min_zoom=metadata.min_zoom,
            max_zoom=metadata.max_zoom,
        ):
            return web.Response(status=400)

        x_int = wrap_x_coordinate(z=z_int, x=x_int)

        if record.bounds is not None and not tile_intersects_bounds(
            z=z_int,
            x=x_int,
            y=y_int,
            bounds=record.bounds,
        ):
            return _empty_tile()

        try:
            tile = await runtime.registry.async_get_tile(
                record.provider_id,
                record.layer_id,
                z=z_int,
                x=x_int,
                y=y_int,
                dimensions=record.dimensions,
                options=record.options,
            )
        except (ProviderNotFoundError, LayerNotFoundError):
            return web.Response(status=404)
        except MapLayerError:
            return web.Response(status=502)

        if tile.status == 204:
            return _empty_tile()
        if tile.status != 200:
            return web.Response(status=tile.status)

        headers = {"Cache-Control": "private, no-store"}
        if tile.cache_seconds is not None:
            headers["Cache-Control"] = f"private, max-age={tile.cache_seconds}"

        return web.Response(
            body=tile.content,
            content_type=tile.content_type,
            headers=headers,
        )
