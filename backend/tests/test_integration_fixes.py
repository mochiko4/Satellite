# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""
Tests verifying all Step 3 (accuracy & security) and Step 4 (72-hour auto-update) fixes.
"""

from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import patch

import numpy as np
import pytest
from fastapi.testclient import TestClient

from digant.api.main import app
from digant.conjunction.assessor import ConjunctionAssessor
from digant.conjunction.tca_finder import TCARefinementEngine
from digant.core.config import settings
from digant.core.exceptions import DataFetchError
from digant.core.models import StateVector, TLERecord
from digant.data.cache import CacheManager
from digant.data.scheduler import is_refresh_due, run_scheduled_sync
from digant.data.spacetrack import SpaceTrackFetcher, seed_from_snapshot_if_empty


class _FastCrossingPropagator:
    def __init__(self, r0: np.ndarray, v: np.ndarray):
        self.r0 = r0
        self.v = v

    def propagate_to(self, state: StateVector, target_epoch: datetime) -> StateVector:
        dt = (target_epoch - state.epoch).total_seconds()
        return StateVector(
            r=self.r0 + self.v * dt,
            v=self.v,
            epoch=target_epoch,
            sat_id=state.sat_id,
        )

    def propagate_sequence(
        self, state: StateVector, epochs: list[datetime]
    ) -> list[StateVector]:
        return [self.propagate_to(state, e) for e in epochs]


def test_spacetrack_never_generates_mock_tles_without_cache(tmp_path: Path):
    cache = CacheManager(db_path=tmp_path / "empty.db")
    fetcher = SpaceTrackFetcher(username="", password="", cache=cache)
    with pytest.raises(DataFetchError):
        fetcher.fetch(sat_ids=["25544"])


def test_spacetrack_falls_back_to_last_saved_real_tle(tmp_path: Path):
    cache = CacheManager(db_path=tmp_path / "fallback.db")
    old_time = datetime.now(UTC) - timedelta(hours=100)
    real_tle = TLERecord(
        sat_id="25544",
        name="ISS (ZARYA)",
        line1="1 25544U 98067A   23284.14444444  .00016715  00000-0  30046-3 0  9997",
        line2="2 25544  51.6416 122.9930 0004901 329.8058 116.7325 15.50379301420131",
        epoch=old_time,
        fetched_at=old_time,
        mean_motion_rev_per_day=15.5,
    )
    cache.cache_tle(real_tle)

    fetcher = SpaceTrackFetcher(username="", password="", cache=cache)
    records = fetcher.fetch(sat_ids=["25544"])
    assert len(records) == 1
    assert records[0].sat_id == "25544"
    assert "MOCK" not in records[0].name
    assert fetcher.last_fetch_meta["is_stale"] is True
    assert fetcher.last_fetch_meta["used_fallback"] is True


def test_broad_screening_radius_scales_with_relative_speed():
    assessor = ConjunctionAssessor(
        screening_distance_km=5.0,
        tca_time_step_s=30.0,
        max_rel_speed_km_s=16.0,
    )
    # Must be strictly wider than the 5 km fine threshold so fast passes are caught
    assert assessor.broad_screening_radius_km() > 200.0


def test_tca_finder_uses_dense_orbit_aware_sampling():
    engine = TCARefinementEngine(tolerance_seconds=0.1, samples_per_orbit=36)
    epoch = datetime.now(UTC)
    # Two satellites crossing at dt = 15s (between typical 30s samples)
    p_state = StateVector(np.array([-112.5, 0.0, 0.0]), np.array([7.5, 0.0, 0.0]), epoch, "1")
    s_state = StateVector(np.array([0.0, -112.5, 0.0]), np.array([0.0, 7.5, 0.0]), epoch, "2")
    p_prop = _FastCrossingPropagator(p_state.r, p_state.v)
    s_prop = _FastCrossingPropagator(s_state.r, s_state.v)

    tca_res = engine.find_tca(
        p_state, p_prop, s_state, s_prop, epoch, epoch + timedelta(hours=3)  # type: ignore[arg-type]
    )
    assert tca_res is not None
    tca, miss = tca_res
    assert abs((tca - epoch).total_seconds() - 15.0) < 0.5
    assert miss < 1.0


def test_scheduler_72h_freshness_and_atomic_fallback(tmp_path: Path):
    cache = CacheManager(db_path=tmp_path / "sched.db")
    seed_file = Path(__file__).resolve().parents[2] / "public" / "data" / "active.txt"
    seeded = seed_from_snapshot_if_empty(cache, seed_file)
    assert len(seeded) > 100

    # Mark as freshly updated -> scheduled sync must skip download
    now = datetime.now(UTC)
    cache.set_sync_meta_bulk(
        {
            "last_updated": now.isoformat(),
            "next_update": (now + timedelta(hours=72)).isoformat(),
        }
    )
    assert is_refresh_due(cache, now=now) is False
    res_skip = run_scheduled_sync(cache=cache, force=False, recompute_conjunctions=False)
    assert res_skip["action"] == "skipped_fresh"

    # Simulate failed refresh when due -> old real records remain intact & retry scheduled
    with patch("digant.data.scheduler.SpaceTrackFetcher.fetch", side_effect=DataFetchError("network down")):
        res_fail = run_scheduled_sync(cache=cache, force=True, recompute_conjunctions=False)
    assert res_fail["action"] == "retry_scheduled"
    assert cache.count_tles() == len(seeded)
    assert res_fail["status"]["consecutive_failures"] >= 1


def test_api_protects_expensive_endpoints_with_auth():
    client = TestClient(app)
    # Without X-API-Key, expensive endpoints must fail with 422/401
    r = client.post("/analyze/pair", json={"primary_id": "25544", "secondary_id": "00694"})
    assert r.status_code in (401, 422)

    # With wrong X-API-Key, must fail with 401
    r_bad = client.post(
        "/analyze/pair",
        headers={"X-API-Key": "definitely-wrong-key"},
        json={"primary_id": "25544", "secondary_id": "00694"},
    )
    assert r_bad.status_code == 401

    # Public status endpoints work without exposing secrets
    r_status = client.get("/catalog/status")
    assert r_status.status_code == 200
    assert "last_updated" in r_status.json()
    assert "next_update" in r_status.json()

    # Check negotiate auth guard
    old_key = settings.api_key
    settings.api_key = "unit-test-secret"
    try:
        r_neg = client.post(
            "/negotiate/",
            headers={"X-API-Key": "unit-test-secret"},
            json={
                "our_sat_id": "25544",
                "their_sat_id": "00694",
                "tca": datetime.now(UTC).isoformat(),
                "pc": 1e-4,
                "their_fuel_mass_kg": 10.0,
                "their_maneuver_capability": True,
            },
        )
        assert r_neg.status_code == 200
        assert r_neg.json()["decision"] == "WE_WILL_MANEUVER"
    finally:
        settings.api_key = old_key
