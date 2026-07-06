"""Tests for map-layer provider cache helpers."""

from __future__ import annotations

import unittest

from custom_components.map_layer import MemoryTileCache, xyz_tile_lon_lat_bounds


class Clock:
    """Controllable monotonic clock."""

    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


class MemoryTileCacheTest(unittest.TestCase):
    """In-memory tile cache behavior."""

    def test_returns_value_until_ttl_expires(self) -> None:
        clock = Clock()
        cache: MemoryTileCache[str, bytes] = MemoryTileCache(monotonic=clock)

        cache.set("tile", b"content", ttl_seconds=10)
        self.assertEqual(cache.get("tile"), b"content")

        clock.now = 10
        self.assertIsNone(cache.get("tile"))

    def test_evicts_oldest_entry_when_full(self) -> None:
        clock = Clock()
        cache: MemoryTileCache[str, bytes] = MemoryTileCache(
            max_entries=2, monotonic=clock
        )

        cache.set("a", b"a", ttl_seconds=10)
        cache.set("b", b"b", ttl_seconds=10)
        cache.get("a")
        cache.set("c", b"c", ttl_seconds=10)

        self.assertEqual(cache.get("a"), b"a")
        self.assertIsNone(cache.get("b"))
        self.assertEqual(cache.get("c"), b"c")


class TileBoundsTest(unittest.TestCase):
    """Web Mercator XYZ tile bounds behavior."""

    def test_world_tile_bounds(self) -> None:
        west, south, east, north = xyz_tile_lon_lat_bounds(z=0, x=0, y=0)

        self.assertEqual(west, -180)
        self.assertAlmostEqual(south, -85.0511287798066)
        self.assertEqual(east, 180)
        self.assertAlmostEqual(north, 85.0511287798066)

    def test_quadrant_tile_bounds(self) -> None:
        west, south, east, north = xyz_tile_lon_lat_bounds(z=1, x=1, y=1)

        self.assertEqual(west, 0)
        self.assertAlmostEqual(south, -85.0511287798066)
        self.assertEqual(east, 180)
        self.assertAlmostEqual(north, 0)


if __name__ == "__main__":
    unittest.main()
