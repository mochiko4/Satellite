"""
OURE Lunar - Orbiter Geometry and JPL Horizons Client
=====================================================

Turns a Moon-centred state vector into altitude, speed, orbital period and
eccentricity (two-body, point-mass Moon), and fetches such a state vector for a
spacecraft from the public NASA/JPL Horizons API.

Notes
-----
* Altitude is measured above the *mean* lunar radius (1737.4 km); local terrain
  is not modelled.
* Two-body elements ignore lunar mass concentrations, so the real period of a
  low lunar orbit drifts from the value reported here.
* Horizons only serves a spacecraft for the time span covered by its published
  trajectory file; outside it the request fails and a ``DataFetchError`` is
  raised.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import httpx
import numpy as np

from oure.core.exceptions import DataFetchError, LunarError
from oure.lunar.moon import MU_MOON_KM3_S2, R_MOON_KM

HORIZONS_URL = "https://ssd.jpl.nasa.gov/api/horizons.api"


@dataclass(frozen=True)
class LunarOrbiterInfo:
    name: str
    horizons_id: str
    description: str


LUNAR_ORBITERS: dict[str, LunarOrbiterInfo] = {
    "LRO": LunarOrbiterInfo("LRO", "-85", "Lunar Reconnaissance Orbiter (NASA)"),
}
"""Orbiters this module knows the Horizons id of. Add more after checking the id
at https://ssd.jpl.nasa.gov/horizons/ (the id is the 'Target body' number)."""


@dataclass(frozen=True)
class OrbiterState:
    name: str
    time: datetime
    position_km: tuple[float, float, float]
    velocity_km_s: tuple[float, float, float]
    altitude_km: float
    speed_km_s: float
    semi_major_axis_km: float
    eccentricity: float
    period_min: float

    def to_dict(self) -> dict[str, object]:
        return {
            "name": self.name,
            "time": self.time.isoformat(),
            "position_km": [round(x, 3) for x in self.position_km],
            "velocity_km_s": [round(x, 5) for x in self.velocity_km_s],
            "altitude_km": round(self.altitude_km, 2),
            "speed_km_s": round(self.speed_km_s, 4),
            "semi_major_axis_km": round(self.semi_major_axis_km, 2),
            "eccentricity": round(self.eccentricity, 5),
            "period_min": round(self.period_min, 3),
        }


def orbiter_from_state_vector(
    name: str,
    when: datetime,
    r_km: tuple[float, float, float],
    v_km_s: tuple[float, float, float],
) -> OrbiterState:
    """Derive altitude, speed and two-body elements from a Moon-centred state."""
    r = np.asarray(r_km, dtype=float)
    v = np.asarray(v_km_s, dtype=float)
    rn = float(np.linalg.norm(r))
    vn = float(np.linalg.norm(v))
    if rn <= 0.0:
        raise LunarError("Position vector has zero length")

    energy = 0.5 * vn**2 - MU_MOON_KM3_S2 / rn
    if energy >= 0.0:
        raise LunarError("State is not bound to the Moon (escape trajectory)")

    a = -MU_MOON_KM3_S2 / (2.0 * energy)
    e_vec = (
        (vn**2 - MU_MOON_KM3_S2 / rn) * r - float(np.dot(r, v)) * v
    ) / MU_MOON_KM3_S2
    period_s = 2.0 * math.pi * math.sqrt(a**3 / MU_MOON_KM3_S2)

    return OrbiterState(
        name=name,
        time=when,
        position_km=(float(r[0]), float(r[1]), float(r[2])),
        velocity_km_s=(float(v[0]), float(v[1]), float(v[2])),
        altitude_km=rn - R_MOON_KM,
        speed_km_s=vn,
        semi_major_axis_km=a,
        eccentricity=float(np.linalg.norm(e_vec)),
        period_min=period_s / 60.0,
    )


def parse_horizons_vectors(
    result_text: str,
) -> tuple[tuple[float, float, float], tuple[float, float, float]]:
    """
    Parse the first data row of a Horizons VECTORS table (CSV, ``VEC_TABLE=2``).

    Each row looks like ``JDTDB, calendar date, X, Y, Z, VX, VY, VZ,``.
    """
    if "$$SOE" not in result_text or "$$EOE" not in result_text:
        raise DataFetchError("Horizons reply has no ephemeris table ($$SOE/$$EOE)")
    block = result_text.split("$$SOE", 1)[1].split("$$EOE", 1)[0].strip()
    if not block:
        raise DataFetchError("Horizons ephemeris table is empty")
    fields = [f.strip() for f in block.splitlines()[0].split(",") if f.strip()]
    try:
        x, y, z, vx, vy, vz = (float(f) for f in fields[-6:])
    except ValueError as exc:
        raise DataFetchError(f"Cannot parse Horizons row: {fields!r}") from exc
    return (x, y, z), (vx, vy, vz)


def fetch_orbiter_state(
    orbiter: str,
    when: datetime | None = None,
    client: httpx.Client | None = None,
) -> OrbiterState:
    """Fetch an orbiter's Moon-centred state from JPL Horizons and derive its geometry."""
    key = orbiter.strip().upper()
    if key not in LUNAR_ORBITERS:
        raise LunarError(
            f"Unknown orbiter {orbiter!r}. Known: {', '.join(sorted(LUNAR_ORBITERS))}"
        )
    info = LUNAR_ORBITERS[key]

    when = (when or datetime.now(UTC)).astimezone(UTC)
    stop = when + timedelta(minutes=2)
    params = {
        "format": "json",
        "COMMAND": f"'{info.horizons_id}'",
        "OBJ_DATA": "'NO'",
        "MAKE_EPHEM": "'YES'",
        "EPHEM_TYPE": "'VECTORS'",
        "CENTER": "'500@301'",  # body centre of the Moon
        "START_TIME": f"'{when:%Y-%m-%d %H:%M}'",
        "STOP_TIME": f"'{stop:%Y-%m-%d %H:%M}'",
        "STEP_SIZE": "'1m'",
        "VEC_TABLE": "'2'",
        "OUT_UNITS": "'KM-S'",
        "CSV_FORMAT": "'YES'",
    }

    own_client = client is None
    http = client or httpx.Client(timeout=20.0)
    try:
        resp = http.get(HORIZONS_URL, params=params)
        resp.raise_for_status()
        payload = resp.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise DataFetchError(f"JPL Horizons request failed: {exc}") from exc
    finally:
        if own_client:
            http.close()

    r, v = parse_horizons_vectors(str(payload.get("result", "")))
    return orbiter_from_state_vector(info.name, when, r, v)
