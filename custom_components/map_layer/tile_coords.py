"""XYZ tile coordinate helpers."""

from __future__ import annotations

import math

WEB_MERCATOR_MAX_LATITUDE = 85.0511287798066


def valid_tile_coordinates(*, z: int, y: int, min_zoom: int, max_zoom: int) -> bool:
    """Validate non-wrapping XYZ tile coordinates."""

    if z < min_zoom or z > max_zoom:
        return False
    if y < 0:
        return False
    limit = 2**z
    return y < limit


def wrap_x_coordinate(*, z: int, x: int) -> int:
    """Wrap XYZ x coordinates horizontally around the Web Mercator world."""

    return x % (2**z)


def xyz_tile_lon_lat_bounds(
    *, z: int, x: int, y: int
) -> tuple[float, float, float, float]:
    """Return lon/lat bounds for an XYZ tile as west, south, east, north."""

    limit = 2**z
    west = x / limit * 360.0 - 180.0
    east = (x + 1) / limit * 360.0 - 180.0
    north = _tile_y_to_lat(y, limit)
    south = _tile_y_to_lat(y + 1, limit)
    return (west, south, east, north)


def _tile_y_to_lat(y: int, limit: int) -> float:
    mercator = math.pi * (1 - 2 * y / limit)
    lat = math.degrees(math.atan(math.sinh(mercator)))
    return max(-WEB_MERCATOR_MAX_LATITUDE, min(WEB_MERCATOR_MAX_LATITUDE, lat))
