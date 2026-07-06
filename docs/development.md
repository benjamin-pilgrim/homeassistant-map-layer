# Local Development Loop

This repo uses a throwaway Home Assistant Container instance for fast
integration/card testing. The committed files contain no private Home Assistant
state; runtime config, onboarding users, tokens, dashboards, and logs live under
`dev/ha-config/`, which is ignored by Git.

## Why This Loop

Use the local container loop for day-to-day work on this HACS custom
integration:

- Start Home Assistant quickly from the official stable container image.
- Mount this repo's `custom_components/` into `/config/custom_components`.
- Keep test dashboard coordinates, markers, users, tokens, and logs out of Git.
- Restart the container after backend Python changes.
- Hard-refresh the browser after frontend module changes.

Use the official Home Assistant Core devcontainer only when you need core's
scaffold task, full debugger integration, or to validate behavior against the
current `dev` branch.

## One-Time Setup

Prerequisites:

- Docker with `docker compose`, or Podman with a Compose provider such as
  `podman-compose` or `docker-compose`.
- This repository checked out locally.

Create the local config directory if it does not already exist:

```sh
mkdir -p dev/ha-config custom_components
```

Start Home Assistant:

```sh
docker compose -f compose.dev.yaml up -d
```

If using Podman, replace `docker compose` in the commands below with your
configured Compose command, for example `podman compose` or `podman-compose`.

Start Home Assistant with the dev-only demo provider fixture for E2E smoke
testing:

```sh
docker compose -f compose.dev.yaml -f compose.e2e.yaml up -d
```

Start Home Assistant with the sibling RainViewer map-layer provider mounted for
manual overlay testing:

```sh
docker compose -f compose.dev.yaml -f compose.rainviewer.yaml up -d
```

Start Home Assistant with all sibling map-layer providers mounted for manual
overlay testing:

```sh
docker compose -f compose.dev.yaml -f compose.providers.yaml up -d
```

Start Home Assistant with the sibling METAR Weather integration mounted for
entity-overlay testing:

```sh
docker compose -f compose.dev.yaml -f compose.metar.yaml up -d
```

Combine it with the E2E fixtures when you want the demo providers and sibling
map-layer providers available in the same local instance:

```sh
docker compose -f compose.dev.yaml -f compose.e2e.yaml -f compose.providers.yaml up -d
```

For the full local demo stack, include the METAR override too:

```sh
docker compose \
  -f compose.dev.yaml \
  -f compose.e2e.yaml \
  -f compose.providers.yaml \
  -f compose.metar.yaml \
  up -d
```

To test another Home Assistant image tag:

```sh
HA_IMAGE=ghcr.io/home-assistant/home-assistant:beta \
  docker compose -f compose.dev.yaml -f compose.e2e.yaml up -d
```

Follow logs until startup settles:

```sh
docker compose -f compose.dev.yaml logs -f homeassistant
```

Open Home Assistant at:

```text
http://localhost:8123
```

Complete onboarding with local-only test credentials. Do not reuse production
Home Assistant credentials.

## Backend Iteration

Expected source layout after scaffolding:

```text
custom_components/
  map_layer/
    __init__.py
    manifest.json
    ...
```

After editing backend Python files:

```sh
docker compose -f compose.dev.yaml restart homeassistant
docker compose -f compose.dev.yaml logs -f homeassistant
```

Check that Home Assistant sees the custom integration:

```sh
docker compose -f compose.dev.yaml exec homeassistant \
  python - <<'PY'
from pathlib import Path
print(Path('/config/custom_components/map_layer/manifest.json').exists())
PY
```

Add `Map Layer` through Settings > Devices & Services. Add sibling providers
such as `Map Layer OpenStreetMap`, `Map Layer NASA GIBS`, `Map Layer EUMETView`,
`Map Layer ORD OPERA`, and `Map Layer RainViewer` when `compose.providers.yaml`
is included. For E2E smoke testing, also add `Map Layer Demo` and `Map Layer
Demo Alt`; they appear only when `compose.e2e.yaml` is included. Add `METAR
Weather` when `compose.metar.yaml` is included; the resulting weather/sensor
entities can be used in the card's `entities:` marker overlay.

## Frontend Iteration

The card is published as a separate HACS Dashboard repository:

```text
../homeassistant-map-layer-card
```

For local development, copy the card bundle into that sibling repo after editing
the integration-served development copy:

```sh
cp custom_components/map_layer/frontend/map-layer-card.js \
  ../homeassistant-map-layer-card/dist/homeassistant-map-layer-card.js
```

The integration still serves a development/backcompat copy through this static
path:

```text
/api/map_layer/static/map-layer-card.js
```

Register either the HACS-installed dashboard resource or the local development
URL as a Lovelace module resource while developing:

```text
Settings > Dashboards > Resources > Add Resource
URL: /api/map_layer/static/map-layer-card.js
Resource type: JavaScript module
```

Then add a card to any test dashboard:

```yaml
type: custom:map-layer-card
title: Map Layers
```

The current card renders a base XYZ map, lets users enable multiple registered
provider overlays, and exposes per-layer opacity plus one global map timeline.

After editing frontend files:

1. Rebuild the card bundle if a bundler is introduced.
2. Restart Home Assistant if the served static path or integration setup
   changed.
3. Hard-refresh the browser, or append a cache-busting query string to the
   resource URL during development.

## API Smoke Tests

Create a long-lived access token from the local test user profile, then keep it
in the shell only:

```sh
export HA_URL=http://localhost:8123
export HA_TOKEN='paste-local-test-token-here'
```

REST sanity check:

```sh
curl -fsS \
  -H "Authorization: Bearer $HA_TOKEN" \
  "$HA_URL/api/config" | jq .
```

Websocket checks are easiest from the browser console because the Lovelace card
already receives an authenticated `hass` object:

```js
await hass.callWS({ type: "map_layer/list_layers" });
```

Verify the full path with the smoke script:

```sh
export HA_URL=http://localhost:8123
export HA_TOKEN='paste-local-test-token-here'
python3 scripts/e2e_smoke.py
```

The script verifies:

1. `map_layer/list_layers` returns both demo providers.
2. The demo layers do not advertise timeline dimensions.
3. `map_layer/get_tile_template` returns an opaque token, normalized
   dimensions, and expiry.
4. Fetching `/api/map_layer/tile/{token}/{z}/{x}/{y}` returns tile bytes for
   both demo providers.
5. `/api/map_layer/static/map-layer-card.js` serves the Lovelace card module.
6. Waiting just past a one-second test TTL makes the same tile URL fail with
   `403`.

## Resetting the Local Instance

Stop Home Assistant:

```sh
docker compose -f compose.dev.yaml down
```

Delete local HA state:

```sh
find dev/ha-config -mindepth 1 ! -name .gitignore -exec rm -rf {} +
```

Start again and repeat onboarding:

```sh
docker compose -f compose.dev.yaml up -d
```

For E2E fixture testing, include the override:

```sh
docker compose -f compose.dev.yaml -f compose.e2e.yaml up -d
```

For RainViewer overlay testing, include the sibling-provider override:

```sh
docker compose -f compose.dev.yaml -f compose.rainviewer.yaml up -d
```

## Debugging Notes

- Backend import errors appear in `docker compose -f compose.dev.yaml logs -f`.
- The container mount is read-only for `custom_components` so Home Assistant
  cannot mutate source files.
- Demo providers are mounted read-only from `tests/fixtures/custom_components`
  only when `compose.e2e.yaml` is used.
- If `localhost:8123` is unavailable under WSL, use the WSL `eth0` address as
  described in the Home Assistant developer docs.
- Use the Home Assistant Core devcontainer when breakpoints are needed. The
  official flow is `Tasks: Run Task` > `Run Home Assistant Core`, then open
  `http://localhost:8123`.

## References

- Home Assistant development environment:
  https://developers.home-assistant.io/docs/development_environment/
- Home Assistant Container compose setup:
  https://www.home-assistant.io/installation/alternative/#docker-compose
