# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""
DIGANT Data Ingestion Layer - Space-Track.org TLE Fetcher
=======================================================
Real Space-Track GP fetching with validation and stale real-data fallback.
Never generates fake or mock TLEs.
"""

from __future__ import annotations

import asyncio
import logging
import math
import re
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
from tenacity import (
    before_sleep_log,
    retry,
    retry_if_exception_type,
    stop_after_attempt,
    wait_exponential,
)

from digant.core.exceptions import DataFetchError, SpaceTrackAuthError
from digant.core.models import TLERecord
from digant.data.schemas import TLERecordSchema

from .base import BaseDataFetcher
from .cache import CacheManager

logger = logging.getLogger("digant.data.spacetrack")

_RETRY_POLICY = retry(
    stop=stop_after_attempt(3),
    wait=wait_exponential(multiplier=1, min=2, max=60),
    retry=retry_if_exception_type((httpx.TimeoutException, httpx.ConnectError)),
    before_sleep=before_sleep_log(logger, logging.WARNING),
    reraise=True,
)

_NORAD_PATTERN = re.compile(r"^(?:\d{5}|[A-HJ-NP-Z]\d{4})$")


def validate_tle_checksum(line: str) -> bool:
    """Validate standard 69-character TLE line modulo-10 checksum."""
    if len(line) != 69 or not line[68].isdigit():
        return False
    total = 0
    for ch in line[:68]:
        if "0" <= ch <= "9":
            total += int(ch)
        elif ch == "-":
            total += 1
    return (total % 10) == int(line[68])


def parse_tle_epoch(line1: str) -> datetime:
    """Parse TLE line 1 epoch (YYDDD.DDDDDDDD) into UTC datetime."""
    epoch_str = line1[18:32].strip()
    m = re.match(r"^(\d{2})(\d{3}\.\d+)$", epoch_str)
    if not m:
        raise ValueError(f"Invalid TLE epoch string: {epoch_str!r}")
    short_year = int(m.group(1))
    year = 1900 + short_year if short_year >= 57 else 2000 + short_year
    doy = float(m.group(2))
    jan1 = datetime(year, 1, 1, tzinfo=UTC)
    return jan1 + timedelta(days=doy - 1.0)


def parse_3le_text(
    raw_text: str,
    fetched_at: datetime | None = None,
    source: str = "snapshot_file",
) -> list[TLERecord]:
    """
    Parse real 3LE/2LE catalog text with checksum & NORAD ID validation.
    Deduplicates by NORAD ID keeping the newest epoch.
    """
    lines = [ln.strip() for ln in raw_text.splitlines() if ln.strip()]
    by_id: dict[str, TLERecord] = {}
    i = 0
    while i < len(lines):
        line1 = lines[i]
        if not line1.startswith("1 "):
            i += 1
            continue
        if i + 1 >= len(lines) or not lines[i + 1].startswith("2 "):
            i += 1
            continue
        line2 = lines[i + 1]
        if not validate_tle_checksum(line1) or not validate_tle_checksum(line2):
            i += 2
            continue
        id1 = line1[2:7].strip()
        id2 = line2[2:7].strip()
        if id1 != id2 or not _NORAD_PATTERN.match(id1):
            i += 2
            continue
        try:
            epoch = parse_tle_epoch(line1)
            inc = float(line2[8:16].strip())
            raan = float(line2[17:25].strip())
            ecc = float("0." + line2[26:33].strip())
            argp = float(line2[34:42].strip())
            ma = float(line2[43:51].strip())
            mm = float(line2[52:63].strip())
            bstar_str = line1[53:61].strip()
            bstar = _parse_tle_scientific(bstar_str)
        except Exception:
            i += 2
            continue

        raw_name = lines[i - 1] if i > 0 else ""
        if raw_name.startswith("0 "):
            raw_name = raw_name[2:].strip()
        name = (
            raw_name
            if raw_name and not raw_name.startswith(("1 ", "2 "))
            else f"NORAD-{id1}"
        )
        rec = TLERecord(
            sat_id=id1.lstrip("0") or id1,
            name=name,
            line1=line1,
            line2=line2,
            epoch=epoch,
            fetched_at=fetched_at or epoch,
            inclination_deg=inc,
            raan_deg=raan,
            eccentricity=ecc,
            arg_perigee_deg=argp,
            mean_anomaly_deg=ma,
            mean_motion_rev_per_day=mm,
            bstar=bstar,
            source=source,
        )
        # Also normalize sat_id carefully: keep 5-char padded or unpadded?
        # Wait: existing DIGANT uses unpadded NORAD_CAT_ID ("25544") while 00694 -> "00694" or "694".
        # Let's preserve exact 5-char NORAD ID from TLE when needed, or match SpaceTrack integer string!
        # Space-Track returns "25544" or "694". Let's use `id1.lstrip("0") or "0"` if all digits else `id1`.
        mu = 398600.4418
        r_earth = 6371.0
        n_rad_s = mm * 2.0 * math.pi / 86400.0
        alt = (mu / (n_rad_s**2)) ** (1.0 / 3.0) - r_earth if n_rad_s > 0 else 400.0
        object.__setattr__(rec, "quality_score", compute_tle_quality(rec, alt))

        existing = by_id.get(rec.sat_id)
        if existing is None or rec.epoch > existing.epoch:
            by_id[rec.sat_id] = rec
        i += 2

    return list(by_id.values())


def _parse_tle_scientific(token: str) -> float:
    """Parse TLE implicit decimal scientific notation like '20037-3' or '-12345-4'."""
    if not token or token == "00000-0" or token == "00000+0":
        return 0.0
    m = re.match(r"^([+-]?)(\d+)([+-]\d+)$", token.replace(" ", ""))
    if not m:
        return 0.0
    sign = -1.0 if m.group(1) == "-" else 1.0
    mantissa = float("0." + m.group(2))
    exp = int(m.group(3))
    return sign * mantissa * (10.0**exp)


def compute_tle_quality(record: TLERecord, altitude_km: float) -> float:
    """Computes a quality score (0.0 to 1.0) based on TLE age and altitude regime."""
    now = datetime.now(UTC)
    age_hours = max(0.0, (now - record.epoch).total_seconds() / 3600.0)

    age_penalty = max(0.0, 1.0 - age_hours / 24.0)

    if altitude_km < 400.0:
        drag_penalty = max(0.0, 1.0 - age_hours / 6.0)
    elif 400.0 <= altitude_km <= 800.0:
        drag_penalty = max(0.0, 1.0 - age_hours / 24.0)
    else:
        drag_penalty = max(0.0, 1.0 - age_hours / 72.0)

    return 0.7 * age_penalty + 0.3 * drag_penalty


def seed_from_snapshot_if_empty(
    cache: CacheManager, snapshot_path: Path
) -> list[TLERecord]:
    """
    If cache has no TLE records yet, seed it with verified real TLEs from snapshot_path.
    Records their true TLE epoch / file timestamp as last_updated so the UI transparently
    shows the real data age and triggers a live refresh when due.
    """
    if cache.count_tles() > 0 or not snapshot_path.exists():
        return []
    raw_text = snapshot_path.read_text(encoding="utf-8", errors="ignore")
    file_mtime = datetime.fromtimestamp(snapshot_path.stat().st_mtime, tz=UTC)
    records = parse_3le_text(raw_text, fetched_at=file_mtime, source=f"snapshot:{snapshot_path.name}")
    if not records:
        return []
    latest_epoch = max(r.epoch for r in records)
    # Use the actual newest TLE epoch as data timestamp so real data age is never overstated as fresh
    seeded = []
    for r in records:
        seeded.append(
            TLERecord(
                sat_id=r.sat_id,
                name=r.name,
                line1=r.line1,
                line2=r.line2,
                epoch=r.epoch,
                fetched_at=latest_epoch,
                inclination_deg=r.inclination_deg,
                raan_deg=r.raan_deg,
                eccentricity=r.eccentricity,
                arg_perigee_deg=r.arg_perigee_deg,
                mean_anomaly_deg=r.mean_anomaly_deg,
                mean_motion_rev_per_day=r.mean_motion_rev_per_day,
                bstar=r.bstar,
                quality_score=r.quality_score,
                source=r.source,
            )
        )
    cache.replace_catalog_atomic(seeded)
    next_due = latest_epoch + timedelta(hours=72)
    cache.set_sync_meta_bulk(
        {
            "last_updated": latest_epoch.isoformat(),
            "next_update": next_due.isoformat(),
            "last_status": "seeded_snapshot",
            "last_error": "",
            "data_source": f"snapshot:{snapshot_path.name}",
            "record_count": str(len(seeded)),
        }
    )
    logger.info(
        f"Seeded {len(seeded)} real TLE records from {snapshot_path} (latest epoch {latest_epoch.isoformat()})"
    )
    return seeded


class SpaceTrackFetcher(BaseDataFetcher):
    """
    Authenticates with Space-Track.org and downloads TLE data concurrently.
    Falls back ONLY to the last saved real TLE data in SQLite on failure (never fake TLEs).
    """

    BASE_URL = "https://www.space-track.org"
    LOGIN_URL = f"{BASE_URL}/ajaxauth/login"
    QUERY_URL = (
        f"{BASE_URL}/basicspacedata/query/class/gp"
        "/EPOCH/now-30--now/orderby/NORAD_CAT_ID/format/json"
    )
    CHUNK_SIZE = 300  # Space-Track limits URI length

    def __init__(
        self,
        username: str,
        password: str,
        cache: CacheManager | None = None,
        cache_ttl_hours: float = 72.0,
    ):
        self.username = username
        self.password = password
        self.cache = cache or CacheManager()
        self.cache_ttl = cache_ttl_hours * 3600
        self.last_fetch_meta: dict[str, Any] = {
            "used_fallback": False,
            "is_stale": False,
            "error": None,
            "data_timestamp": None,
            "source": None,
        }

    async def _async_login(self, client: httpx.AsyncClient) -> None:
        resp = await client.post(
            self.LOGIN_URL,
            data={"identity": self.username, "password": self.password},
            timeout=30.0,
        )
        resp.raise_for_status()
        if "Failed" in resp.text:
            raise SpaceTrackAuthError(
                "Space-Track authentication failed. Check SPACETRACK_USER and SPACETRACK_PASS."
            )
        logger.info("Authenticated with Space-Track.org")

    async def _async_logout(self, client: httpx.AsyncClient) -> None:
        try:
            await client.get(f"{self.BASE_URL}/ajaxauth/logout", timeout=10.0)
            logger.info("Logged out from Space-Track.org")
        except Exception:
            pass

    def _normalize_sat_id(self, sid: str) -> str:
        s = sid.strip()
        if s.isdigit():
            return s.lstrip("0") or "0"
        return s

    def _lookup_stale_cache(self, sat_ids: list[str] | None) -> list[TLERecord]:
        if sat_ids:
            found: list[TLERecord] = []
            for raw_sid in sat_ids:
                rec = self.cache.get_tle(raw_sid, allow_stale=True)
                if rec is None:
                    norm = self._normalize_sat_id(raw_sid)
                    if norm != raw_sid:
                        rec = self.cache.get_tle(norm, allow_stale=True)
                if rec is None and raw_sid.isdigit() and len(raw_sid) < 5:
                    rec = self.cache.get_tle(raw_sid.zfill(5), allow_stale=True)
                if rec is not None:
                    found.append(rec)
            return found
        return self.cache.get_all_tles(allow_stale=True)

    def fetch(self, sat_ids: list[str] | None = None, **kwargs: Any) -> list[TLERecord]:
        force_refresh = bool(kwargs.get("force_refresh", False))
        strict = bool(kwargs.get("strict", False))
        self.last_fetch_meta = {
            "used_fallback": False,
            "is_stale": False,
            "error": None,
            "data_timestamp": None,
            "source": "cache",
        }

        if sat_ids:
            results: list[TLERecord] = []
            missing: list[str] = []
            if not force_refresh:
                for sid in sat_ids:
                    cached = self.cache.get_tle(sid)
                    if cached is None:
                        norm = self._normalize_sat_id(sid)
                        if norm != sid:
                            cached = self.cache.get_tle(norm)
                    if cached is not None:
                        results.append(cached)
                    else:
                        missing.append(sid)
            else:
                missing = list(sat_ids)

            if not missing:
                if results:
                    self.last_fetch_meta["data_timestamp"] = max(
                        r.fetched_at for r in results
                    ).isoformat()
                    self.last_fetch_meta["source"] = results[0].source
                return results

            try:
                fresh = self._fetch_from_network(sat_ids=missing)
                results.extend(fresh)
                self.last_fetch_meta["source"] = "spacetrack"
                if results:
                    self.last_fetch_meta["data_timestamp"] = max(
                        r.fetched_at for r in results
                    ).isoformat()
                return results
            except Exception as err:
                if strict:
                    raise
                stale = self._lookup_stale_cache(missing)
                if stale:
                    results.extend(stale)
                    newest = max(r.fetched_at for r in results)
                    self.last_fetch_meta = {
                        "used_fallback": True,
                        "is_stale": True,
                        "error": str(err),
                        "data_timestamp": newest.isoformat(),
                        "source": stale[0].source,
                    }
                    logger.warning(
                        f"Space-Track fetch failed ({err}); using last saved real TLE data from {newest.isoformat()}."
                    )
                    return results
                if results:
                    self.last_fetch_meta = {
                        "used_fallback": True,
                        "is_stale": True,
                        "error": str(err),
                        "data_timestamp": max(r.fetched_at for r in results).isoformat(),
                        "source": results[0].source,
                    }
                    return results
                raise DataFetchError(
                    f"Space-Track download failed ({err}) and no saved real TLE data is available."
                ) from err

        else:
            cache_key = "spacetrack_bulk_leo"
            if not force_refresh and self.cache.get(cache_key) == "fresh":
                cached_all = self.cache.get_all_tles(allow_stale=True)
                if cached_all:
                    self.last_fetch_meta["data_timestamp"] = max(
                        r.fetched_at for r in cached_all
                    ).isoformat()
                    self.last_fetch_meta["source"] = cached_all[0].source
                    return cached_all

            try:
                records = self._fetch_from_network()
                if not records:
                    raise DataFetchError("Space-Track returned 0 valid TLE records.")
                self.cache.replace_catalog_atomic(records)
                self.cache.set(cache_key, "fresh", self.cache_ttl)
                self.last_fetch_meta["source"] = "spacetrack"
                self.last_fetch_meta["data_timestamp"] = max(
                    r.fetched_at for r in records
                ).isoformat()
                return records
            except Exception as err:
                if strict:
                    raise
                stale_all = self.cache.get_all_tles(allow_stale=True)
                if stale_all:
                    newest = max(r.fetched_at for r in stale_all)
                    self.last_fetch_meta = {
                        "used_fallback": True,
                        "is_stale": True,
                        "error": str(err),
                        "data_timestamp": newest.isoformat(),
                        "source": stale_all[0].source,
                    }
                    logger.warning(
                        f"Space-Track bulk fetch failed ({err}); retaining {len(stale_all)} saved real TLEs from {newest.isoformat()}."
                    )
                    return stale_all
                raise DataFetchError(
                    f"Space-Track download failed ({err}) and no saved real TLE data is available."
                ) from err

    def _fetch_from_network(
        self, sat_ids: list[str] | None = None, **kwargs: Any
    ) -> list[TLERecord]:
        if not self.username or not self.password:
            raise SpaceTrackAuthError(
                "Space-Track credentials (SPACETRACK_USER / SPACETRACK_PASS) are not configured in .env."
            )
        return asyncio.run(self._fetch_all_async(sat_ids))

    @_RETRY_POLICY
    async def _fetch_chunk(
        self, client: httpx.AsyncClient, chunk: list[str]
    ) -> list[dict[str, Any]]:
        ids_str = ",".join(chunk)
        url = (
            f"{self.BASE_URL}/basicspacedata/query/class/gp"
            f"/NORAD_CAT_ID/{ids_str}/format/json"
        )
        resp = await client.get(url, timeout=60.0)
        resp.raise_for_status()
        data: list[dict[str, Any]] = resp.json()
        return data

    async def _fetch_all_async(
        self, sat_ids: list[str] | None = None
    ) -> list[TLERecord]:
        raw_data: list[dict[str, Any]] = []
        async with httpx.AsyncClient(timeout=httpx.Timeout(60.0)) as client:
            await self._async_login(client)
            try:
                if not sat_ids:
                    resp = await client.get(self.QUERY_URL, timeout=120.0)
                    resp.raise_for_status()
                    raw_data = resp.json()
                else:
                    chunks = [
                        sat_ids[i : i + self.CHUNK_SIZE]
                        for i in range(0, len(sat_ids), self.CHUNK_SIZE)
                    ]
                    tasks = [self._fetch_chunk(client, chunk) for chunk in chunks]
                    chunk_results = await asyncio.gather(*tasks)
                    for r in chunk_results:
                        raw_data.extend(r)
            finally:
                await self._async_logout(client)

        if not isinstance(raw_data, list):
            raise DataFetchError("Unexpected non-list response from Space-Track API.")

        parsed_records: list[TLERecord] = []
        for d in raw_data:
            try:
                valid_data = TLERecordSchema(**d)
                rec = self._parse_tle_record(valid_data.model_dump(mode="json"))
                parsed_records.append(rec)
            except Exception as e:
                logger.warning(f"Failed to validate TLE record: {e}")
                continue

        if sat_ids:
            for rec in parsed_records:
                self.cache.cache_tle(rec)

        logger.info(f"Fetched and validated {len(parsed_records)} TLE records from Space-Track")
        return parsed_records

    def _parse_tle_record(self, data: dict[str, Any]) -> TLERecord:
        epoch_str = str(data.get("EPOCH", ""))
        epoch: datetime
        try:
            epoch = datetime.fromisoformat(epoch_str.replace("Z", "+00:00"))
            if epoch.tzinfo is None:
                epoch = epoch.replace(tzinfo=UTC)
        except ValueError:
            try:
                epoch = datetime.strptime(epoch_str, "%Y-%m-%d %H:%M:%S").replace(
                    tzinfo=UTC
                )
            except ValueError:
                epoch = datetime.now(UTC)

        mean_motion = float(data.get("MEAN_MOTION", 0))
        raw_id = str(data.get("NORAD_CAT_ID", "")).strip()
        sat_id = raw_id.lstrip("0") or raw_id if raw_id.isdigit() else raw_id

        record = TLERecord(
            sat_id=sat_id,
            name=str(data.get("OBJECT_NAME", "UNKNOWN")),
            line1=str(data.get("TLE_LINE1", "")),
            line2=str(data.get("TLE_LINE2", "")),
            epoch=epoch,
            inclination_deg=float(data.get("INCLINATION", 0)),
            raan_deg=float(data.get("RA_OF_ASC_NODE", 0)),
            eccentricity=float(data.get("ECCENTRICITY", 0)),
            arg_perigee_deg=float(data.get("ARG_OF_PERICENTER", 0)),
            mean_anomaly_deg=float(data.get("MEAN_ANOMALY", 0)),
            mean_motion_rev_per_day=mean_motion,
            bstar=float(data.get("BSTAR", 0)),
            source="spacetrack",
        )

        mu = 398600.4418
        r_earth = 6371.0
        n_rad_s = mean_motion * 2.0 * math.pi / 86400.0
        altitude_km = 400.0
        if n_rad_s > 0:
            a = (mu / (n_rad_s**2)) ** (1 / 3)
            altitude_km = a - r_earth

        quality = compute_tle_quality(record, altitude_km)
        object.__setattr__(record, "quality_score", quality)
        return record
