# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""Structured alert logging and optional webhook dispatcher."""

import json
import logging
import urllib.request
from typing import Any

from digant.monitoring.watchlist import WatchlistAlert


class AlertDispatcher:
    def __init__(self, webhook_url: str | None = None) -> None:
        self.webhook_url = webhook_url
        self.logger = logging.getLogger("digant.alerting")

    def dispatch(self, alert: WatchlistAlert) -> None:
        if alert.alert_level == "ACTION":
            text = "DIGANT ALERT: ACTION REQUIRED"
        elif alert.alert_level == "MONITOR":
            text = "DIGANT ALERT: MONITOR REQUIRED"
        else:
            text = "DIGANT ALERT: NOMINAL"

        payload: dict[str, Any] = {
            "text": text,
            "asset": alert.asset_norad_id,
            "pc": alert.pc,
            "tca": alert.conjunction.tca.isoformat(),
            "miss_distance_km": alert.conjunction.miss_distance_km,
        }
        self.logger.info("Watchlist Alert Dispatched", extra={"payload": payload})

        if self.webhook_url:
            try:
                data = json.dumps(payload).encode("utf-8")
                req = urllib.request.Request(
                    self.webhook_url,
                    data=data,
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=10) as response:
                    if response.status not in (200, 201, 204):
                        self.logger.error(
                            f"Failed to post to webhook: {response.status}"
                        )
            except Exception as e:
                self.logger.exception(f"Error posting alert to webhook: {e}")
