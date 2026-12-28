# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""
72-Hour Automatic Update Scheduler & Real High-Risk Screening Service
=====================================================================
Checks once per day (configurable via DIGANT_SYNC_CHECK_INTERVAL_HOURS).
If stored real TLE/solar data is >= 72 hours old (or past `next_update`),
downloads fresh Space-Track + NOAA data, validates before atomic swap,
recalculates next-72h close approaches starting from current UTC time,
persists `last_updated` and `next_update`, and retries failures with
Space-Track-safe backoff (1h -> 2h -> 4h, capped at 4 retries/day).
"""

from __future__ import annotations

import logging
import threading
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import numpy as np

from digant.conjunction.assessor import ConjunctionAssessor
from digant.conjunction.spatial_index import KDTreeSpatialIndex
from digant.core.config import settings
from digant.core.models import TLERecord
from digant.core.utils import default_covariance, tle_to_initial_state
from digant.data.cache import CacheManager
from digant.data.noaa import NOAASolarFluxFetcher
from digant.data.spacetrack import SpaceTrackFetcher, seed_from_snapshot_if_empty
from digant.physics.sgp4_propagator import SGP4Propagator
from digant.risk.calculator import RiskCalculator

logger = logging.getLogger("digant.scheduler")

# Space-Track-safe retry backoff delays in minutes (never hammers API)
_RETRY_BACKOFF_MINUTES = [60, 120, 240, 360]


def _parse_iso_utc(raw: str | None) -> datetime | None:
    if not raw:
        return None
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        return dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt.astimezone(UTC)
    except ValueError:
        return None


def compute_real_high_risk_conjunctions(
    cache: CacheManager,
    look_ahead_hours: float = 72.0,
    screening_distance_km: float = 5.0,
    max_sats: int = 250,
    step_seconds: float = 120.0,
    hard_body_radius_m: float = 20.0,
    start_epoch: datetime | None = None,
) -> list[dict[str, Any]]:
    """
    Compute real 72-hour close approaches starting from `start_epoch` (defaults to now UTC)
    using a velocity-aware wide first-pass KD-Tree filter across the catalog, followed by
    exact orbit-aware TCA refinement and Foster 2D Pc calculation.
    """
    records = cache.get_all_tles(allow_stale=True)
    if len(records) < 2:
        return []

    # Prioritize watchlist assets + active LEO objects, capped for bounded runtime
    watchlist_ids = {row["sat_id"] for row in cache.get_watchlist()}
    if settings.watchlist_assets:
        for aid in settings.watchlist_assets.split(","):
            if aid.strip():
                watchlist_ids.add(aid.strip())

    def _sort_key(r: TLERecord) -> tuple[int, float]:
        is_watched = 0 if r.sat_id in watchlist_ids else 1
        return (is_watched, abs(r.mean_motion_rev_per_day - 15.0))

    selected = sorted(records, key=_sort_key)[:max_sats]
    n_sats = len(selected)
    t0 = start_epoch if start_epoch is not None else datetime.now(UTC)
    if t0.tzinfo is None:
        t0 = t0.replace(tzinfo=UTC)
    t_end = t0 + timedelta(hours=look_ahead_hours)

    # Sample coarsely with a velocity-aware broad radius so fast passes are caught
    n_steps = max(2, int(look_ahead_hours * 3600.0 / step_seconds) + 1)
    epochs = [t0 + timedelta(seconds=i * step_seconds) for i in range(n_steps)]
    max_rel_speed_km_s = 16.0
    broad_radius_km = screening_distance_km + 0.5 * max_rel_speed_km_s * step_seconds * 1.15 + 5.0

    props: list[SGP4Propagator] = []
    states = []
    positions = np.full((n_steps, n_sats, 3), 1e9, dtype=np.float64)

    for idx, tle in enumerate(selected):
        try:
            prop = SGP4Propagator.from_tle(tle)
            st = tle_to_initial_state(tle)
            seq = prop.propagate_sequence(st, epochs)
            props.append(prop)
            states.append(st)
            positions[:, idx, :] = np.array([s.r for s in seq], dtype=np.float64)
        except Exception:
            props.append(SGP4Propagator.from_tle(tle))
            states.append(tle_to_initial_state(tle))
            positions[:, idx, :] = 1e9

    # Pairwise candidate window detection via KD-Tree at every timestep
    candidate_windows: dict[tuple[int, int], tuple[datetime, datetime]] = {}
    candidate_min_dist: dict[tuple[int, int], float] = {}
    for t_idx, epoch in enumerate(epochs):
        pts = positions[t_idx]
        valid_mask = np.all(np.isfinite(pts) & (np.abs(pts) < 1e8), axis=1)
        valid_indices = np.where(valid_mask)[0]
        if len(valid_indices) < 2:
            continue
        tree = KDTreeSpatialIndex(pts[valid_indices])
        pairs = tree._tree.query_pairs(r=broad_radius_km)
        for a_loc, b_loc in pairs:
            i = int(valid_indices[a_loc])
            j = int(valid_indices[b_loc])
            if i > j:
                i, j = j, i
            key = (i, j)
            dist_km = float(np.linalg.norm(positions[t_idx, i] - positions[t_idx, j]))
            if key not in candidate_windows:
                candidate_windows[key] = (epoch, epoch)
                candidate_min_dist[key] = dist_km
            else:
                lo, hi = candidate_windows[key]
                candidate_windows[key] = (min(lo, epoch), max(hi, epoch))
                if dist_km < candidate_min_dist[key]:
                    candidate_min_dist[key] = dist_km

    # Refine candidate pairs with exact orbit-aware TCA finder
    assessor = ConjunctionAssessor(
        screening_distance_km=screening_distance_km,
        tca_time_step_s=step_seconds,
    )
    risk_calc = RiskCalculator(hard_body_radius_m=hard_body_radius_m)
    sync_status = cache.get_sync_status()
    tle_last_updated = sync_status.get("last_updated")

    results: list[dict[str, Any]] = []
    # Rank candidates by closest sampled distance before bounding to 250 pairs
    ranked_candidates = sorted(
        candidate_windows.items(),
        key=lambda item: candidate_min_dist[item[0]],
    )[:250]
    for (i, j), (lo, hi) in ranked_candidates:
        p_tle, s_tle = selected[i], selected[j]
        p_prop, s_prop = props[i], props[j]
        p_state, s_state = states[i], states[j]
        p_cov = default_covariance(p_tle.sat_id, sigma_km=settings.default_sigma_km)
        s_cov = default_covariance(s_tle.sat_id, sigma_km=settings.default_sigma_km)

        margin = timedelta(seconds=step_seconds)
        w_lo = max(t0, lo - margin)
        w_hi = min(t_end, hi + margin)
        if w_hi <= w_lo:
            continue

        tca_res = assessor.tca_finder.find_tca(
            p_state, p_prop, s_state, s_prop, w_lo, w_hi
        )
        if not tca_res:
            continue
        tca_epoch, miss_km = tca_res
        if miss_km > screening_distance_km:
            continue

        try:
            p_tca = p_prop.propagate_to(p_state, tca_epoch)
            s_tca = s_prop.propagate_to(s_state, tca_epoch)
        except Exception:
            continue
        v_rel = float(np.linalg.norm(p_tca.v - s_tca.v))

        from digant.core.models import ConjunctionEvent

        ev = ConjunctionEvent(
            primary_id=p_tle.sat_id,
            secondary_id=s_tle.sat_id,
            tca=tca_epoch,
            miss_distance_km=miss_km,
            relative_velocity_km_s=v_rel,
            primary_state=p_tca,
            secondary_state=s_tca,
            primary_covariance=p_cov,
            secondary_covariance=s_cov,
        )
        res = risk_calc.compute_pc(ev)
        results.append(
            {
                "primary_id": p_tle.sat_id,
                "primary_name": p_tle.name,
                "secondary_id": s_tle.sat_id,
                "secondary_name": s_tle.name,
                "tca": tca_epoch.isoformat(),
                "miss_distance_km": float(miss_km),
                "rel_velocity_km_s": v_rel,
                "pc": float(res.pc),
                "max_pc": float(res.max_pc),
                "warning_level": res.warning_level,
                "hard_body_radius_m": hard_body_radius_m,
            }
        )

    results.sort(key=lambda r: (-float(r["pc"]), float(r["miss_distance_km"])))
    run_id = str(uuid.uuid4())
    now = datetime.now(UTC)
    cache.save_high_risk_conjunctions(
        run_id=run_id,
        computed_at=now,
        window_start=t0,
        window_end=t_end,
        items=results,
        tle_last_updated=tle_last_updated,
    )
    cache.set_sync_meta_bulk(
        {
            "high_risk_computed_at": now.isoformat(),
            "high_risk_count": str(len(results)),
        }
    )
    return results


def is_refresh_due(cache: CacheManager, now: datetime | None = None) -> bool:
    """Return True if stored real data is missing or >= sync_interval_hours old."""
    current = now or datetime.now(UTC)
    if cache.count_tles() == 0:
        return True
    status = cache.get_sync_status()
    last_updated = _parse_iso_utc(status.get("last_updated"))
    if last_updated is None:
        return True
    age_hours = (current - last_updated).total_seconds() / 3600.0
    if age_hours >= settings.sync_interval_hours:
        return True
    next_update = _parse_iso_utc(status.get("next_update"))
    if next_update is not None and current >= next_update:
        return True
    return False


def run_scheduled_sync(
    cache: CacheManager | None = None,
    force: bool = False,
    recompute_conjunctions: bool = True,
) -> dict[str, Any]:
    """
    Execute one scheduled check:
    - If not forced and data age < 72h, skip download (respecting Space-Track limits).
    - Otherwise fetch fresh TLEs + NOAA solar flux, validate & atomically swap ONLY on success.
    - On failure, keep last real data untouched and schedule a safe retry backoff.
    - Recalculate next-72h close approaches from current UTC time.
    """
    store = cache or CacheManager()
    now = datetime.now(UTC)
    store.set_sync_meta("last_check_at", now.isoformat())

    # Ensure real snapshot seed exists if DB is completely empty
    if store.count_tles() == 0:
        default_seed = (
            Path(settings.seed_tle_path)
            if settings.seed_tle_path
            else Path(__file__).resolve().parents[3] / "public" / "data" / "active.txt"
        )
        seed_from_snapshot_if_empty(store, default_seed)

    if not force and not is_refresh_due(store, now=now):
        status = store.get_sync_status()
        logger.info(
            f"Scheduled check: data is fresh (last_updated={status.get('last_updated')}, "
            f"next_update={status.get('next_update')}). Skipping download."
        )
        return {"action": "skipped_fresh", "status": status}

    store.set_sync_meta("last_attempt_at", now.isoformat())
    prev_failures = store.get_sync_status().get("consecutive_failures", 0)

    tle_fetcher = SpaceTrackFetcher(
        username=settings.spacetrack_user,
        password=settings.spacetrack_pass,
        cache=store,
        cache_ttl_hours=settings.sync_interval_hours,
    )
    flux_fetcher = NOAASolarFluxFetcher(cache=store)

    tle_error: str | None = None
    flux_error: str | None = None
    updated_count = store.count_tles()
    f107_value: float | None = None

    try:
        records = tle_fetcher.fetch(sat_ids=None, force_refresh=True, strict=True)
        if not records:
            raise ValueError("Space-Track returned an empty catalog.")
        updated_count = store.replace_catalog_atomic(records)
        store.cache.set if False else store.set(
            "spacetrack_bulk_leo", "fresh", settings.sync_interval_hours * 3600.0
        )
    except Exception as err:
        tle_error = str(err)
        logger.warning(f"Scheduled Space-Track refresh failed: {tle_error}")

    try:
        flux_records = flux_fetcher.fetch(force_refresh=True, strict=True)
        if flux_records:
            f107_value = flux_records[0].f10_7
            store.set_sync_meta_bulk(
                {
                    "solar_flux_f107": str(f107_value),
                    "solar_flux_updated_at": flux_records[0].fetched_at.isoformat(),
                }
            )
    except Exception as err:
        flux_error = str(err)
        logger.warning(f"Scheduled NOAA F10.7 refresh failed: {flux_error}")

    if tle_error is None:
        next_update = now + timedelta(hours=settings.sync_interval_hours)
        store.set_sync_meta_bulk(
            {
                "last_updated": now.isoformat(),
                "next_update": next_update.isoformat(),
                "last_status": "updated" if flux_error is None else "partial_noaa_failed",
                "last_error": flux_error or "",
                "consecutive_failures": "0",
                "data_source": "spacetrack",
                "record_count": str(updated_count),
            }
        )
        action = "updated"
    else:
        failures = prev_failures + 1
        backoff_min = _RETRY_BACKOFF_MINUTES[
            min(failures - 1, len(_RETRY_BACKOFF_MINUTES) - 1)
        ]
        retry_at = now + timedelta(minutes=backoff_min)
        store.set_sync_meta_bulk(
            {
                "next_update": retry_at.isoformat(),
                "last_status": "retry_scheduled",
                "last_error": f"TLE refresh failed: {tle_error}"
                + (f"; NOAA failed: {flux_error}" if flux_error else ""),
                "consecutive_failures": str(failures),
            }
        )
        action = "retry_scheduled"

    high_risk_count = 0
    if recompute_conjunctions and store.count_tles() >= 2:
        try:
            items = compute_real_high_risk_conjunctions(
                cache=store,
                look_ahead_hours=72.0,
                screening_distance_km=settings.screening_dist_km,
            )
            high_risk_count = len(items)
        except Exception as err:
            logger.exception(f"High-risk 72h recomputation failed: {err}")

    return {
        "action": action,
        "high_risk_count": high_risk_count,
        "status": store.get_sync_status(),
    }


class BackgroundSyncScheduler:
    """
    Lightweight daemon thread inside FastAPI so the 72-hour auto-update works
    even when nobody has the website open and without requiring Docker/Redis.
    """

    def __init__(self, cache: CacheManager | None = None):
        self.cache = cache or CacheManager()
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop_event.clear()
        self._thread = threading.Thread(
            target=self._run_loop, name="digant-72h-scheduler", daemon=True
        )
        self._thread.start()
        logger.info(
            f"Started background 72h auto-update scheduler "
            f"(check every {settings.sync_check_interval_hours}h, refresh at {settings.sync_interval_hours}h)."
        )

    def stop(self) -> None:
        self._stop_event.set()
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=5.0)

    def _run_loop(self) -> None:
        # Check shortly after boot, then once every sync_check_interval_hours (default 24h)
        while not self._stop_event.is_set():
            try:
                run_scheduled_sync(cache=self.cache, force=False, recompute_conjunctions=True)
            except Exception as exc:
                logger.exception(f"Background sync cycle failed: {exc}")
            # If retrying after failure, wake up sooner according to next_update (min 5 min)
            status = self.cache.get_sync_status()
            wait_seconds = max(300.0, settings.sync_check_interval_hours * 3600.0)
            if status.get("last_status") == "retry_scheduled":
                next_dt = _parse_iso_utc(status.get("next_update"))
                if next_dt:
                    delta = (next_dt - datetime.now(UTC)).total_seconds()
                    wait_seconds = max(300.0, min(wait_seconds, delta))
            self._stop_event.wait(timeout=wait_seconds)
