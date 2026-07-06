# Agent Instructions

This repo is for a generic Home Assistant `map_layer` custom integration and
Lovelace card. Keep the implementation provider-agnostic and safe for public
Git history.

## Read First

- Architecture: `docs/architecture.md`
- Local Home Assistant loop: `docs/development.md`

## Hard Rules

- Do not commit private coordinates, locations, map names, station names,
  dashboard-specific values, Home Assistant users, tokens, or runtime config.
- Do not commit anything generated under `dev/ha-config/`; it is local
  Home Assistant state.
- Keep demo providers under `tests/fixtures/`, mounted only through
  `compose.e2e.yaml`; do not ship them as part of the HACS package.
- Provider integrations must use the public `map_layer` registry API. Do not
  make providers mutate `hass.data` directly or import internal registry
  modules.
- Keep v1 scoped to XYZ raster tiles in `EPSG:3857`.
- Treat timeline selection as a core `dimensions.time` value, not a provider
  option and not a tile URL path segment.
- Tile URLs exposed to the frontend must use short-lived opaque server-side
  tokens. Do not encode provider secrets, private config, or raw upstream URLs
  into tokens or client-visible templates.

## Development Loop

- Use `compose.dev.yaml` for local Home Assistant smoke testing.
- Use `compose.dev.yaml` plus `compose.e2e.yaml` when testing the dev-only demo
  provider.
- The Step 1 Lovelace card is only a registry/layer list; do not treat it as the
  final map renderer.
- Restart Home Assistant after backend Python changes.
- Hard-refresh the browser, or use a cache-busting resource URL, after frontend
  card changes.
- If the local test loop changes, update `docs/development.md`.
