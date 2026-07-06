"""Tests for geographic tile bounds helpers."""

from __future__ import annotations

import unittest

from custom_components.map_layer.bounds import (
    bounds_as_list,
    normalize_bounds,
    tile_intersects_bounds,
)
from custom_components.map_layer.registry import MetadataValidationError


class MapLayerBoundsTest(unittest.TestCase):
    """Bounds normalization and tile intersection behavior."""

    def test_normalizes_leaflet_style_bounds(self) -> None:
        bounds = normalize_bounds([[10, -20], [30, 40]])

        self.assertEqual(bounds, ((10.0, -20.0), (30.0, 40.0)))
        self.assertEqual(bounds_as_list(bounds), [[10.0, -20.0], [30.0, 40.0]])

    def test_normalizes_object_bounds(self) -> None:
        bounds = normalize_bounds(
            {"south": "10", "west": "-20", "north": "30", "east": "40"}
        )

        self.assertEqual(bounds, ((10.0, -20.0), (30.0, 40.0)))

    def test_rejects_invalid_bounds(self) -> None:
        with self.assertRaises(MetadataValidationError):
            normalize_bounds([[30, -20], [10, 40]])

        with self.assertRaises(MetadataValidationError):
            normalize_bounds([[10, 40], [30, -20]])

    def test_tile_intersection(self) -> None:
        bounds = normalize_bounds([[0, 0], [85, 180]])

        self.assertTrue(tile_intersects_bounds(z=1, x=1, y=0, bounds=bounds))
        self.assertFalse(tile_intersects_bounds(z=1, x=0, y=0, bounds=bounds))
        self.assertFalse(tile_intersects_bounds(z=1, x=1, y=1, bounds=bounds))


if __name__ == "__main__":
    unittest.main()
