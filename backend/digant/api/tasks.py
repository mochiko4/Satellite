# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""DIGANT Background Tasks (Celery + SQLite local fallback)."""

import logging
import os
from datetime import UTC, datetime
from typing import Any

from digant.conjunction.assessor import ConjunctionAssessor
from digant.core.config import settings
from digant.core.utils import default_covariance, tle_to_initial_state
from digant.data.cache import CacheManager
from digant.data.noaa import NOAASolarFluxFetcher
from digant.data.scheduler import run_scheduled_sync
from digant.data.spacetrack import SpaceTrackFetcher
from digant.physics.factory import PropagatorFactory
from digant.risk.calculator import RiskCalculator

from .celery_app import celery_app

logger = logging.getLogger("digant.tasks")


@celery_app.task(bind=True)  # type: ignore
def scheduled_sync_task(self: Any, force: bool = False) -> dict[str, Any]:
    """Daily task that refreshes Space-Track + NOAA only if data is >= 72h old."""
    return run_scheduled_sync(force=force, recompute_conjunctions=True)


@celery_app.task(bind=True)  # type: ignore
def watchlist_screening_task(self: Any) -> None:
    from digant.monitoring.alerting import AlertDispatcher
    from digant.monitoring.watchlist import WatchlistMonitor

    cache = CacheManager()
    assets_str = os.getenv("DIGANT_WATCHLIST_ASSETS", settings.watchlist_assets)
    assets = [a.strip() for a in assets_str.split(",") if a.strip()]
    for row in cache.get_watchlist():
        if row["sat_id"] not in assets:
            assets.append(row["sat_id"])
    if not assets:
        return

    monitor = WatchlistMonitor(assets=assets, cache=cache)
    alerts = monitor.get_alerts()
    dispatcher = AlertDispatcher(webhook_url=settings.slack_webhook_url or None)

    for alert in alerts:
        cache.log_alert(
            asset_norad_id=alert.asset_norad_id,
            secondary_id=alert.conjunction.secondary_id,
            tca=alert.conjunction.tca,
            miss_distance_km=alert.conjunction.miss_distance_km,
            pc=alert.pc,
            alert_level=alert.alert_level,
        )
        if alert.alert_level in ("ACTION", "MONITOR"):
            dispatcher.dispatch(alert)


def execute_fleet_screening_sync(
    primary_id: str,
    secondary_ids: list[str],
    cache: CacheManager | None = None,
    progress_cb: Any = None,
    look_ahead_hours: float = 72.0,
    screening_distance_km: float = 5.0,
) -> dict[str, Any]:
    """Reusable real fleet screening implementation starting from current UTC time."""
    store = cache or CacheManager()
    if progress_cb:
        progress_cb({"status": "Loading TLE records..."})

    tle_fetcher = SpaceTrackFetcher(
        username=settings.spacetrack_user,
        password=settings.spacetrack_pass,
        cache=store,
    )
    flux_fetcher = NOAASolarFluxFetcher(cache=store)

    all_ids = [primary_id] + list(secondary_ids)
    records = {r.sat_id: r for r in tle_fetcher.fetch(sat_ids=all_ids)}
    try:
        flux = flux_fetcher.get_current_f107()
    except Exception:
        flux = 150.0

    if primary_id not in records:
        return {"status": "failed", "error": f"Primary satellite {primary_id} not found in saved catalog."}

    if progress_cb:
        progress_cb({"status": "Building physics propagators..."})

    primary_tle = records[primary_id]
    primary_state = tle_to_initial_state(primary_tle)
    primary_prop = PropagatorFactory.build(primary_tle, solar_flux=flux)
    primary_cov = default_covariance(primary_id, sigma_km=settings.default_sigma_km)

    secondaries_data = []
    for sid in secondary_ids:
        if sid == primary_id or sid not in records:
            continue
        tle = records[sid]
        secondaries_data.append(
            (
                tle_to_initial_state(tle),
                default_covariance(sid, sigma_km=settings.default_sigma_km),
                PropagatorFactory.build(tle, solar_flux=flux),
            )
        )

    if progress_cb:
        progress_cb({"status": f"Screening {len(secondaries_data)} objects over next {look_ahead_hours:.0f}h..."})

    assessor = ConjunctionAssessor(screening_distance_km=screening_distance_km)
    events = assessor.find_conjunctions(
        primary_state,
        primary_cov,
        primary_prop,
        secondaries_data,
        look_ahead_hours=look_ahead_hours,
        start_epoch=datetime.now(UTC),
    )

    if progress_cb:
        progress_cb({"status": "Calculating Foster 2D Pc..."})

    calculator = RiskCalculator(hard_body_radius_m=20.0)
    results: list[dict[str, Any]] = []
    for e in events:
        res = calculator.compute_pc(e)
        results.append(
            {
                "primary_id": e.primary_id,
                "secondary_id": e.secondary_id,
                "tca": e.tca.isoformat(),
                "miss_distance_km": e.miss_distance_km,
                "rel_velocity_km_s": e.relative_velocity_km_s,
                "pc": res.pc,
                "max_pc": res.max_pc,
                "warning_level": res.warning_level,
            }
        )
    results.sort(key=lambda x: float(x["pc"]), reverse=True)
    return {
        "status": "completed",
        "events_found": len(results),
        "objects_screened": len(secondaries_data),
        "data_is_stale": bool(tle_fetcher.last_fetch_meta.get("is_stale")),
        "data_timestamp": tle_fetcher.last_fetch_meta.get("data_timestamp"),
        "results": results,
    }


@celery_app.task(bind=True)  # type: ignore
def run_fleet_screening(
    self: Any, primary_id: str, secondary_ids: list[str]
) -> dict[str, Any]:
    return execute_fleet_screening_sync(
        primary_id,
        secondary_ids,
        progress_cb=lambda meta: self.update_state(state="PROGRESS", meta=meta),
    )
