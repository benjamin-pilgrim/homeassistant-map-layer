#!/usr/bin/env python3
"""Smoke test a running Home Assistant map-layer dev instance."""

from __future__ import annotations

import base64
import hashlib
import json
import os
from pathlib import PurePosixPath
import secrets
import socket
import ssl
import struct
import sys
import time
from typing import Any
from urllib.error import HTTPError
from urllib.parse import urljoin, urlparse
from urllib.request import Request, urlopen


def main() -> int:
    """Run the E2E smoke test."""

    ha_url = os.environ.get("HA_URL", "http://localhost:8123").rstrip("/")
    token = os.environ.get("HA_TOKEN")
    if not token:
        print("HA_TOKEN is required", file=sys.stderr)
        return 2

    with HomeAssistantWebSocket(ha_url, token) as ws:
        layers = ws.call({"type": "map_layer/list_layers"})
        layer_keys = {
            (layer["provider_id"], layer["layer_id"])
            for layer in layers["layers"]
        }
        assert (
            "demo",
            "checkerboard",
        ) in layer_keys, "demo/checkerboard layer was not returned"
        assert (
            "demo_alt",
            "stripes",
        ) in layer_keys, "demo_alt/stripes layer was not returned"

        matching_layers = [
            layer
            for layer in layers["layers"]
            if layer["provider_id"] == "demo" and layer["layer_id"] == "checkerboard"
        ]
        assert (
            matching_layers[0]["dimensions"] == {}
        ), "demo/checkerboard should not advertise time dimensions"

        template = ws.call(
            {
                "type": "map_layer/get_tile_template",
                "provider_id": "demo",
                "layer_id": "checkerboard",
                "options": {},
                "ttl_seconds": 1,
            }
        )
        assert template["dimensions"] == {}

    tile_url = urljoin(
        ha_url,
        template["url_template"].replace("{z}", "0").replace("{x}", "0").replace(
            "{y}", "0"
        ),
    )

    status, content_type, body = fetch(tile_url)
    assert status == 200, f"expected tile status 200, got {status}"
    assert content_type.startswith("image/png"), content_type
    assert body.startswith(b"\x89PNG\r\n\x1a\n"), "tile is not a PNG"

    with HomeAssistantWebSocket(ha_url, token) as ws:
        alt_template = ws.call(
            {
                "type": "map_layer/get_tile_template",
                "provider_id": "demo_alt",
                "layer_id": "stripes",
                "options": {},
                "ttl_seconds": 1,
            }
        )
    alt_tile_url = urljoin(
        ha_url,
        alt_template["url_template"].replace("{z}", "0").replace("{x}", "0").replace(
            "{y}", "0"
        ),
    )
    status, content_type, body = fetch(alt_tile_url)
    assert status == 200, f"expected alt tile status 200, got {status}"
    assert content_type.startswith("image/png"), content_type
    assert body.startswith(b"\x89PNG\r\n\x1a\n"), "alt tile is not a PNG"

    card_status, card_content_type, card_body = fetch(
        urljoin(ha_url, "/api/map_layer/static/map-layer-card.js")
    )
    assert card_status == 200, f"expected card JS status 200, got {card_status}"
    assert "javascript" in card_content_type, card_content_type
    assert b'customElements.define("map-layer-card"' in card_body
    assert b'customElements.define("map-layer-map-card"' in card_body
    assert b"layer-toggle" in card_body
    assert b"opacity-slider" in card_body
    assert b"time-slider" in card_body
    assert b"global-time-slider" in card_body
    assert b"Map layer preview" in card_body

    time.sleep(1.2)
    status, _content_type, _body = fetch(tile_url, expected_error=True)
    assert status == 403, f"expected expired token status 403, got {status}"

    print("map_layer E2E smoke test passed")
    return 0


def fetch(url: str, *, expected_error: bool = False) -> tuple[int, str, bytes]:
    """Fetch a URL and return status/content-type/body."""

    request = Request(url, method="GET")
    try:
        with urlopen(request, timeout=10) as response:
            return (
                response.status,
                response.headers.get("Content-Type", ""),
                response.read(),
            )
    except HTTPError as err:
        if not expected_error:
            raise
        return err.code, err.headers.get("Content-Type", ""), err.read()


class HomeAssistantWebSocket:
    """Tiny stdlib websocket client for the Home Assistant API."""

    def __init__(self, ha_url: str, token: str) -> None:
        self.ha_url = ha_url
        self.token = token
        self._socket: socket.socket | ssl.SSLSocket | None = None
        self._next_id = 1

    def __enter__(self) -> "HomeAssistantWebSocket":
        self._connect()
        auth_required = self._recv_json()
        if auth_required.get("type") != "auth_required":
            raise RuntimeError(f"unexpected websocket greeting: {auth_required}")

        self._send_json({"type": "auth", "access_token": self.token})
        auth_result = self._recv_json()
        if auth_result.get("type") != "auth_ok":
            raise RuntimeError(f"websocket auth failed: {auth_result}")

        return self

    def __exit__(self, exc_type: object, exc: object, tb: object) -> None:
        if self._socket is not None:
            self._socket.close()
            self._socket = None

    def call(self, payload: dict[str, Any]) -> Any:
        """Send one command and return its result."""

        message_id = self._next_id
        self._next_id += 1
        self._send_json({"id": message_id, **payload})

        while True:
            response = self._recv_json()
            if response.get("id") != message_id:
                continue
            if response.get("type") == "result" and response.get("success"):
                return response.get("result")
            raise RuntimeError(f"websocket command failed: {response}")

    def _connect(self) -> None:
        parsed = urlparse(self.ha_url)
        secure = parsed.scheme == "https"
        host = parsed.hostname or "localhost"
        port = parsed.port or (443 if secure else 80)
        path = PurePosixPath(parsed.path or "/") / "api" / "websocket"
        raw_socket = socket.create_connection((host, port), timeout=10)
        self._socket = (
            ssl.create_default_context().wrap_socket(raw_socket, server_hostname=host)
            if secure
            else raw_socket
        )

        key = base64.b64encode(secrets.token_bytes(16)).decode()
        request = "\r\n".join(
            [
                f"GET {path} HTTP/1.1",
                f"Host: {host}:{port}",
                "Upgrade: websocket",
                "Connection: Upgrade",
                f"Sec-WebSocket-Key: {key}",
                "Sec-WebSocket-Version: 13",
                "\r\n",
            ]
        )
        self._socket.sendall(request.encode("ascii"))
        response = self._read_until(b"\r\n\r\n")
        if b" 101 " not in response.split(b"\r\n", 1)[0]:
            raise RuntimeError(response.decode("utf-8", "replace"))

        accept = base64.b64encode(
            hashlib.sha1(
                (key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode("ascii")
            ).digest()
        )
        if accept not in response:
            raise RuntimeError("websocket accept key mismatch")

    def _send_json(self, payload: dict[str, Any]) -> None:
        data = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        self._send_frame(data)

    def _recv_json(self) -> dict[str, Any]:
        return json.loads(self._recv_frame().decode("utf-8"))

    def _send_frame(self, payload: bytes) -> None:
        assert self._socket is not None
        header = bytearray([0x81])
        length = len(payload)
        if length < 126:
            header.append(0x80 | length)
        elif length < 65536:
            header.extend([0x80 | 126])
            header.extend(struct.pack(">H", length))
        else:
            header.extend([0x80 | 127])
            header.extend(struct.pack(">Q", length))

        mask = secrets.token_bytes(4)
        masked = bytes(byte ^ mask[index % 4] for index, byte in enumerate(payload))
        self._socket.sendall(bytes(header) + mask + masked)

    def _recv_frame(self) -> bytes:
        assert self._socket is not None
        first_two = self._read_exact(2)
        opcode = first_two[0] & 0x0F
        length = first_two[1] & 0x7F
        masked = bool(first_two[1] & 0x80)

        if length == 126:
            length = struct.unpack(">H", self._read_exact(2))[0]
        elif length == 127:
            length = struct.unpack(">Q", self._read_exact(8))[0]

        mask = self._read_exact(4) if masked else b""
        payload = self._read_exact(length)
        if masked:
            payload = bytes(byte ^ mask[index % 4] for index, byte in enumerate(payload))

        if opcode == 0x8:
            raise RuntimeError("websocket closed")
        if opcode == 0x9:
            self._send_pong(payload)
            return self._recv_frame()
        if opcode != 0x1:
            return self._recv_frame()
        return payload

    def _send_pong(self, payload: bytes) -> None:
        assert self._socket is not None
        self._socket.sendall(bytes([0x8A, len(payload)]) + payload)

    def _read_until(self, marker: bytes) -> bytes:
        data = bytearray()
        while marker not in data:
            data.extend(self._read_exact(1))
        return bytes(data)

    def _read_exact(self, length: int) -> bytes:
        assert self._socket is not None
        chunks = bytearray()
        while len(chunks) < length:
            chunk = self._socket.recv(length - len(chunks))
            if not chunk:
                raise RuntimeError("connection closed")
            chunks.extend(chunk)
        return bytes(chunks)


if __name__ == "__main__":
    raise SystemExit(main())
