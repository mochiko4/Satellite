# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""FastAPI auth & rate-limit dependency."""

from fastapi import Depends, Header, HTTPException

from digant.api.auth import APIKeyManager
from digant.core.config import settings

_redis_pool = None


def _get_redis_pool():
    global _redis_pool
    if _redis_pool is None:
        try:
            from redis import ConnectionPool

            _redis_pool = ConnectionPool.from_url(
                settings.celery_broker_url, socket_connect_timeout=0.5, socket_timeout=0.5
            )
        except Exception:
            _redis_pool = None
    return _redis_pool


def get_key_manager() -> APIKeyManager:
    return APIKeyManager(_get_redis_pool())


async def require_api_key(
    x_api_key: str = Header(..., alias="X-API-Key"),
    manager: APIKeyManager = Depends(get_key_manager),
) -> str:
    if not manager.validate_key(x_api_key):
        raise HTTPException(status_code=401, detail="Invalid or missing API key.")

    if not manager.check_rate_limit(x_api_key):
        raise HTTPException(status_code=429, detail="Rate limit exceeded.")

    return manager.get_label(x_api_key)
