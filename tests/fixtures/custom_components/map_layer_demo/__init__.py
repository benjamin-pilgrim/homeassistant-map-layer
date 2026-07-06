"""Dev-only demo provider for Map Layer E2E smoke testing."""

from __future__ import annotations

from collections.abc import Mapping
import struct
from typing import Any
import zlib

from custom_components.map_layer import (
    MapLayerMetadata,
    TileResponse,
    async_get_registry,
)

from .const import DOMAIN


class DemoMapLayerProvider:
    """Provider that generates local checkerboard PNG tiles."""

    provider_id = "demo"

    async def async_list_layers(self) -> list[MapLayerMetadata]:
        """Return the demo layer metadata."""

        return [
            MapLayerMetadata(
                provider_id=self.provider_id,
                layer_id="checkerboard",
                title="Demo Checkerboard",
                kind="xyz_tile",
                projection="EPSG:3857",
                tile_scheme="xyz",
                tile_size=256,
                min_zoom=0,
                max_zoom=19,
                max_native_zoom=19,
                attribution="Local demo fixture",
                content_type="image/png",
            )
        ]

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
        """Return a generated PNG tile."""

        if layer_id != "checkerboard":
            return TileResponse(status=404)

        content = _render_checkerboard_png(z=z, x=x, y=y)
        return TileResponse(content=content, content_type="image/png")


async def async_setup(hass: Any, config: Mapping[str, Any]) -> bool:
    """Set up the demo provider package."""

    return True


async def async_setup_entry(hass: Any, entry: Any) -> bool:
    """Register the demo provider."""

    unregister = async_get_registry(hass).async_register_provider(DemoMapLayerProvider())
    entry.async_on_unload(unregister)
    return True


async def async_unload_entry(hass: Any, entry: Any) -> bool:
    """Unload the demo provider config entry."""

    return True


def _render_checkerboard_png(*, z: int, x: int, y: int) -> bytes:
    """Render a deterministic 256x256 RGB PNG."""

    size = 256
    cell = 32
    seed = (z * 37 + x * 17 + y * 11) % 128
    rows: list[bytearray] = []

    for py in range(size):
        row = bytearray()
        for px in range(size):
            checker = ((px // cell) + (py // cell)) % 2
            if checker:
                rgb = (40 + seed, 140, 220)
            else:
                rgb = (230, 235 - seed // 4, 90 + seed)
            row.extend(rgb)
        rows.append(row)

    _draw_label(rows, f"z{z} x{x} y{y}", x=10, y=10)

    raw = b"".join(b"\x00" + bytes(row) for row in rows)
    return b"".join(
        [
            b"\x89PNG\r\n\x1a\n",
            _png_chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)),
            _png_chunk(b"IDAT", zlib.compress(raw, 9)),
            _png_chunk(b"IEND", b""),
        ]
    )


_FONT: dict[str, tuple[str, ...]] = {
    " ": ("000", "000", "000", "000", "000", "000", "000"),
    "0": ("111", "101", "101", "101", "101", "101", "111"),
    "1": ("010", "110", "010", "010", "010", "010", "111"),
    "2": ("111", "001", "001", "111", "100", "100", "111"),
    "3": ("111", "001", "001", "111", "001", "001", "111"),
    "4": ("101", "101", "101", "111", "001", "001", "001"),
    "5": ("111", "100", "100", "111", "001", "001", "111"),
    "6": ("111", "100", "100", "111", "101", "101", "111"),
    "7": ("111", "001", "001", "010", "010", "100", "100"),
    "8": ("111", "101", "101", "111", "101", "101", "111"),
    "9": ("111", "101", "101", "111", "001", "001", "111"),
    "t": ("010", "010", "111", "010", "010", "010", "001"),
    "x": ("000", "101", "101", "010", "101", "101", "000"),
    "y": ("000", "101", "101", "111", "001", "001", "111"),
    "z": ("000", "111", "001", "010", "100", "111", "000"),
}


def _draw_label(rows: list[bytearray], text: str, *, x: int, y: int) -> None:
    """Draw a small bitmap coordinate label onto RGB rows."""

    scale = 4
    width = sum((len(_FONT.get(char, _FONT[" "])[0]) + 1) * scale for char in text)
    height = 7 * scale
    _fill_rect(rows, x - 5, y - 5, width + 6, height + 10, (0, 0, 0))

    cursor_x = x
    for char in text:
        glyph = _FONT.get(char, _FONT[" "])
        for gy, line in enumerate(glyph):
            for gx, value in enumerate(line):
                if value == "1":
                    _fill_rect(
                        rows,
                        cursor_x + gx * scale,
                        y + gy * scale,
                        scale,
                        scale,
                        (255, 255, 255),
                    )
        cursor_x += (len(glyph[0]) + 1) * scale


def _fill_rect(
    rows: list[bytearray], x: int, y: int, width: int, height: int, rgb: tuple[int, int, int]
) -> None:
    """Fill a rectangle in RGB row data."""

    for py in range(max(0, y), min(len(rows), y + height)):
        row = rows[py]
        for px in range(max(0, x), min(len(row) // 3, x + width)):
            offset = px * 3
            row[offset : offset + 3] = bytes(rgb)


def _png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    """Return one PNG chunk."""

    checksum = zlib.crc32(chunk_type)
    checksum = zlib.crc32(data, checksum)
    return (
        struct.pack(">I", len(data))
        + chunk_type
        + data
        + struct.pack(">I", checksum & 0xFFFFFFFF)
    )
