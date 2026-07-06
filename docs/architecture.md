# Home Assistant Map Layer Architecture

This project is a generic HACS-distributed Home Assistant custom integration and
Lovelace card for map overlays. It is intentionally not tied to any provider,
location, station, map name, dashboard, or private coordinate.

## Goals

- Provide a `map_layer` integration that owns the public frontend/backend API.
- Let other custom integrations register map layers into a shared runtime
  registry.
- Render registered layers in a Lovelace custom card with all private map
  center, zoom, marker, and dashboard layout data stored only in the user's
  dashboard configuration.
- Proxy tiles through Home Assistant with short-lived opaque tokens so provider
  secrets and private options are never embedded in client-visible URLs.
- Keep v1 deliberately narrow: XYZ raster tiles in Web Mercator
  (`EPSG:3857`) only.
- Support timeline scrubbing for providers that expose discrete time frames.

## Non-Goals

- No Home Assistant core platform proposal yet.
- No YAML dashboard examples with real locations or private map data.
- No provider-specific code in this repository beyond dev-only test fixtures.
- No persistent or cross-provider tile cache in v1.
- No vector tiles, WMS, WMTS, TMS, non-XYZ schemes, or non-`EPSG:3857`
  projections in v1.

## Shape of the System

`map_layer` behaves like a custom platform host rather than a normal entity
platform. It owns a registry object in `hass.data["map_layer"]`, websocket
commands, tile token issuance, tile HTTP views, and the bundled Lovelace card.

Provider integrations depend on `map_layer` and register layer providers at
runtime:

```python
from custom_components.map_layer import async_get_registry

registry = async_get_registry(hass)
unregister = registry.async_register_provider(provider)
entry.async_on_unload(unregister)
```

The provider object is a small async contract, not an entity:

```python
class MapLayerProvider(Protocol):
    provider_id: str

    async def async_list_layers(self) -> list[MapLayerMetadata]:
        ...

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
        ...
```

The registry is in-memory. Providers re-register during Home Assistant startup
from their `async_setup_entry` methods. `map_layer` registers and removes all
runtime resources through normal integration setup/unload paths.

The public integration API should be a tiny stable surface exported from
`custom_components.map_layer`: `async_get_registry`, metadata dataclasses, and
provider protocol types. Provider integrations should not import `registry.py`
or mutate `hass.data` directly.

Providers that need to derive XYZ tiles from upstream rasters may also use the
public `MemoryTileCache` and `xyz_tile_lon_lat_bounds` helpers. These helpers
are deliberately small and provider-side: they do not change the frontend
contract, do not persist state, and do not create a generic tile cache owned by
`map_layer`. A provider remains responsible for any upstream fetch, raster
reprojection, color mapping, attribution, and dependency choices before it
returns normal `TileResponse` bytes.

Provider integrations are published from separate HACS repositories. The local
development loop can mount those sibling provider repositories through Compose
overrides, but the core `map_layer` package remains provider-agnostic.

## Layer Metadata

Each layer must publish provider-owned metadata:

```json
{
  "provider_id": "example_weather",
  "layer_id": "precipitation",
  "title": "Precipitation",
  "kind": "xyz_tile",
  "projection": "EPSG:3857",
  "tile_scheme": "xyz",
  "tile_size": 256,
  "min_zoom": 0,
  "max_zoom": 18,
  "max_native_zoom": 12,
  "attribution": "Example Provider",
  "content_type": "image/png",
  "dimensions": {
    "time": {
      "values": [
        "2026-06-29T12:00:00Z",
        "2026-06-29T12:05:00Z",
        "2026-06-29T12:10:00Z"
      ],
      "default": "2026-06-29T12:00:00Z",
      "refresh_interval_seconds": 300
    }
  }
}
```

Registry validation rejects:

- Duplicate `(provider_id, layer_id)` keys.
- Unsupported `kind`, `projection`, or `tile_scheme`.
- Missing attribution.
- Invalid zoom ranges or tile sizes.
- Invalid time dimensions, including empty frame lists, duplicate frame values,
  or defaults that are not present in the frame list.
- Metadata that includes coordinates, private URLs, credentials, or raw provider
  config.

`z`, `x`, and `y` are tile coordinates and stay in the tile HTTP path. `time` is
a layer dimension for timeline scrubbing; it is selected when the frontend asks
for a tile template and is stored server-side in the opaque token scope.
Layer-specific client options remain separate from core dimensions and should be
small, explicit, JSON-serializable, and provider-validated.

## Backend API

The Lovelace card talks to Home Assistant through authenticated websocket
commands. The tile image endpoint can be unauthenticated because possession of a
valid opaque token authorizes only that scoped tile template for a short time.

### `map_layer/list_layers`

Request:

```json
{
  "id": 1,
  "type": "map_layer/list_layers"
}
```

Response:

```json
{
  "layers": [
    {
      "provider_id": "example_weather",
      "layer_id": "precipitation",
      "title": "Precipitation",
      "kind": "xyz_tile",
      "projection": "EPSG:3857",
      "tile_scheme": "xyz",
      "tile_size": 256,
      "min_zoom": 0,
      "max_zoom": 18,
      "max_native_zoom": 12,
      "attribution": "Example Provider",
      "content_type": "image/png",
      "dimensions": {
        "time": {
          "values": [
            "2026-06-29T12:00:00Z",
            "2026-06-29T12:05:00Z",
            "2026-06-29T12:10:00Z"
          ],
          "default": "2026-06-29T12:00:00Z",
          "refresh_interval_seconds": 300
        }
      }
    }
  ]
}
```

### `map_layer/get_tile_template`

Request:

```json
{
  "id": 2,
  "type": "map_layer/get_tile_template",
  "provider_id": "example_weather",
  "layer_id": "precipitation",
  "dimensions": {
    "time": "2026-06-29T12:05:00Z"
  },
  "bounds": [[10, -20], [30, 40]],
  "options": {}
}
```

Response:

```json
{
  "url_template": "/api/map_layer/tile/{token}/{z}/{x}/{y}",
  "dimensions": {
    "time": "2026-06-29T12:05:00Z"
  },
  "bounds": [[10, -20], [30, 40]],
  "expires_at": "2026-06-29T21:15:00Z",
  "ttl_seconds": 300
}
```

The token is random and stored server-side with this scope:

- `provider_id`
- `layer_id`
- normalized dimensions such as selected `time`
- optional normalized dashboard/request bounds
- normalized provider options hash/body
- expiry timestamp
- optional requesting user id for audit and future tightening

No provider config, credentials, private coordinates, source URLs, or signed
upstream URLs are encoded in the token. Bounds sent to `get_tile_template` are
returned only over the authenticated websocket response and stored server-side
with the token scope. The unauthenticated tile endpoint must enforce token
bounds before calling the provider; Leaflet layer bounds are request reduction,
not authorization.

### `GET /api/map_layer/tile/{token}/{z}/{x}/{y}`

The HTTP view validates the token, expiry, zoom range, integer coordinates,
token-scoped bounds, and layer scope, then calls the provider's
`async_get_tile`. It returns the tile bytes with the provider's declared
content type.

Initial response policy:

- `200`: tile bytes.
- `204` or transparent tile: provider has no data for the tile.
- `400`: invalid tile coordinate or unsupported request.
- `403`: unknown or expired token.
- `404`: provider/layer disappeared after token issuance.
- `502`: provider failed upstream.

The endpoint should set conservative cache headers in v1 because token TTL is
the freshness boundary. Longer cache controls can be revisited once provider
metadata includes stable freshness rules.

## Security Model

- Websocket commands require an authenticated Home Assistant connection.
- Tile tokens are short-lived, random, opaque, and scoped.
- Optional tile bounds are issued through the authenticated tile-template
  websocket command, returned to the card for Leaflet request reduction, and
  enforced again by the unauthenticated tile endpoint.
- Token TTL defaults to five minutes.
- Token cleanup runs opportunistically on issuance/access and through a periodic
  task if needed.
- Provider integrations are responsible for keeping their credentials and
  upstream URL construction server-side.
- The frontend never receives provider credentials, raw configured URL
  templates, station ids, private coordinates, or provider-specific secrets.
- Dashboard configuration may contain private map center, zoom, and markers, but
  those values live in Home Assistant's dashboard storage, not in this Git repo.

## Provider Lifecycle

1. `map_layer.async_setup` initializes `hass.data["map_layer"]` with a registry,
   token store, websocket commands, tile view, and static frontend path.
2. A provider integration declares `"dependencies": ["map_layer"]` so Home
   Assistant loads the registry host before the provider.
3. In provider `async_setup_entry`, it obtains the registry and calls
   `async_register_provider`.
4. The registry validates provider id uniqueness and layer metadata.
5. The registry fires a dispatcher signal or HA event such as
   `map_layer_registry_updated` so open cards can refresh.
6. In provider `async_unload_entry`, it calls the unregister callback that was
   attached through `entry.async_on_unload`.
7. `map_layer.async_unload_entry` unregisters its HTTP/static resources where HA
   supports that and always tears down registry listeners/token cleanup tasks.

Provider failure should not break the whole registry. A failing provider is
reported per layer/API response and logged with provider/layer ids.

## Lovelace Card

The bundled card is a custom module, served by `map_layer` from its integration
directory. It should be registered as a Lovelace resource by HACS installation
instructions or by integration setup if we decide automatic resource management
is worth the lifecycle complexity.

Card responsibilities:

- Load available layers with `map_layer/list_layers`.
- Show a simple list of registered layers in Step 1 so users can verify
  provider registration from the UI.
- Request tile templates with `map_layer/get_tile_template`.
- Render a base map plus selected overlays.
- Render one global timeline control when active overlays advertise
  `dimensions.time.values`.
- Request new tile templates when the selected global timeline frame changes.
  Providers whose frame cadence differs resolve the global time to their nearest
  supported frame.
- Render optional dashboard-defined markers.
- Keep all center/zoom/marker config in card config only.
- Refresh tile templates before expiry.
- Display attribution for every active layer.

The first frontend tracer bullet used a small internal XYZ tile renderer to
prove the provider registry, tile tokens, multi-layer opacity, and timeline
controls without a third-party frontend dependency. The card now uses vendored
Leaflet assets served by the integration so panning, clickable dashboard-owned
markers, popups/tooltips, panes, and richer map interactions can be built on a
standard map renderer without changing the backend provider API.

Example shape without private values:

```yaml
type: custom:map-layer-card
center: [0, 0]
zoom: 2
base_layer: false
overlays:
  - provider_id: example_weather
    layer_id: precipitation
    opacity: 0.65
    time: "2026-06-29T12:05:00Z"
markers: []
```

The README should make clear that real user coordinates and markers belong only
in Home Assistant dashboard storage.

## HACS Package Layout

Proposed v1 repository layout:

```text
custom_components/
  map_layer/
    __init__.py
    config_flow.py
    const.py
    manifest.json
    registry.py
    tokens.py
    websocket.py
    views.py
    frontend/
      map-layer-card.js
scripts/
  e2e_smoke.py
tests/
  fixtures/
    custom_components/
      map_layer_demo/
      map_layer_demo_alt/
docs/
  architecture.md
  development.md
compose.dev.yaml
compose.e2e.yaml
hacs.json
README.md
```

This is packaged as a HACS integration, not a standalone HACS frontend plugin,
because the card depends on backend websocket commands and tile proxy views.
Provider integrations can be separate HACS integrations that depend on this
integration.

## Local Home Assistant Test Loop

The fast local loop uses the official Home Assistant Container image through
`compose.dev.yaml`. It mounts `dev/ha-config` as `/config` and this repo's
`custom_components` directory as `/config/custom_components`. Runtime Home
Assistant state is ignored by Git.

See [development.md](development.md) for exact commands, reset steps, frontend
resource setup, and websocket/tile smoke tests. The demo providers used by E2E
testing are dev-only fixtures under `tests/fixtures`; they are mounted by
`compose.e2e.yaml` and are not part of the distributable HACS integration.

## Implementation Phases

### Phase 1: Backend Skeleton

- Add HACS metadata and `custom_components/map_layer/manifest.json`.
- Initialize `hass.data[DOMAIN]` with registry and token store.
- Register websocket commands.
- Register tile HTTP view.
- Add unit tests for registry validation and token expiry.
- Add a dev-only demo provider fixture for container smoke testing.
- Add a second dev-only demo provider fixture to prove multiple provider
  integrations can register layers.
- Serve a minimal Lovelace card module that renders registered layers.
- Add a live-HA smoke script for list layers, token issuance, tile fetch, and
  expiry failure.

### Phase 2: Frontend Skeleton

- Add `map-layer-card` custom element.
- Load layer list through websocket.
- Request tile template for selected overlays.
- Add a scrubber for layers that advertise discrete `dimensions.time.values`.
- Render base map, overlays, attribution, and markers.
- Document Lovelace resource installation.

### Phase 3: Example Provider Fixture

- Add a local-only test provider or test fixture that registers one public,
  non-private demo layer.
- Validate provider registration/unregistration lifecycle in a running HA
  container.
- Add end-to-end smoke checks for list layers, token issuance, and one tile
  request.

## References

- Home Assistant custom integrations:
  https://developers.home-assistant.io/docs/creating_component_index/
- Home Assistant config entry lifecycle:
  https://developers.home-assistant.io/docs/config_entries_index/
- Home Assistant websocket extension API:
  https://developers.home-assistant.io/docs/frontend/extending/websocket-api/
- Home Assistant websocket protocol:
  https://developers.home-assistant.io/docs/api/websocket/
- Home Assistant static path registration:
  https://developers.home-assistant.io/blog/2024/06/18/async_register_static_paths/
- HACS integration publishing requirements:
  https://www.hacs.xyz/docs/publish/integration/
