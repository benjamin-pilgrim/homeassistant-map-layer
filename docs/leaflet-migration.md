# Leaflet Migration Plan

The Lovelace card now uses Leaflet for the map renderer while keeping the
`map_layer` backend API and tile token security model unchanged.

## Preserved Contracts

- Provider integrations still register raster XYZ layers through the public
  `map_layer` registry API.
- The card still loads metadata with `map_layer/list_layers`.
- The card still requests short-lived opaque URL templates with
  `map_layer/get_tile_template`.
- Tile templates remain server-issued `/api/map_layer/tile/{token}/{z}/{x}/{y}`
  paths. Tokens do not encode provider secrets, private config, coordinates, or
  upstream URLs.
- Timeline selection remains a core `dimensions.time` value and is sent only
  when requesting tile templates.
- The default base layer remains neutral. No OpenStreetMap tiles or attribution
  are loaded unless a dashboard explicitly configures a base layer.

## Frontend Shape

Leaflet is vendored under
`custom_components/map_layer/frontend/vendor/leaflet/` and served by Home
Assistant from `/api/map_layer/static/vendor/leaflet/`. The card loads Leaflet
JS and CSS lazily when a map is rendered, so HACS installs do not require a
separate build step or a CDN.

Layer rendering uses:

- a neutral blank Leaflet map background when no configured
  `base_layer.url_template` exists
- an optional configured Leaflet `TileLayer` for explicit base maps
- one Leaflet pane per active provider overlay
- one normal Leaflet `TileLayer` per active provider overlay, using the opaque
  server token template
- optional authenticated tile-template bounds applied to Leaflet `TileLayer`
  instances
- per-layer opacity applied through Leaflet
- z-order from dashboard layer config through `z_index` or `zIndex`
- Leaflet's native layer control for overlay visibility
- a custom Leaflet control for the global time slider when visible layers expose
  `dimensions.time`
- a marker pane for dashboard-owned clickable marker shapes

Dashboard marker config is intentionally local to Lovelace storage. The repo
does not include private coordinates or dashboard-specific examples.

Provider overlays use Leaflet's default horizontal world wrapping unless a
dashboard layer config supplies `bounds`. Bounds are sent through the
authenticated `get_tile_template` websocket command, echoed back to the card for
Leaflet request reduction, and enforced server-side by the opaque tile token.
Configured base maps may opt into `no_wrap` through dashboard config when
needed.

## Current Slice

This slice proves that Leaflet can replace the internal renderer without
changing provider APIs:

- existing provider overlays render through Leaflet
- overlay visibility is controlled with Leaflet's native layer control
- timeline changes from the on-map Leaflet control still refresh tile templates
- configured opacity is applied to active Leaflet tile layers
- panning and zooming are handled by Leaflet
- simple dashboard-owned circle markers can show text popups/tooltips

## Next Slices

1. Add dashboard-owned GeoJSON/vector feature rendering with explicit style and
   popup binding.
2. Add dashboard layer groups for base layers, overlays, and feature groups.
3. Add explicit pane/z-order controls for feature classes as well as raster
   overlays.
4. Refresh tile templates ahead of expiry for long-lived dashboards.
5. Add focused browser tests that click a marker, verify popup text, change
   opacity, and scrub the timeline in a running Home Assistant container.
