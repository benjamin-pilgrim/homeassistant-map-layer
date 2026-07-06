# Home Assistant Map Layer

Generic Home Assistant map-layer provider and Lovelace card experiments.

See [docs/architecture.md](docs/architecture.md) for the proposed v1
architecture, provider registry contract, security model, package layout, and
local Home Assistant container test loop.

See [docs/development.md](docs/development.md) for the local Home Assistant
container development loop.

Backend smoke testing uses dev-only demo providers mounted by
`compose.e2e.yaml` and verified with `scripts/e2e_smoke.py`.

Provider packages and the Lovelace card live in sibling repositories so each
piece can be published to HACS under the correct category. This repo ships the
core `map_layer` integration.

Install the dashboard card separately from:

<https://github.com/benjamin-pilgrim/homeassistant-map-layer-card>

Then add:

```yaml
type: custom:map-layer-card
title: Map Layers
```

To render Home Assistant entities that expose `latitude` and `longitude`
attributes, opt in from dashboard configuration:

```yaml
type: custom:map-layer-card
title: Map Layers
entities: true
```

For a narrower dashboard, list specific entities instead:

```yaml
type: custom:map-layer-card
title: Map Layers
entities:
  - person.example
  - entity: device_tracker.example_phone
    color: "#1e88e5"
```

The card uses vendored Leaflet assets served by this integration. It renders a
neutral grid by default, lets users enable multiple provider overlays, and
exposes per-layer opacity plus one global map timeline. Explicit base maps,
center/zoom, entity lists, markers, popups, and dashboard-specific values belong
in Home Assistant dashboard configuration, not in this repository.
