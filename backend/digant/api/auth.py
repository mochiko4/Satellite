# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""API Key management & rate limiting (Redis primary + local in-memory fallback)."""

import hmac
import threading
import time
import uuid

from digant.core.config import settings


class APIKeyManager:
    """Supports Redis-backed keys (Docker/production) and env-based local keys."""

    _local_buckets: dict[str, tuple[int, int]] = {}
    _lock = threading.Lock()

    def __init__(self, redis_pool: object | None = None) -> None:
        self.redis = None
        if redis_pool is not None:
            try:
                from redis import Redis

                self.redis = Redis(connection_pool=redis_pool)  # type: ignore[arg-type]
            except Exception:
                self.redis = None

    def create_key(self, label: str, rate_limit_per_min: int = 60) -> str:
        key = str(uuid.uuid4())
        if self.redis is None:
            raise RuntimeError("Redis is required to persist dynamically created API keys.")
        self.redis.hset(
            f"apikey:{key}", mapping={"label": label, "rate_limit": rate_limit_per_min}
        )
        return key

    def _matches_env_key(self, key: str) -> bool:
        configured = settings.api_key
        if not configured:
            return False
        return hmac.compare_digest(key, configured)

    def validate_key(self, key: str) -> bool:
        if not key:
            return False
        if self._matches_env_key(key):
            return True
        if self.redis is not None:
            try:
                return bool(self.redis.exists(f"apikey:{key}"))
            except Exception:
                return False
        return False

    def check_rate_limit(self, key: str) -> bool:
        current_minute = int(time.time() // 60)
        if not self._matches_env_key(key) and self.redis is not None:
            try:
                rate_key = f"rate:{key}:{current_minute}"
                count = int(self.redis.incr(rate_key))
                if count == 1:
                    self.redis.expire(rate_key, 60)
                limit_val = self.redis.hget(f"apikey:{key}", "rate_limit")
                rate_limit = int(limit_val) if limit_val else settings.api_rate_limit_per_min
                return count <= rate_limit
            except Exception:
                pass

        # Local fixed-window fallback
        limit = max(1, settings.api_rate_limit_per_min)
        with self._lock:
            stored_min, count = self._local_buckets.get(key, (current_minute, 0))
            if stored_min != current_minute:
                stored_min, count = current_minute, 0
            count += 1
            self._local_buckets[key] = (stored_min, count)
            return count <= limit

    def get_label(self, key: str) -> str:
        if self._matches_env_key(key):
            return "server-proxy"
        if self.redis is not None:
            try:
                label = self.redis.hget(f"apikey:{key}", "label")
                if label:
                    return label.decode("utf-8") if isinstance(label, bytes) else str(label)
            except Exception:
                pass
        return "authorized"
