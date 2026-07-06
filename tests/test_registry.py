"""Tests for the map-layer provider registry."""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
import unittest
from typing import Any

from custom_components.map_layer import MapLayerMetadata, TileResponse
from custom_components.map_layer.registry import (
    DuplicateProviderError,
    LayerDimensions,
    MapLayerRegistry,
    MetadataValidationError,
    TimeDimension,
)


class Provider:
    """Test provider."""

    def __init__(
        self, provider_id: str = "demo", layers: list[MapLayerMetadata] | None = None
    ) -> None:
        self.provider_id = provider_id
        self.layers = layers or [metadata()]

    async def async_list_layers(self) -> list[MapLayerMetadata]:
        """Return test metadata."""

        return self.layers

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
        """Return a fake tile."""

        return TileResponse(content=b"tile", content_type="image/png")


class MapLayerRegistryTest(unittest.TestCase):
    """Registry behavior."""

    def test_register_list_unregister_provider(self) -> None:
        updates = 0

        def on_update() -> None:
            nonlocal updates
            updates += 1

        registry = MapLayerRegistry(on_update=on_update)
        unregister = registry.async_register_provider(Provider())

        layers = asyncio.run(registry.async_list_layers())
        self.assertEqual(len(layers), 1)
        self.assertEqual(layers[0].provider_id, "demo")
        self.assertEqual(layers[0].layer_id, "checkerboard")
        self.assertEqual(updates, 1)

        unregister()
        self.assertEqual(asyncio.run(registry.async_list_layers()), [])
        self.assertEqual(updates, 2)

    def test_rejects_duplicate_provider(self) -> None:
        registry = MapLayerRegistry()
        registry.async_register_provider(Provider())

        with self.assertRaises(DuplicateProviderError):
            registry.async_register_provider(Provider())

    def test_registers_multiple_providers(self) -> None:
        registry = MapLayerRegistry()
        registry.async_register_provider(Provider())
        registry.async_register_provider(
            Provider(
                provider_id="demo_alt",
                layers=[
                    metadata(
                        provider_id="demo_alt",
                        layer_id="stripes",
                        title="Demo Stripes",
                    )
                ],
            )
        )

        layers = asyncio.run(registry.async_list_layers())

        self.assertEqual(
            [(layer.provider_id, layer.layer_id) for layer in layers],
            [("demo", "checkerboard"), ("demo_alt", "stripes")],
        )

    def test_rejects_invalid_metadata(self) -> None:
        registry = MapLayerRegistry()
        registry.async_register_provider(
            Provider(layers=[metadata(projection="EPSG:4326")])
        )

        with self.assertRaises(MetadataValidationError):
            asyncio.run(registry.async_list_layers())

    def test_get_tile_uses_registered_provider(self) -> None:
        registry = MapLayerRegistry()
        registry.async_register_provider(Provider())

        tile = asyncio.run(
            registry.async_get_tile(
                "demo",
                "checkerboard",
                z=0,
                x=0,
                y=0,
                dimensions={},
                options={},
            )
        )

        self.assertEqual(tile.content, b"tile")
        self.assertEqual(tile.content_type, "image/png")


def metadata(**overrides: Any) -> MapLayerMetadata:
    """Return valid test metadata."""

    values = {
        "provider_id": "demo",
        "layer_id": "checkerboard",
        "title": "Demo Checkerboard",
        "kind": "xyz_tile",
        "projection": "EPSG:3857",
        "tile_scheme": "xyz",
        "tile_size": 256,
        "min_zoom": 0,
        "max_zoom": 4,
        "max_native_zoom": 4,
        "attribution": "Local demo fixture",
        "content_type": "image/png",
    }
    values.update(overrides)
    return MapLayerMetadata(**values)


class MapLayerDimensionTest(unittest.TestCase):
    """Timeline dimension behavior."""

    def test_metadata_serializes_time_dimension(self) -> None:
        layer = metadata(
            dimensions=LayerDimensions(
                time=TimeDimension(
                    values=["2026-06-29T12:00:00Z", "2026-06-29T12:05:00Z"],
                    default="2026-06-29T12:00:00Z",
                    refresh_interval_seconds=300,
                )
            )
        )

        self.assertEqual(
            layer.as_dict()["dimensions"]["time"],
            {
                "values": ["2026-06-29T12:00:00Z", "2026-06-29T12:05:00Z"],
                "default": "2026-06-29T12:00:00Z",
                "refresh_interval_seconds": 300,
            },
        )

    def test_rejects_unsupported_time_value(self) -> None:
        registry = MapLayerRegistry()
        registry.async_register_provider(
            Provider(
                layers=[
                    metadata(
                        dimensions=LayerDimensions(
                            time=TimeDimension(
                                values=[
                                    "2026-06-29T12:00:00Z",
                                    "2026-06-29T12:05:00Z",
                                ],
                                default="2026-06-29T12:00:00Z",
                            )
                        )
                    )
                ]
            )
        )

        with self.assertRaises(MetadataValidationError):
            asyncio.run(
                registry.async_get_tile(
                    "demo",
                    "checkerboard",
                    z=0,
                    x=0,
                    y=0,
                    dimensions={"time": "2026-06-29T12:10:00Z"},
                    options={},
                )
            )


if __name__ == "__main__":
    unittest.main()
