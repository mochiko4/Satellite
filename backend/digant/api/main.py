# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""
DIGANT FastAPI Backend
====================
All conjunction, avoidance, sensor, breakup, CDM, report, export, watchlist,
fleet-screening, negotiation, and 72-hour sync endpoints.
No random/fake/mock data is ever returned on failure.
"""

from __future__ import annotations

import logging
import os
import tempfile
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import numpy as np
from fastapi import Depends, FastAPI, File, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from prometheus_fastapi_instrumentator import Instrumentator
from pydantic import BaseModel, Field, field_validator

from digant.api.middleware import require_api_key
from digant.api.negotiate import router as negotiate_router
from digant.api.tasks import execute_fleet_screening_sync
from digant.conjunction.assessor import ConjunctionAssessor
from digant.conjunction.tca_finder import TCARefinementEngine
from digant.core.config import settings
from digant.core.exceptions import DataFetchError
from digant.core.models import ConjunctionEvent, CovarianceMatrix, StateVector
from digant.core.utils import default_covariance, tle_to_initial_state
from digant.data.cache import CacheManager
from digant.data.cdm_parser import CDMParser
from digant.data.cdm_writer import CDMWriter
from digant.data.noaa import NOAASolarFluxFetcher
from digant.data.oem import OEMWriter
from digant.data.scheduler import (
    BackgroundSyncScheduler,
    compute_real_high_risk_conjunctions,
    run_scheduled_sync,
)
from digant.data.spacetrack import SpaceTrackFetcher, seed_from_snapshot_if_empty
from digant.physics.breakup import BreakupModel
from digant.physics.factory import PropagatorFactory
from digant.physics.maneuver import Maneuver, ManeuverPropagator
from digant.physics.numerical import NumericalPropagator
from digant.physics.sgp4_propagator import SGP4Propagator
from digant.reporting.pdf_report import ConjunctionReportGenerator
from digant.risk.calculator import RiskCalculator
from digant.risk.optimizer import ManeuverOptimizer
from digant.uncertainty.sensor import SensorTaskingSimulator

logger = logging.getLogger("digant.api")

_local_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="digant-job")
_scheduler: BackgroundSyncScheduler | None = None


def _get_cache() -> CacheManager:
    return CacheManager()


def _seed_snapshot_path() -> Path:
    if settings.seed_tle_path:
        return Path(settings.seed_tle_path)
    return Path(__file__).resolve().parents[3] / "public" / "data" / "active.txt"


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global _scheduler
    cache = _get_cache()
    seed_from_snapshot_if_empty(cache, _seed_snapshot_path())
    if os.getenv("DIGANT_DISABLE_SCHEDULER", "0") != "1":
        _scheduler = BackgroundSyncScheduler(cache=cache)
        _scheduler.start()
    try:
        yield
    finally:
        if _scheduler is not None:
            _scheduler.stop()
            _scheduler = None


app = FastAPI(
    title="DIGANT API",
    version="1.1.0",
    description="Orbital Uncertainty & Risk Engine API (real data only)",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://127.0.0.1:3000"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

Instrumentator().instrument(app).expose(app)
app.include_router(negotiate_router)


# ── Models ────────────────────────────────────────────────────────────────────


class RiskResponse(BaseModel):
    primary_id: str
    secondary_id: str
    primary_name: str | None = None
    secondary_name: str | None = None
    tca: str
    pc: float
    max_pc: float = 0.0
    warning_level: str
    miss_distance_km: float
    rel_velocity_km_s: float
    b_plane_sigma_x_km: float | None = None
    b_plane_sigma_z_km: float | None = None
    data_is_stale: bool = False
    data_timestamp: str | None = None
    method: str = "foster"


class TaskSubmitRequest(BaseModel):
    primary_id: str
    secondary_ids: list[str] = Field(..., max_length=1000)

    @field_validator("secondary_ids")
    @classmethod
    def limit_ids(cls, v: list[str]) -> list[str]:
        if len(v) > 1000:
            raise ValueError("Maximum 1,000 secondary IDs per screening task.")
        return v


class PairRequest(BaseModel):
    primary_id: str
    secondary_id: str
    look_ahead_hours: float = Field(default=72.0, ge=0.5, le=168.0)
    hard_body_radius_m: float = Field(default=20.0, ge=1.0, le=500.0)
    method: str = Field(default="foster")


class SensorRequest(BaseModel):
    primary_id: str
    secondary_id: str
    sensor_noise_m: float = Field(default=10.0, ge=0.1, le=5000.0)
    look_ahead_hours: float = Field(default=72.0, ge=0.5, le=168.0)


class SensorResponse(BaseModel):
    pc_before: float
    pc_after: float
    warning_level_before: str
    warning_level_after: str
    trace_before_km2: float
    trace_after_km2: float
    sigma_x_before_km: float
    sigma_x_after_km: float
    tca: str
    miss_distance_km: float
    updated_covariance: list[list[float]]
    data_is_stale: bool = False
    data_timestamp: str | None = None


class AvoidRequest(BaseModel):
    primary_id: str
    secondary_id: str
    burn_time_before_tca_hours: float = Field(default=12.0, ge=0.25, le=60.0)
    target_pc: float = Field(default=1e-5, gt=0.0, lt=1.0)
    max_dv_km_s: float = Field(default=0.05, gt=0.0, le=1.0)
    look_ahead_hours: float = Field(default=72.0, ge=1.0, le=168.0)


class AvoidResponse(BaseModel):
    dv_km_s: list[float]
    dv_mag_cm_s: float
    burn_epoch: str
    tca: str
    nominal_miss_km: float
    final_pc: float
    fuel_cost_kg: float
    station_keeping_ok: bool
    escape_trajectory: list[list[float]]
    data_is_stale: bool = False
    data_timestamp: str | None = None


class ShatterRequest(BaseModel):
    primary_id: str
    secondary_id: str
    mass1_kg: float = Field(default=500.0, gt=0.0, le=1_000_000.0)
    mass2_kg: float = Field(default=200.0, gt=0.0, le=1_000_000.0)
    fragments: int = Field(default=250, ge=10, le=5000)
    propagate_hours: float = Field(default=2.0, ge=0.1, le=24.0)


class ShatterResponse(BaseModel):
    tca: str
    rel_velocity_km_s: float
    impact_energy_mj: float
    fragments_count: int
    propagate_hours: float
    cloud_center_eci_km: list[float]
    max_dispersion_km: float
    fragment_positions_eci_km: list[list[float]]
    data_is_stale: bool = False
    data_timestamp: str | None = None


class WatchlistAddRequest(BaseModel):
    sat_id: str
    label: str | None = None
    pc_threshold: float = Field(default=1e-4, gt=0.0, lt=1.0)


class ExportRequest(BaseModel):
    primary_id: str
    secondary_id: str | None = None
    hours: float = Field(default=24.0, ge=1.0, le=72.0)


# ── Helpers ───────────────────────────────────────────────────────────────────


def _load_pair_context(primary_id: str, secondary_id: str, cache: CacheManager):
    tle_fetcher = SpaceTrackFetcher(
        username=settings.spacetrack_user,
        password=settings.spacetrack_pass,
        cache=cache,
    )
    flux_fetcher = NOAASolarFluxFetcher(cache=cache)
    try:
        raw_records = tle_fetcher.fetch(sat_ids=[primary_id, secondary_id])
    except DataFetchError as err:
        raise HTTPException(status_code=503, detail=str(err)) from err

    records = {r.sat_id: r for r in raw_records}
    for req_id in (primary_id, secondary_id):
        norm = req_id.strip().lstrip("0") or req_id.strip()
        if req_id not in records and norm in records:
            records[req_id] = records[norm]

    missing = [sid for sid in (primary_id, secondary_id) if sid not in records]
    if missing:
        raise HTTPException(
            status_code=404,
            detail=f"Real TLE data not available for NORAD ID(s): {', '.join(missing)}.",
        )

    try:
        flux = flux_fetcher.get_current_f107()
    except DataFetchError:
        flux = 150.0

    meta = tle_fetcher.last_fetch_meta
    return records[primary_id], records[secondary_id], flux, meta


def _find_pair_event(
    primary_tle,
    secondary_tle,
    flux: float,
    look_ahead_hours: float = 72.0,
    screening_distance_km: float = 50000.0,
    start_epoch: datetime | None = None,
) -> ConjunctionEvent:
    t0 = start_epoch if start_epoch is not None else datetime.now(UTC)
    p_state = tle_to_initial_state(primary_tle)
    s_state = tle_to_initial_state(secondary_tle)
    p_prop = PropagatorFactory.build(primary_tle, solar_flux=flux)
    s_prop = PropagatorFactory.build(secondary_tle, solar_flux=flux)
    p_cov = default_covariance(primary_tle.sat_id, sigma_km=settings.default_sigma_km)
    s_cov = default_covariance(secondary_tle.sat_id, sigma_km=settings.default_sigma_km)

    assessor = ConjunctionAssessor(
        screening_distance_km=screening_distance_km,
        tca_time_step_s=60.0,
    )
    events = assessor.find_conjunctions(
        p_state,
        p_cov,
        p_prop,
        [(s_state, s_cov, s_prop)],
        look_ahead_hours=look_ahead_hours,
        start_epoch=t0,
    )
    if not events:
        raise HTTPException(
            status_code=404,
            detail=f"No close approach found within {look_ahead_hours:.0f} hours from current UTC time.",
        )
    return events[0]


# ── Public Status Endpoints ───────────────────────────────────────────────────


@app.get("/", include_in_schema=False)
def root_redirect() -> dict[str, str]:
    return {"status": "operational", "api_version": "1.1.0"}


@app.get("/health")
def health_check() -> dict[str, str]:
    return {"status": "operational", "version": "1.1.0"}


@app.get("/catalog/status")
def catalog_status() -> dict[str, Any]:
    cache = _get_cache()
    status = cache.get_sync_status()
    is_stale = False
    if status.get("last_updated"):
        try:
            dt = datetime.fromisoformat(str(status["last_updated"]).replace("Z", "+00:00"))
            age_hours = (datetime.now(UTC) - dt).total_seconds() / 3600.0
            is_stale = age_hours >= settings.sync_interval_hours
            status["age_hours"] = round(age_hours, 2)
        except ValueError:
            is_stale = True
    else:
        is_stale = True
    status["is_stale"] = is_stale
    status["sync_interval_hours"] = settings.sync_interval_hours
    status["check_interval_hours"] = settings.sync_check_interval_hours
    return status


@app.get("/conjunctions/high-risk")
def get_high_risk_conjunctions(limit: int = Query(default=25, ge=1, le=200)) -> dict[str, Any]:
    cache = _get_cache()
    items = cache.get_high_risk_conjunctions(limit=limit)
    status = cache.get_sync_status()
    return {
        "items": items,
        "count": len(items),
        "computed_at": status.get("high_risk_computed_at"),
        "tle_last_updated": status.get("last_updated"),
        "next_update": status.get("next_update"),
        "data_source": status.get("data_source"),
    }


@app.post("/catalog/refresh", dependencies=[Depends(require_api_key)])
def refresh_catalog(force: bool = Query(default=False)) -> dict[str, Any]:
    return run_scheduled_sync(cache=_get_cache(), force=force, recompute_conjunctions=True)


# ── Background Fleet Screening (Celery OR SQLite Local Fallback) ──────────────


def _try_celery_submit(primary_id: str, secondary_ids: list[str]) -> str | None:
    try:
        from redis import Redis

        r = Redis.from_url(settings.celery_broker_url, socket_connect_timeout=0.4)
        r.ping()
        from digant.api.tasks import run_fleet_screening

        task = run_fleet_screening.delay(primary_id, secondary_ids)
        return str(task.id)
    except Exception:
        return None


@app.post("/tasks/screen", dependencies=[Depends(require_api_key)])
def submit_screening_task(req: TaskSubmitRequest) -> dict[str, str]:
    celery_id = _try_celery_submit(req.primary_id, req.secondary_ids)
    if celery_id:
        return {"task_id": celery_id, "status": "submitted", "runner": "celery"}

    job_id = str(uuid.uuid4())
    cache = _get_cache()
    cache.upsert_job(job_id, "PENDING", meta={"status": "Queued in local worker pool..."})

    def _run():
        try:
            cache.upsert_job(job_id, "PROGRESS", meta={"status": "Starting screening..."})
            res = execute_fleet_screening_sync(
                req.primary_id,
                req.secondary_ids,
                cache=cache,
                progress_cb=lambda m: cache.upsert_job(job_id, "PROGRESS", meta=m),
            )
            if res.get("status") == "failed":
                cache.upsert_job(job_id, "FAILURE", error=str(res.get("error")))
            else:
                cache.upsert_job(job_id, "SUCCESS", result=res)
        except Exception as exc:
            cache.upsert_job(job_id, "FAILURE", error=str(exc))

    _local_executor.submit(_run)
    return {"task_id": job_id, "status": "submitted", "runner": "local_pool"}


@app.get("/tasks/{task_id}", dependencies=[Depends(require_api_key)])
def get_task_status(task_id: str) -> dict[str, Any]:
    cache = _get_cache()
    local_job = cache.get_job(task_id)
    if local_job is not None:
        return local_job

    try:
        from celery.result import AsyncResult

        from digant.api.celery_app import celery_app

        task_result = AsyncResult(task_id, app=celery_app)
        response: dict[str, Any] = {"task_id": task_id, "state": task_result.state}
        if task_result.state == "PROGRESS":
            response["meta"] = task_result.info
        elif task_result.state == "SUCCESS":
            response["result"] = task_result.result
        elif task_result.state == "FAILURE":
            response["error"] = str(task_result.info)
        return response
    except Exception as exc:
        raise HTTPException(status_code=404, detail=f"Job {task_id} not found: {exc}") from exc


# ── Analysis & Simulation Endpoints (Auth + Rate-Limited) ─────────────────────


@app.post(
    "/analyze/cdm",
    response_model=RiskResponse,
    dependencies=[Depends(require_api_key)],
)
async def analyze_cdm(
    file: UploadFile = File(...), hard_body_radius: float = Query(default=20.0, ge=1.0, le=500.0)
) -> RiskResponse:
    if not file.filename or not file.filename.lower().endswith(".json"):
        raise HTTPException(status_code=400, detail="Only JSON CDM files are supported.")

    temp_path: str | None = None
    try:
        contents = await file.read()
        if len(contents) > 5 * 1024 * 1024:
            raise HTTPException(status_code=413, detail="CDM file exceeds 5 MB limit.")
        with tempfile.NamedTemporaryFile(delete=False, suffix=".json") as temp_file:
            temp_path = temp_file.name
            temp_file.write(contents)

        event = CDMParser.parse_json(temp_path)
        result = RiskCalculator(hard_body_radius_m=hard_body_radius).compute_pc(event)
        _get_cache().log_risk_event(
            result.conjunction.primary_id,
            result.conjunction.secondary_id,
            result.conjunction.tca,
            result.pc,
            result.conjunction.miss_distance_km,
            result.warning_level,
        )
        return RiskResponse(
            primary_id=result.conjunction.primary_id,
            secondary_id=result.conjunction.secondary_id,
            tca=result.conjunction.tca.isoformat(),
            pc=result.pc,
            max_pc=result.max_pc,
            warning_level=result.warning_level,
            miss_distance_km=result.conjunction.miss_distance_km,
            rel_velocity_km_s=result.conjunction.relative_velocity_km_s,
            b_plane_sigma_x_km=result.b_plane_sigma_x,
            b_plane_sigma_z_km=result.b_plane_sigma_z,
            method=result.method,
        )
    except HTTPException:
        raise
    except Exception as e:
        logger.exception("CDM processing failed")
        raise HTTPException(status_code=400, detail=f"CDM processing failed: {e}") from e
    finally:
        if temp_path and os.path.exists(temp_path):
            os.unlink(temp_path)


@app.post(
    "/analyze/pair",
    response_model=RiskResponse,
    dependencies=[Depends(require_api_key)],
)
def analyze_pair_sync(req: PairRequest) -> RiskResponse:
    if req.primary_id == req.secondary_id:
        raise HTTPException(status_code=400, detail="Primary and secondary satellites must differ.")
    cache = _get_cache()
    p_tle, s_tle, flux, meta = _load_pair_context(req.primary_id, req.secondary_id, cache)
    event = _find_pair_event(
        p_tle,
        s_tle,
        flux,
        look_ahead_hours=req.look_ahead_hours,
        screening_distance_km=50000.0,
        start_epoch=datetime.now(UTC),
    )
    res = RiskCalculator(hard_body_radius_m=req.hard_body_radius_m, method=req.method).compute_pc(
        event
    )
    cache.log_risk_event(
        p_tle.sat_id,
        s_tle.sat_id,
        event.tca,
        res.pc,
        event.miss_distance_km,
        res.warning_level,
    )
    return RiskResponse(
        primary_id=p_tle.sat_id,
        secondary_id=s_tle.sat_id,
        primary_name=p_tle.name,
        secondary_name=s_tle.name,
        tca=event.tca.isoformat(),
        pc=res.pc,
        max_pc=res.max_pc,
        warning_level=res.warning_level,
        miss_distance_km=event.miss_distance_km,
        rel_velocity_km_s=event.relative_velocity_km_s,
        b_plane_sigma_x_km=res.b_plane_sigma_x,
        b_plane_sigma_z_km=res.b_plane_sigma_z,
        data_is_stale=bool(meta.get("is_stale")),
        data_timestamp=meta.get("data_timestamp"),
        method=res.method,
    )


@app.post(
    "/simulate/sensor",
    response_model=SensorResponse,
    dependencies=[Depends(require_api_key)],
)
def simulate_sensor_tasking(req: SensorRequest) -> SensorResponse:
    cache = _get_cache()
    p_tle, s_tle, flux, meta = _load_pair_context(req.primary_id, req.secondary_id, cache)
    p_state = tle_to_initial_state(p_tle)
    s_state = tle_to_initial_state(s_tle)
    p_prop = PropagatorFactory.build(p_tle, solar_flux=flux)
    s_prop = PropagatorFactory.build(s_tle, solar_flux=flux)
    p_cov = default_covariance(p_tle.sat_id, sigma_km=settings.default_sigma_km)
    s_cov_orig = default_covariance(s_tle.sat_id, sigma_km=settings.default_sigma_km)

    stale_matrix = s_cov_orig.matrix.copy()
    stale_matrix[:3, :3] = np.eye(3) * 25.0
    s_cov_stale = CovarianceMatrix(
        matrix=stale_matrix, epoch=s_cov_orig.epoch, sat_id=s_cov_orig.sat_id
    )

    now = datetime.now(UTC)
    tca_res = TCARefinementEngine().find_tca(
        p_state, p_prop, s_state, s_prop, now, now + timedelta(hours=req.look_ahead_hours)
    )
    if not tca_res:
        raise HTTPException(status_code=404, detail="No closest approach found in look-ahead window.")

    tca, miss = tca_res
    p_tca = p_prop.propagate_to(p_state, tca)
    s_tca = s_prop.propagate_to(s_state, tca)
    v_rel = float(np.linalg.norm(p_tca.v - s_tca.v))

    risk_calc = RiskCalculator()
    before = risk_calc.compute_pc(
        ConjunctionEvent(
            primary_id=p_tle.sat_id,
            secondary_id=s_tle.sat_id,
            tca=tca,
            miss_distance_km=miss,
            relative_velocity_km_s=v_rel,
            primary_state=p_tca,
            secondary_state=s_tca,
            primary_covariance=p_cov,
            secondary_covariance=s_cov_stale,
        )
    )

    s_cov_updated = SensorTaskingSimulator(sensor_noise_m=req.sensor_noise_m).simulate_radar_update(
        s_cov_stale
    )
    after = risk_calc.compute_pc(
        ConjunctionEvent(
            primary_id=p_tle.sat_id,
            secondary_id=s_tle.sat_id,
            tca=tca,
            miss_distance_km=miss,
            relative_velocity_km_s=v_rel,
            primary_state=p_tca,
            secondary_state=s_tca,
            primary_covariance=p_cov,
            secondary_covariance=s_cov_updated,
        )
    )

    return SensorResponse(
        pc_before=before.pc,
        pc_after=after.pc,
        warning_level_before=before.warning_level,
        warning_level_after=after.warning_level,
        trace_before_km2=float(np.trace(s_cov_stale.matrix[:3, :3])),
        trace_after_km2=float(np.trace(s_cov_updated.matrix[:3, :3])),
        sigma_x_before_km=before.b_plane_sigma_x,
        sigma_x_after_km=after.b_plane_sigma_x,
        tca=tca.isoformat(),
        miss_distance_km=miss,
        updated_covariance=s_cov_updated.matrix.tolist(),
        data_is_stale=bool(meta.get("is_stale")),
        data_timestamp=meta.get("data_timestamp"),
    )


@app.post(
    "/simulate/avoid",
    response_model=AvoidResponse,
    dependencies=[Depends(require_api_key)],
)
def simulate_avoidance(req: AvoidRequest) -> AvoidResponse:
    cache = _get_cache()
    p_tle, s_tle, flux, meta = _load_pair_context(req.primary_id, req.secondary_id, cache)
    p_state = tle_to_initial_state(p_tle)
    s_state = tle_to_initial_state(s_tle)
    p_cov = default_covariance(p_tle.sat_id, sigma_km=settings.default_sigma_km)
    s_cov = default_covariance(s_tle.sat_id, sigma_km=settings.default_sigma_km)

    p_prop = PropagatorFactory.build(p_tle, solar_flux=flux)
    s_prop = PropagatorFactory.build(s_tle, solar_flux=flux)

    now = datetime.now(UTC)
    tca_res = TCARefinementEngine().find_tca(
        p_state, p_prop, s_state, s_prop, now, now + timedelta(hours=req.look_ahead_hours)
    )
    if not tca_res:
        raise HTTPException(status_code=404, detail="No closest approach found in look-ahead window.")

    tca, nominal_miss = tca_res
    burn_epoch = max(now, tca - timedelta(hours=req.burn_time_before_tca_hours))

    # Build a NumericalPropagator anchored at current UTC epoch for impulsive burn injection
    num_prop = NumericalPropagator(solar_flux=flux, include_srp=False, use_third_body=False)
    p_at_now = p_prop.propagate_to(p_state, now)
    s_at_now = s_prop.propagate_to(s_state, now)

    optimizer = ManeuverOptimizer(
        base_prop=num_prop,
        primary_state=p_at_now,
        secondary_state=s_at_now,
        primary_cov=p_cov,
        secondary_cov=s_cov,
        burn_epoch=burn_epoch,
        target_pc=req.target_pc,
        search_start=now,
        look_ahead_hours=min(req.look_ahead_hours, 24.0),
    )
    result = optimizer.optimize(max_dv_km_s=req.max_dv_km_s)
    if not result.success:
        raise HTTPException(
            status_code=422, detail=f"Optimization failed: {result.message}"
        )

    maneuver = Maneuver(burn_epoch=burn_epoch, delta_v_eci=result.optimal_dv_km_s)
    man_prop = ManeuverPropagator(base_propagator=num_prop, maneuvers=[maneuver])

    escape_traj: list[list[float]] = []
    cur = burn_epoch
    end_time = tca + timedelta(hours=1)
    while cur <= end_time:
        st = man_prop.propagate_to(p_at_now, cur)
        escape_traj.append(st.r.tolist())
        cur += timedelta(minutes=5)

    dv = result.optimal_dv_km_s
    return AvoidResponse(
        dv_km_s=dv.tolist(),
        dv_mag_cm_s=float(np.linalg.norm(dv) * 100000.0),
        burn_epoch=burn_epoch.isoformat(),
        tca=tca.isoformat(),
        nominal_miss_km=float(nominal_miss),
        final_pc=float(result.final_pc),
        fuel_cost_kg=float(result.fuel_cost_kg),
        station_keeping_ok=bool(result.station_keeping_ok),
        escape_trajectory=escape_traj,
        data_is_stale=bool(meta.get("is_stale")),
        data_timestamp=meta.get("data_timestamp"),
    )


@app.post(
    "/simulate/shatter",
    response_model=ShatterResponse,
    dependencies=[Depends(require_api_key)],
)
def simulate_shatter(req: ShatterRequest) -> ShatterResponse:
    cache = _get_cache()
    p_tle, s_tle, flux, meta = _load_pair_context(req.primary_id, req.secondary_id, cache)
    p_state = tle_to_initial_state(p_tle)
    s_state = tle_to_initial_state(s_tle)
    p_prop = SGP4Propagator.from_tle(p_tle)
    s_prop = SGP4Propagator.from_tle(s_tle)

    now = datetime.now(UTC)
    tca_res = TCARefinementEngine().find_tca(
        p_state, p_prop, s_state, s_prop, now, now + timedelta(hours=24.0)
    )
    if not tca_res:
        raise HTTPException(status_code=404, detail="No closest approach found in next 24 hours.")

    tca, _ = tca_res
    p_tca = p_prop.propagate_to(p_state, tca)
    s_tca = s_prop.propagate_to(s_state, tca)
    s_tca_aligned = StateVector(r=p_tca.r, v=s_tca.v, epoch=tca, sat_id=s_tca.sat_id)

    v_rel = float(np.linalg.norm(p_tca.v - s_tca_aligned.v))
    energy_mj = 0.5 * min(req.mass1_kg, req.mass2_kg) * (v_rel * 1000.0) ** 2 / 1e6

    debris_states = BreakupModel.simulate_collision(
        p_tca,
        req.mass1_kg,
        s_tca_aligned,
        req.mass2_kg,
        tca,
        num_fragments=req.fragments,
    )
    initial_vecs = np.array([d.state_vector_6d for d in debris_states], dtype=np.float64)
    # Propagate fragments using fast Kepler+J2 vectorized approximation via SGP4 helper
    final_vecs = p_prop.propagate_many_to(
        initial_vecs, tca, tca + timedelta(hours=req.propagate_hours)
    )
    final_pos = final_vecs[:, :3]
    valid = np.all(np.isfinite(final_pos), axis=1)
    final_pos = final_pos[valid]
    if len(final_pos) == 0:
        raise HTTPException(status_code=500, detail="Fragment propagation produced no valid states.")

    center = np.mean(final_pos, axis=0)
    max_disp = float(np.max(np.linalg.norm(final_pos - center, axis=1)))

    # Return up to 500 sampled fragments for lightweight 3D rendering
    step = max(1, len(final_pos) // 500)
    return ShatterResponse(
        tca=tca.isoformat(),
        rel_velocity_km_s=v_rel,
        impact_energy_mj=float(energy_mj),
        fragments_count=req.fragments,
        propagate_hours=req.propagate_hours,
        cloud_center_eci_km=center.tolist(),
        max_dispersion_km=max_disp,
        fragment_positions_eci_km=final_pos[::step].tolist(),
        data_is_stale=bool(meta.get("is_stale")),
        data_timestamp=meta.get("data_timestamp"),
    )


# ── History, Reports, Exports, Watchlist & Alerts ─────────────────────────────


@app.get("/history", dependencies=[Depends(require_api_key)])
def get_history(
    primary_id: str | None = Query(default=None),
    secondary_id: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
) -> dict[str, Any]:
    cache = _get_cache()
    if primary_id and secondary_id:
        rows = cache.get_risk_history(primary_id, secondary_id, limit=limit)
    else:
        rows = cache.get_recent_risk_events(limit=limit)
    return {"items": rows, "count": len(rows)}


@app.post("/report/pdf", dependencies=[Depends(require_api_key)])
def generate_pdf_report(req: PairRequest) -> Response:
    cache = _get_cache()
    p_tle, s_tle, flux, _ = _load_pair_context(req.primary_id, req.secondary_id, cache)
    event = _find_pair_event(
        p_tle,
        s_tle,
        flux,
        look_ahead_hours=req.look_ahead_hours,
        screening_distance_km=50000.0,
        start_epoch=datetime.now(UTC),
    )
    pdf_bytes = ConjunctionReportGenerator().render_bytes(event, None)
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="digant-report-{p_tle.sat_id}-{s_tle.sat_id}.pdf"'
        },
    )


@app.post("/export/cdm", dependencies=[Depends(require_api_key)])
def export_cdm(req: ExportRequest) -> Response:
    if not req.secondary_id:
        raise HTTPException(status_code=400, detail="secondary_id is required for CDM export.")
    cache = _get_cache()
    p_tle, s_tle, flux, _ = _load_pair_context(req.primary_id, req.secondary_id, cache)
    event = _find_pair_event(
        p_tle,
        s_tle,
        flux,
        look_ahead_hours=72.0,
        screening_distance_km=50000.0,
        start_epoch=datetime.now(UTC),
    )
    content = CDMWriter().render(event, event.primary_covariance, event.secondary_covariance)
    return Response(
        content=content,
        media_type="text/plain; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="cdm-{p_tle.sat_id}-{s_tle.sat_id}.txt"'
        },
    )


@app.post("/export/oem", dependencies=[Depends(require_api_key)])
def export_oem(req: ExportRequest) -> Response:
    cache = _get_cache()
    fetcher = SpaceTrackFetcher(
        username=settings.spacetrack_user,
        password=settings.spacetrack_pass,
        cache=cache,
    )
    try:
        records = fetcher.fetch(sat_ids=[req.primary_id])
    except DataFetchError as err:
        raise HTTPException(status_code=503, detail=str(err)) from err
    if not records:
        raise HTTPException(status_code=404, detail=f"NORAD ID {req.primary_id} not found.")

    tle = records[0]
    prop = SGP4Propagator.from_tle(tle)
    start_time = datetime.now(UTC)
    dummy = StateVector(np.zeros(3), np.zeros(3), start_time, tle.sat_id)
    epochs = [start_time + timedelta(minutes=m) for m in range(0, int(req.hours * 60), 5)]
    states = prop.propagate_sequence(dummy, epochs)
    oem_text = OEMWriter.write(states)
    return Response(
        content=oem_text,
        media_type="text/plain; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="oem-{tle.sat_id}-{int(req.hours)}h.txt"'
        },
    )


@app.get("/watchlist", dependencies=[Depends(require_api_key)])
def list_watchlist() -> dict[str, Any]:
    items = _get_cache().get_watchlist()
    return {"items": items, "count": len(items)}


@app.post("/watchlist", dependencies=[Depends(require_api_key)])
def add_watchlist(req: WatchlistAddRequest) -> dict[str, Any]:
    cache = _get_cache()
    cache.add_watchlist_asset(req.sat_id.strip(), req.label, req.pc_threshold)
    return {"ok": True, "items": cache.get_watchlist()}


@app.delete("/watchlist/{sat_id}", dependencies=[Depends(require_api_key)])
def delete_watchlist(sat_id: str) -> dict[str, Any]:
    cache = _get_cache()
    removed = cache.remove_watchlist_asset(sat_id.strip())
    if not removed:
        raise HTTPException(status_code=404, detail=f"{sat_id} not in watchlist.")
    return {"ok": True, "items": cache.get_watchlist()}


@app.get("/alerts", dependencies=[Depends(require_api_key)])
def list_alerts(limit: int = Query(default=50, ge=1, le=200)) -> dict[str, Any]:
    items = _get_cache().get_alerts(limit=limit)
    return {"items": items, "count": len(items)}
