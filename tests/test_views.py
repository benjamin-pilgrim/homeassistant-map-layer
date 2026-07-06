"""Tests for map-layer HTTP view helpers."""

from __future__ import annotations

import unittest

from custom_components.map_layer.tile_coords import (
    valid_tile_coordinates,
    wrap_x_coordinate,
)


class MapLayerTileCoordinateTest(unittest.TestCase):
    """Tile coordinate validation and wrapping."""

    def test_wraps_x_coordinate_horizontally(self) -> None:
        self.assertEqual(wrap_x_coordinate(z=2, x=-2), 2)
        self.assertEqual(wrap_x_coordinate(z=2, x=-1), 3)
        self.assertEqual(wrap_x_coordinate(z=2, x=0), 0)
        self.assertEqual(wrap_x_coordinate(z=2, x=3), 3)
        self.assertEqual(wrap_x_coordinate(z=2, x=4), 0)
        self.assertEqual(wrap_x_coordinate(z=2, x=5), 1)

    def test_validates_y_without_rejecting_wrappable_x(self) -> None:
        self.assertTrue(valid_tile_coordinates(z=2, y=0, min_zoom=0, max_zoom=4))
        self.assertTrue(valid_tile_coordinates(z=2, y=3, min_zoom=0, max_zoom=4))
        self.assertFalse(valid_tile_coordinates(z=2, y=-1, min_zoom=0, max_zoom=4))
        self.assertFalse(valid_tile_coordinates(z=2, y=4, min_zoom=0, max_zoom=4))


if __name__ == "__main__":
    unittest.main()
