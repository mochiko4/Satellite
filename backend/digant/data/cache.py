# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""
DIGANT Data Ingestion Layer - Cache & Persistent State
==================================================
SQLite cache for TLE catalogs, NOAA space weather, sync schedule metadata,
72h high-risk conjunction results, background jobs, watchlist, and risk history.
"""

from __future__ import annotations

import json
import logging
import sqlite3
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from digant.core.config import settings
from digant.core.models import TLERecord

logger = logging.getLogger("digant.data.cache")


def _default_db_path() -> Path:
    if settings.db_path:
        return Path(settings.db_path)
    return Path.home() / ".digant" / "cache.db"


class CacheManager:
    """
    Lightweight SQLite cache & persistent metadata store.
    Works offline using the last saved real TLE/solar data when external APIs fail.
    """

    DEFAULT_DB_PATH = Path.home() / ".digant" / "cache.db"

    def __init__(self, db_path: Path | None = None):
        self.db_path = db_path or _default_db_path()
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path, timeout=30.0)
        conn.execute("PRAGMA journal_mode=WAL")
        return conn

    def _init_schema(self) -> None:
        with closing(self._connect()) as conn, conn:
            conn.execute(
                """
                    CREATE TABLE IF NOT EXISTS cache_entries (
                        key          TEXT    PRIMARY KEY,
                        value        TEXT    NOT NULL,
                        fetched_at   REAL    NOT NULL,
                        ttl_seconds  REAL    NOT NULL
                    )
                """
            )
            conn.execute(
                """
                    CREATE TABLE IF NOT EXISTS tle_records (
                        sat_id              TEXT PRIMARY KEY,
                        name                TEXT,
                        line1               TEXT NOT NULL,
                        line2               TEXT NOT NULL,
                        tle_epoch           TEXT NOT NULL,
                        fetched_at          TEXT NOT NULL,
                        inclination_deg     REAL,
                        raan_deg            REAL,
                        eccentricity        REAL,
                        arg_perigee_deg     REAL,
                        mean_anomaly_deg    REAL,
                        mean_motion         REAL,
                        bstar               REAL,
                        source              TEXT NOT NULL DEFAULT 'spacetrack'
                    )
                """
            )
            # Migrate existing tle_records databases lacking 'source' column
            cols = {
                row[1]
                for row in conn.execute("PRAGMA table_info(tle_records)").fetchall()
            }
            if "source" not in cols:
                conn.execute(
                    "ALTER TABLE tle_records ADD COLUMN source TEXT NOT NULL DEFAULT 'spacetrack'"
                )

            conn.execute(
                """
                    CREATE TABLE IF NOT EXISTS risk_history (
                        id                  INTEGER PRIMARY KEY AUTOINCREMENT,
                        primary_id          TEXT NOT NULL,
                        secondary_id        TEXT NOT NULL,
                        evaluation_time     TEXT NOT NULL,
                        tca                 TEXT NOT NULL,
                        pc                  REAL NOT NULL,
                        miss_distance_km    REAL NOT NULL,
                        warning_level       TEXT NOT NULL
                    )
                """
            )
            conn.execute(
                """
                    CREATE TABLE IF NOT EXISTS sync_metadata (
                        key         TEXT PRIMARY KEY,
                        value       TEXT NOT NULL,
                        updated_at  TEXT NOT NULL
                    )
                """
            )
            conn.execute(
                """
                    CREATE TABLE IF NOT EXISTS high_risk_conjunctions (
                        id                  INTEGER PRIMARY KEY AUTOINCREMENT,
                        run_id              TEXT NOT NULL,
                        computed_at         TEXT NOT NULL,
                        window_start        TEXT NOT NULL,
                        window_end          TEXT NOT NULL,
                        primary_id          TEXT NOT NULL,
                        primary_name        TEXT,
                        secondary_id        TEXT NOT NULL,
                        secondary_name      TEXT,
                        tca                 TEXT NOT NULL,
                        miss_distance_km    REAL NOT NULL,
                        rel_velocity_km_s   REAL NOT NULL,
                        pc                  REAL NOT NULL,
                        max_pc              REAL NOT NULL,
                        warning_level       TEXT NOT NULL,
                        hard_body_radius_m  REAL NOT NULL,
                        tle_last_updated    TEXT
                    )
                """
            )
            conn.execute(
                """
                    CREATE TABLE IF NOT EXISTS background_jobs (
                        job_id      TEXT PRIMARY KEY,
                        status      TEXT NOT NULL,
                        meta_json   TEXT,
                        result_json TEXT,
                        error       TEXT,
                        created_at  TEXT NOT NULL,
                        updated_at  TEXT NOT NULL
                    )
                """
            )
            conn.execute(
                """
                    CREATE TABLE IF NOT EXISTS watchlist_assets (
                        sat_id       TEXT PRIMARY KEY,
                        label        TEXT,
                        pc_threshold REAL NOT NULL DEFAULT 1e-4,
                        added_at     TEXT NOT NULL
                    )
                """
            )
            conn.execute(
                """
                    CREATE TABLE IF NOT EXISTS watchlist_alerts (
                        id               INTEGER PRIMARY KEY AUTOINCREMENT,
                        asset_norad_id   TEXT NOT NULL,
                        secondary_id     TEXT NOT NULL,
                        tca              TEXT NOT NULL,
                        miss_distance_km REAL NOT NULL,
                        pc               REAL NOT NULL,
                        alert_level      TEXT NOT NULL,
                        triggered_at     TEXT NOT NULL
                    )
                """
            )

    def log_risk_event(
        self,
        primary_id: str,
        secondary_id: str,
        tca: datetime,
        pc: float,
        miss_distance_km: float,
        warning_level: str,
    ) -> None:
        with closing(self._connect()) as conn, conn:
            conn.execute(
                """
                INSERT INTO risk_history (primary_id, secondary_id, evaluation_time, tca, pc, miss_distance_km, warning_level)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
                (
                    primary_id,
                    secondary_id,
                    datetime.now(UTC).isoformat(),
                    tca.isoformat(),
                    pc,
                    miss_distance_km,
                    warning_level,
                ),
            )

    def get_risk_history(
        self, primary_id: str, secondary_id: str, limit: int = 100
    ) -> list[dict[str, object]]:
        with closing(self._connect()) as conn:
            conn.row_factory = sqlite3.Row
            cursor = conn.execute(
                """
                SELECT * FROM risk_history
                WHERE primary_id = ? AND secondary_id = ?
                ORDER BY evaluation_time ASC LIMIT ?
            """,
                (primary_id, secondary_id, limit),
            )
            return [dict(row) for row in cursor.fetchall()]

    def get_recent_risk_events(self, limit: int = 50) -> list[dict[str, object]]:
        with closing(self._connect()) as conn:
            conn.row_factory = sqlite3.Row
            cursor = conn.execute(
                """
                SELECT * FROM risk_history
                ORDER BY evaluation_time DESC LIMIT ?
            """,
                (limit,),
            )
            return [dict(row) for row in cursor.fetchall()]

    def get(self, key: str, allow_stale: bool = False) -> str | None:
        """Return cached value if it exists and hasn't expired (or if allow_stale=True)."""
        val, _ = self.get_with_meta(key, allow_stale=allow_stale)
        return val

    def get_with_meta(
        self, key: str, allow_stale: bool = False
    ) -> tuple[str | None, dict[str, Any] | None]:
        """Return (value, meta) where meta contains fetched_at ISO timestamp and stale flag."""
        with closing(self._connect()) as conn:
            row = conn.execute(
                "SELECT value, fetched_at, ttl_seconds FROM cache_entries WHERE key=?",
                (key,),
            ).fetchone()
        if row is None:
            return None, None
        value, fetched_at, ttl = row
        age = datetime.now(UTC).timestamp() - fetched_at
        is_stale = age > ttl
        if is_stale and not allow_stale:
            logger.debug(f"Cache expired for key={key} (age={age:.0f}s)")
            return None, None
        return str(value), {
            "fetched_at": datetime.fromtimestamp(fetched_at, tz=UTC).isoformat(),
            "age_seconds": age,
            "is_stale": is_stale,
        }

    def set(self, key: str, value: str, ttl_seconds: float = 3600.0) -> None:
        with closing(self._connect()) as conn, conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO cache_entries (key, value, fetched_at, ttl_seconds)
                VALUES (?, ?, ?, ?)
            """,
                (key, value, datetime.now(UTC).timestamp(), ttl_seconds),
            )

    def _row_to_tle(self, row: tuple[Any, ...]) -> TLERecord:
        epoch = datetime.fromisoformat(row[4])
        if epoch.tzinfo is None:
            epoch = epoch.replace(tzinfo=UTC)
        fetched_at = datetime.fromisoformat(row[5])
        if fetched_at.tzinfo is None:
            fetched_at = fetched_at.replace(tzinfo=UTC)
        return TLERecord(
            sat_id=row[0],
            name=row[1],
            line1=row[2],
            line2=row[3],
            epoch=epoch,
            fetched_at=fetched_at,
            inclination_deg=float(row[6] or 0.0),
            raan_deg=float(row[7] or 0.0),
            eccentricity=float(row[8] or 0.0),
            arg_perigee_deg=float(row[9] or 0.0),
            mean_anomaly_deg=float(row[10] or 0.0),
            mean_motion_rev_per_day=float(row[11] or 0.0),
            bstar=float(row[12] or 0.0),
            source=str(row[13]) if len(row) > 13 and row[13] else "spacetrack",
        )

    def cache_tle(self, record: TLERecord) -> None:
        with closing(self._connect()) as conn, conn:
            conn.execute(
                """
                    INSERT OR REPLACE INTO tle_records (
                        sat_id, name, line1, line2, tle_epoch, fetched_at,
                        inclination_deg, raan_deg, eccentricity, arg_perigee_deg,
                        mean_anomaly_deg, mean_motion, bstar, source
                    )
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                """,
                (
                    record.sat_id,
                    record.name,
                    record.line1,
                    record.line2,
                    record.epoch.isoformat(),
                    record.fetched_at.isoformat(),
                    record.inclination_deg,
                    record.raan_deg,
                    record.eccentricity,
                    record.arg_perigee_deg,
                    record.mean_anomaly_deg,
                    record.mean_motion_rev_per_day,
                    record.bstar,
                    record.source,
                ),
            )

    def replace_catalog_atomic(self, records: list[TLERecord]) -> int:
        """
        Atomically replaces all TLE catalog records inside a single SQLite transaction.
        Rejects empty catalogs so old valid data is never wiped on bad downloads.
        """
        if not records:
            raise ValueError("Refusing atomic catalog replacement with empty TLE list.")
        rows = [
            (
                r.sat_id,
                r.name,
                r.line1,
                r.line2,
                r.epoch.isoformat(),
                r.fetched_at.isoformat(),
                r.inclination_deg,
                r.raan_deg,
                r.eccentricity,
                r.arg_perigee_deg,
                r.mean_anomaly_deg,
                r.mean_motion_rev_per_day,
                r.bstar,
                r.source,
            )
            for r in records
        ]
        with closing(self._connect()) as conn:
            with conn:
                conn.execute("DELETE FROM tle_records")
                conn.executemany(
                    """
                    INSERT OR REPLACE INTO tle_records (
                        sat_id, name, line1, line2, tle_epoch, fetched_at,
                        inclination_deg, raan_deg, eccentricity, arg_perigee_deg,
                        mean_anomaly_deg, mean_motion, bstar, source
                    )
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                    """,
                    rows,
                )
        return len(rows)

    def get_tle(
        self,
        sat_id: str,
        max_age_hours: float | None = None,
        allow_stale: bool = False,
    ) -> TLERecord | None:
        if max_age_hours is None:
            max_age_hours = settings.tle_max_age_hours

        with closing(self._connect()) as conn:
            row = conn.execute(
                "SELECT sat_id, name, line1, line2, tle_epoch, fetched_at, "
                "inclination_deg, raan_deg, eccentricity, arg_perigee_deg, "
                "mean_anomaly_deg, mean_motion, bstar, source "
                "FROM tle_records WHERE sat_id=?",
                (sat_id,),
            ).fetchone()
        if row is None:
            return None
        record = self._row_to_tle(row)
        if not allow_stale:
            if (datetime.now(UTC) - record.fetched_at).total_seconds() > max_age_hours * 3600:
                return None
        return record

    def get_all_tles(self, allow_stale: bool = True) -> list[TLERecord]:
        with closing(self._connect()) as conn:
            cursor = conn.execute(
                "SELECT sat_id, name, line1, line2, tle_epoch, fetched_at, "
                "inclination_deg, raan_deg, eccentricity, arg_perigee_deg, "
                "mean_anomaly_deg, mean_motion, bstar, source "
                "FROM tle_records"
            )
            rows = cursor.fetchall()

        records = [self._row_to_tle(row) for row in rows]
        if not allow_stale:
            max_age_s = settings.tle_max_age_hours * 3600.0
            now = datetime.now(UTC)
            records = [
                r for r in records if (now - r.fetched_at).total_seconds() <= max_age_s
            ]
        return records

    def count_tles(self) -> int:
        with closing(self._connect()) as conn:
            row = conn.execute("SELECT COUNT(*) FROM tle_records").fetchone()
        return int(row[0]) if row else 0

    def get_latest_tle_timestamp(self) -> str | None:
        with closing(self._connect()) as conn:
            row = conn.execute(
                "SELECT MAX(fetched_at) FROM tle_records"
            ).fetchone()
        return str(row[0]) if row and row[0] else None

    def set_sync_meta(self, key: str, value: str) -> None:
        now_iso = datetime.now(UTC).isoformat()
        with closing(self._connect()) as conn, conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO sync_metadata (key, value, updated_at)
                VALUES (?, ?, ?)
                """,
                (key, value, now_iso),
            )

    def set_sync_meta_bulk(self, values: dict[str, str]) -> None:
        now_iso = datetime.now(UTC).isoformat()
        rows = [(k, v, now_iso) for k, v in values.items()]
        with closing(self._connect()) as conn, conn:
            conn.executemany(
                """
                INSERT OR REPLACE INTO sync_metadata (key, value, updated_at)
                VALUES (?, ?, ?)
                """,
                rows,
            )

    def get_sync_meta(self, key: str) -> str | None:
        with closing(self._connect()) as conn:
            row = conn.execute(
                "SELECT value FROM sync_metadata WHERE key=?", (key,)
            ).fetchone()
        return str(row[0]) if row else None

    def get_sync_status(self) -> dict[str, Any]:
        with closing(self._connect()) as conn:
            rows = conn.execute("SELECT key, value FROM sync_metadata").fetchall()
        meta = {str(k): str(v) for k, v in rows}
        return {
            "last_updated": meta.get("last_updated"),
            "next_update": meta.get("next_update"),
            "last_check_at": meta.get("last_check_at"),
            "last_attempt_at": meta.get("last_attempt_at"),
            "last_status": meta.get("last_status", "uninitialized"),
            "last_error": meta.get("last_error") or None,
            "consecutive_failures": int(meta.get("consecutive_failures", "0") or 0),
            "data_source": meta.get("data_source"),
            "record_count": int(meta.get("record_count", str(self.count_tles())) or 0),
            "solar_flux_f107": float(meta["solar_flux_f107"])
            if meta.get("solar_flux_f107")
            else None,
            "solar_flux_updated_at": meta.get("solar_flux_updated_at"),
            "high_risk_computed_at": meta.get("high_risk_computed_at"),
            "high_risk_count": int(meta.get("high_risk_count", "0") or 0),
        }

    def save_high_risk_conjunctions(
        self,
        run_id: str,
        computed_at: datetime,
        window_start: datetime,
        window_end: datetime,
        items: list[dict[str, Any]],
        tle_last_updated: str | None = None,
    ) -> None:
        rows = [
            (
                run_id,
                computed_at.isoformat(),
                window_start.isoformat(),
                window_end.isoformat(),
                str(item["primary_id"]),
                str(item.get("primary_name", item["primary_id"])),
                str(item["secondary_id"]),
                str(item.get("secondary_name", item["secondary_id"])),
                str(item["tca"]),
                float(item["miss_distance_km"]),
                float(item["rel_velocity_km_s"]),
                float(item["pc"]),
                float(item.get("max_pc", item["pc"])),
                str(item["warning_level"]),
                float(item.get("hard_body_radius_m", 20.0)),
                tle_last_updated,
            )
            for item in items
        ]
        with closing(self._connect()) as conn, conn:
            conn.execute("DELETE FROM high_risk_conjunctions")
            if rows:
                conn.executemany(
                    """
                    INSERT INTO high_risk_conjunctions (
                        run_id, computed_at, window_start, window_end,
                        primary_id, primary_name, secondary_id, secondary_name,
                        tca, miss_distance_km, rel_velocity_km_s, pc, max_pc,
                        warning_level, hard_body_radius_m, tle_last_updated
                    )
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                    """,
                    rows,
                )

    def get_high_risk_conjunctions(self, limit: int = 50) -> list[dict[str, Any]]:
        with closing(self._connect()) as conn:
            conn.row_factory = sqlite3.Row
            rows = conn.execute(
                """
                SELECT * FROM high_risk_conjunctions
                ORDER BY pc DESC, miss_distance_km ASC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return [dict(r) for r in rows]

    def upsert_job(
        self,
        job_id: str,
        status: str,
        meta: dict[str, Any] | None = None,
        result: dict[str, Any] | None = None,
        error: str | None = None,
    ) -> None:
        now_iso = datetime.now(UTC).isoformat()
        with closing(self._connect()) as conn, conn:
            existing = conn.execute(
                "SELECT created_at FROM background_jobs WHERE job_id=?", (job_id,)
            ).fetchone()
            created_at = existing[0] if existing else now_iso
            conn.execute(
                """
                INSERT OR REPLACE INTO background_jobs (
                    job_id, status, meta_json, result_json, error, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    job_id,
                    status,
                    json.dumps(meta) if meta is not None else None,
                    json.dumps(result) if result is not None else None,
                    error,
                    created_at,
                    now_iso,
                ),
            )

    def get_job(self, job_id: str) -> dict[str, Any] | None:
        with closing(self._connect()) as conn:
            conn.row_factory = sqlite3.Row
            row = conn.execute(
                "SELECT * FROM background_jobs WHERE job_id=?", (job_id,)
            ).fetchone()
        if not row:
            return None
        d = dict(row)
        return {
            "task_id": d["job_id"],
            "state": d["status"],
            "meta": json.loads(d["meta_json"]) if d["meta_json"] else None,
            "result": json.loads(d["result_json"]) if d["result_json"] else None,
            "error": d["error"],
            "created_at": d["created_at"],
            "updated_at": d["updated_at"],
        }

    def get_watchlist(self) -> list[dict[str, Any]]:
        with closing(self._connect()) as conn:
            conn.row_factory = sqlite3.Row
            rows = conn.execute(
                "SELECT * FROM watchlist_assets ORDER BY added_at ASC"
            ).fetchall()
        return [dict(r) for r in rows]

    def add_watchlist_asset(
        self, sat_id: str, label: str | None = None, pc_threshold: float = 1e-4
    ) -> None:
        now_iso = datetime.now(UTC).isoformat()
        with closing(self._connect()) as conn, conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO watchlist_assets (sat_id, label, pc_threshold, added_at)
                VALUES (?, ?, ?, ?)
                """,
                (sat_id, label or sat_id, pc_threshold, now_iso),
            )

    def remove_watchlist_asset(self, sat_id: str) -> bool:
        with closing(self._connect()) as conn, conn:
            cur = conn.execute("DELETE FROM watchlist_assets WHERE sat_id=?", (sat_id,))
            return cur.rowcount > 0

    def log_alert(
        self,
        asset_norad_id: str,
        secondary_id: str,
        tca: datetime,
        miss_distance_km: float,
        pc: float,
        alert_level: str,
    ) -> None:
        with closing(self._connect()) as conn, conn:
            conn.execute(
                """
                INSERT INTO watchlist_alerts (
                    asset_norad_id, secondary_id, tca, miss_distance_km, pc, alert_level, triggered_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    asset_norad_id,
                    secondary_id,
                    tca.isoformat(),
                    miss_distance_km,
                    pc,
                    alert_level,
                    datetime.now(UTC).isoformat(),
                ),
            )

    def get_alerts(self, limit: int = 50) -> list[dict[str, Any]]:
        with closing(self._connect()) as conn:
            conn.row_factory = sqlite3.Row
            rows = conn.execute(
                "SELECT * FROM watchlist_alerts ORDER BY triggered_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
        return [dict(r) for r in rows]
