# Home Assistant Map Layer

Generic Home Assistant map-layer provider and Lovelace card experiments.

See [docs/architecture.md](docs/architecture.md) for the proposed v1
architecture, provider registry contract, security model, package layout, and
local Home Assistant container test loop.

See [docs/development.md](docs/development.md) for the local Home Assistant
container development loop.

Backend smoke testing uses dev-only demo providers mounted by
`compose.e2e.yaml` and verified with `scripts/e2e_smoke.py`.

Provider packages live in sibling repositories so each integration can be
published to HACS independently. This repo ships only the core `map_layer`
integration and its bundled Lovelace card.

To view the map-layer card in Home Assistant, register
`/api/map_layer/static/map-layer-card.js` as a JavaScript module dashboard
resource and add:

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

The current card uses vendored Leaflet assets served by the integration. It
renders a neutral grid by default, lets users enable multiple provider overlays,
and exposes per-layer opacity plus one global map timeline. Explicit base maps,
center/zoom, entity lists, markers, popups, and dashboard-specific values belong
in Home Assistant dashboard configuration, not in this repository.
