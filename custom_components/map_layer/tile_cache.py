"""Small runtime cache helpers for map-layer providers."""

from __future__ import annotations

from collections import OrderedDict
from collections.abc import Callable, Hashable
from dataclasses import dataclass
import time
from typing import Generic, TypeVar

K = TypeVar("K", bound=Hashable)
V = TypeVar("V")


@dataclass(frozen=True, slots=True)
class CacheEntry(Generic[V]):
    """A cached value with an absolute monotonic expiry."""

    value: V
    expires_at: float


class MemoryTileCache(Generic[K, V]):
    """Bounded in-memory TTL cache for provider runtime state.

    This cache is intentionally process-local. It is suitable for derived tile
    bytes, discovered frame lists, and small metadata lookups; it is not a
    persistent tile store.
    """

    def __init__(
        self,
        *,
        max_entries: int = 128,
        monotonic: Callable[[], float] = time.monotonic,
    ) -> None:
        """Initialize the cache."""

        if max_entries < 1:
            raise ValueError("max_entries must be positive")
        self._max_entries = max_entries
        self._monotonic = monotonic
        self._entries: OrderedDict[K, CacheEntry[V]] = OrderedDict()

    def get(self, key: K) -> V | None:
        """Return a cached value, or None when missing or expired."""

        now = self._monotonic()
        entry = self._entries.get(key)
        if entry is None:
            return None
        if entry.expires_at <= now:
            del self._entries[key]
            return None
        self._entries.move_to_end(key)
        return entry.value

    def set(self, key: K, value: V, *, ttl_seconds: int) -> None:
        """Cache a value for the given TTL."""

        if ttl_seconds < 1:
            raise ValueError("ttl_seconds must be positive")
        self._entries[key] = CacheEntry(
            value=value,
            expires_at=self._monotonic() + ttl_seconds,
        )
        self._entries.move_to_end(key)
        self.cleanup()
        while len(self._entries) > self._max_entries:
            self._entries.popitem(last=False)

    def cleanup(self) -> None:
        """Remove expired entries."""

        now = self._monotonic()
        expired = [key for key, entry in self._entries.items() if entry.expires_at <= now]
        for key in expired:
            del self._entries[key]

    def clear(self) -> None:
        """Remove all entries."""

        self._entries.clear()

    def __len__(self) -> int:
        """Return the number of currently stored entries."""

        self.cleanup()
        return len(self._entries)
