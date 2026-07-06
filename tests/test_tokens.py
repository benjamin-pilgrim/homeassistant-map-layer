"""Tests for opaque tile tokens."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
import unittest

from custom_components.map_layer.const import MAX_TOKEN_TTL_SECONDS
from custom_components.map_layer.tokens import TileTokenStore


class TileTokenStoreTest(unittest.TestCase):
    """Token store behavior."""

    def test_issues_opaque_scoped_token(self) -> None:
        now = datetime(2026, 6, 29, 12, 0, tzinfo=UTC)
        store = TileTokenStore(default_ttl_seconds=30)

        record = store.issue(
            provider_id="demo",
            layer_id="checkerboard",
            dimensions={"time": "2026-06-29T12:00:00Z"},
            options={"mode": "test"},
            bounds=[[10, -20], [30, 40]],
            user_id="user-1",
            now=now,
        )

        self.assertNotIn("demo", record.token)
        self.assertNotIn("checkerboard", record.token)
        self.assertEqual(record.provider_id, "demo")
        self.assertEqual(record.layer_id, "checkerboard")
        self.assertEqual(record.dimensions, {"time": "2026-06-29T12:00:00Z"})
        self.assertEqual(record.options, {"mode": "test"})
        self.assertEqual(record.bounds, ((10.0, -20.0), (30.0, 40.0)))
        self.assertEqual(record.bounds_list, [[10.0, -20.0], [30.0, 40.0]])
        self.assertEqual(record.user_id, "user-1")
        self.assertIs(store.get(record.token, now=now + timedelta(seconds=1)), record)

    def test_expires_token(self) -> None:
        now = datetime(2026, 6, 29, 12, 0, tzinfo=UTC)
        store = TileTokenStore(default_ttl_seconds=1)

        record = store.issue(provider_id="demo", layer_id="checkerboard", now=now)

        self.assertIsNotNone(store.get(record.token, now=now))
        self.assertIsNone(store.get(record.token, now=now + timedelta(seconds=1)))
        self.assertIsNone(store.get(record.token, now=now + timedelta(seconds=2)))

    def test_caps_ttl(self) -> None:
        now = datetime(2026, 6, 29, 12, 0, tzinfo=UTC)
        store = TileTokenStore()

        record = store.issue(
            provider_id="demo",
            layer_id="checkerboard",
            ttl_seconds=MAX_TOKEN_TTL_SECONDS + 100,
            now=now,
        )

        self.assertEqual(
            record.expires_at,
            now + timedelta(seconds=MAX_TOKEN_TTL_SECONDS),
        )

    def test_rejects_non_json_options(self) -> None:
        store = TileTokenStore()

        with self.assertRaises(TypeError):
            store.issue(
                provider_id="demo",
                layer_id="checkerboard",
                dimensions={"time": object()},
                options={"not_json": object()},
            )


if __name__ == "__main__":
    unittest.main()
