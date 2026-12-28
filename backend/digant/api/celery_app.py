# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""DIGANT Celery application with daily 72-hour freshness check."""

import os

from celery import Celery

redis_url = os.getenv("CELERY_BROKER_URL", "redis://localhost:6379/0")

celery_app = Celery(
    "digant_tasks", broker=redis_url, backend=redis_url, include=["digant.api.tasks"]
)

celery_app.conf.update(
    task_serializer="json",
    accept_content=["json"],
    result_serializer="json",
    timezone="UTC",
    enable_utc=True,
    task_track_started=True,
    beat_schedule={
        "check-tle-freshness-daily": {
            "task": "digant.api.tasks.scheduled_sync_task",
            "schedule": 86400.0,  # once per day; only downloads if data >= 72h old
        },
        "run-watchlist-screening-every-5-minutes": {
            "task": "digant.api.tasks.watchlist_screening_task",
            "schedule": 300.0,
        },
    },
)
