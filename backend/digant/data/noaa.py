# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""
DIGANT Data Ingestion Layer - NOAA Solar Flux Fetcher
===================================================
Caches real F10.7 data and falls back to last saved real data on outage.
"""

from __future__ import annotations

import asyncio
import json
import logging
from datetime import UTC, datetime
from typing import Any

import httpx

from digant.core.exceptions import DataFetchError
from digant.core.models import SolarFluxData

from .base import BaseDataFetcher
from .cache import CacheManager

logger = logging.getLogger("digant.data.noaa")


class NOAASolarFluxFetcher(BaseDataFetcher):
    """
    Downloads F10.7 solar flux data from NOAA's Space Weather Prediction Center.
    """

    FLUX_URL = "https://services.swpc.noaa.gov/products/summary/10cm-flux.json"
    FLUX_ARCHIVE_URL = "https://services.swpc.noaa.gov/json/f107_cm_flux.json"
    CACHE_KEY = "noaa_f107_current"
    PERSISTENT_KEY = "noaa_f107_last_real"

    def __init__(self, cache: CacheManager | None = None):
        self.cache = cache or CacheManager()
        self.last_fetch_meta: dict[str, Any] = {
            "used_fallback": False,
            "is_stale": False,
            "error": None,
            "data_timestamp": None,
        }

    def fetch(self, **kwargs: Any) -> list[SolarFluxData]:
        force_refresh = bool(kwargs.get("force_refresh", False))
        strict = bool(kwargs.get("strict", False))

        if not force_refresh:
            cached_json, meta = self.cache.get_with_meta(self.CACHE_KEY, allow_stale=False)
            if cached_json:
                logger.debug("Solar flux cache HIT")
                data = json.loads(cached_json)
                parsed = self._parse_flux(data)
                self.last_fetch_meta = {
                    "used_fallback": False,
                    "is_stale": False,
                    "error": None,
                    "data_timestamp": meta["fetched_at"] if meta else parsed.date.isoformat(),
                }
                return [parsed]

        try:
            records = self._fetch_from_network()
            if records:
                self.last_fetch_meta = {
                    "used_fallback": False,
                    "is_stale": False,
                    "error": None,
                    "data_timestamp": records[0].fetched_at.isoformat(),
                }
            return records
        except Exception as err:
            if strict:
                raise
            # Fall back to last saved real NOAA data (never fabricate fake live values)
            stale_json, stale_meta = self.cache.get_with_meta(
                self.PERSISTENT_KEY, allow_stale=True
            )
            if not stale_json:
                stale_json, stale_meta = self.cache.get_with_meta(
                    self.CACHE_KEY, allow_stale=True
                )
            if stale_json:
                data = json.loads(stale_json)
                parsed = self._parse_flux(data, is_stale=True, source="noaa_cached")
                ts = stale_meta["fetched_at"] if stale_meta else parsed.date.isoformat()
                self.last_fetch_meta = {
                    "used_fallback": True,
                    "is_stale": True,
                    "error": str(err),
                    "data_timestamp": ts,
                }
                logger.warning(
                    f"NOAA fetch failed ({err}); using last saved real F10.7 data from {ts}."
                )
                return [parsed]
            raise DataFetchError(
                f"NOAA solar flux fetch failed ({err}) and no saved real solar data exists."
            ) from err

    def _fetch_from_network(self, **kwargs: Any) -> list[SolarFluxData]:
        """Synchronous wrapper for the async network call."""
        return asyncio.run(self._fetch_from_network_async())

    async def _fetch_from_network_async(self) -> list[SolarFluxData]:
        """Performs non-blocking async fetch from NOAA."""
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.get(self.FLUX_URL)
            resp.raise_for_status()
            data = resp.json()

            result = self._parse_flux(data)
            f10_7_81day_avg = result.f10_7
            ap_index = 15.0

            try:
                arch_resp = await client.get(self.FLUX_ARCHIVE_URL)
                arch_resp.raise_for_status()
                arch_data = arch_resp.json()
                if arch_data and len(arch_data) > 0:
                    for record in reversed(arch_data):
                        mean_val = record.get("ninety_day_mean")
                        if mean_val is not None:
                            f10_7_81day_avg = float(mean_val)
                            break
            except Exception as e:
                logger.warning(
                    f"Failed to fetch NOAA archive data: {e}. Using current F10.7 as average."
                )

            now = datetime.now(UTC)
            payload_to_store = {
                "Flux": result.f10_7,
                "Flux81": f10_7_81day_avg,
                "Ap": ap_index,
                "TimeStamp": result.date.isoformat(),
                "FetchedAt": now.isoformat(),
            }
            payload_str = json.dumps(payload_to_store)
            self.cache.set(self.CACHE_KEY, payload_str, ttl_seconds=3600)
            self.cache.set(self.PERSISTENT_KEY, payload_str, ttl_seconds=3650 * 86400)

            final_result = SolarFluxData(
                date=result.date,
                f10_7=result.f10_7,
                f10_7_81day_avg=f10_7_81day_avg,
                ap_index=ap_index,
                fetched_at=now,
                is_stale=False,
                source="noaa",
            )
            logger.info(f"Solar flux F10.7={final_result.f10_7} fetched from NOAA")
            return [final_result]

    def _parse_flux(
        self,
        data: dict[str, Any] | list[Any],
        is_stale: bool = False,
        source: str = "noaa",
    ) -> SolarFluxData:
        data_dict: dict[str, Any] = {}
        if isinstance(data, list) and len(data) > 0:
            if isinstance(data[-1], dict):
                data_dict = data[-1]
            elif isinstance(data[-1], list) and len(data[-1]) > 1:
                try:
                    data_dict = {"Flux": float(data[-1][1])}
                except (ValueError, TypeError):
                    data_dict = {}
        elif isinstance(data, dict):
            data_dict = data

        flux_raw = data_dict.get("Flux") if "Flux" in data_dict else data_dict.get("flux")
        if flux_raw is None:
            raise DataFetchError("NOAA response did not contain a Flux field.")

        ts_str = data_dict.get("TimeStamp") or data_dict.get("time_tag")
        parsed_date = datetime.now(UTC)
        if isinstance(ts_str, str) and ts_str:
            try:
                parsed_date = datetime.fromisoformat(ts_str.replace("Z", "+00:00"))
                if parsed_date.tzinfo is None:
                    parsed_date = parsed_date.replace(tzinfo=UTC)
            except ValueError:
                try:
                    parsed_date = datetime.strptime(ts_str, "%Y-%m-%d %H:%M:%S").replace(
                        tzinfo=UTC
                    )
                except ValueError:
                    pass

        fetched_at_str = data_dict.get("FetchedAt")
        fetched_at = parsed_date
        if isinstance(fetched_at_str, str) and fetched_at_str:
            try:
                fetched_at = datetime.fromisoformat(fetched_at_str)
                if fetched_at.tzinfo is None:
                    fetched_at = fetched_at.replace(tzinfo=UTC)
            except ValueError:
                pass

        flux_val = float(flux_raw)
        flux81_val = float(data_dict.get("Flux81", flux_val))
        ap_val = float(data_dict.get("Ap", 15.0))

        return SolarFluxData(
            date=parsed_date,
            f10_7=flux_val,
            f10_7_81day_avg=flux81_val,
            ap_index=ap_val,
            fetched_at=fetched_at,
            is_stale=is_stale,
            source=source,
        )

    def get_current_f107(self) -> float:
        """Convenience method — returns scalar F10.7 value from NOAA or last saved real data."""
        records = self.fetch()
        return records[0].f10_7
