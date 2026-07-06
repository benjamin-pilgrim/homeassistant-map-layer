"""Geographic bounds helpers for tile template scopes."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from math import atan, degrees, pi, sinh
from typing import Any

from .registry import MetadataValidationError

WEB_MERCATOR_MAX_LAT = 85.05112878

LatLngBounds = tuple[tuple[float, float], tuple[float, float]]


def normalize_bounds(value: Any) -> LatLngBounds:
    """Normalize Leaflet-style or object bounds to southwest/northeast pairs."""

    if isinstance(value, Mapping):
        try:
            south = float(value["south"])
            west = float(value["west"])
            north = float(value["north"])
            east = float(value["east"])
        except (KeyError, TypeError, ValueError) as err:
            raise MetadataValidationError(
                "bounds must include numeric south, west, north, and east values"
            ) from err
    elif isinstance(value, Sequence) and not isinstance(value, (str, bytes)):
        try:
            southwest, northeast = value
            south = float(southwest[0])
            west = float(southwest[1])
            north = float(northeast[0])
            east = float(northeast[1])
        except (TypeError, ValueError, IndexError) as err:
            raise MetadataValidationError(
                "bounds must be [[south, west], [north, east]]"
            ) from err
    else:
        raise MetadataValidationError(
            "bounds must be [[south, west], [north, east]] or an object"
        )

    if not (
        -WEB_MERCATOR_MAX_LAT <= south <= WEB_MERCATOR_MAX_LAT
        and -WEB_MERCATOR_MAX_LAT <= north <= WEB_MERCATOR_MAX_LAT
        and -180 <= west <= 180
        and -180 <= east <= 180
    ):
        raise MetadataValidationError(
            "bounds are outside EPSG:3857 latitude/longitude limits"
        )
    if south > north:
        raise MetadataValidationError("bounds south must be less than or equal to north")
    if west > east:
        raise MetadataValidationError("bounds west must be less than or equal to east")

    return ((south, west), (north, east))


def bounds_as_list(bounds: LatLngBounds) -> list[list[float]]:
    """Return bounds as a websocket/Leaflet-safe list."""

    return [[bounds[0][0], bounds[0][1]], [bounds[1][0], bounds[1][1]]]


def tile_intersects_bounds(*, z: int, x: int, y: int, bounds: LatLngBounds) -> bool:
    """Return whether an XYZ tile intersects normalized geographic bounds."""

    tile_bounds = tile_lat_lng_bounds(z=z, x=x, y=y)
    (south, west), (north, east) = bounds
    (tile_south, tile_west), (tile_north, tile_east) = tile_bounds

    return not (
        tile_east <= west
        or tile_west >= east
        or tile_north <= south
        or tile_south >= north
    )


def tile_lat_lng_bounds(*, z: int, x: int, y: int) -> LatLngBounds:
    """Return the geographic bounds of an XYZ tile in EPSG:3857."""

    tiles = 2**z
    west = x / tiles * 360.0 - 180.0
    east = (x + 1) / tiles * 360.0 - 180.0
    north = _tile_y_to_lat(y, tiles)
    south = _tile_y_to_lat(y + 1, tiles)
    return ((south, west), (north, east))


def _tile_y_to_lat(y: int, tiles: int) -> float:
    return degrees(atan(sinh(pi * (1 - 2 * y / tiles))))
