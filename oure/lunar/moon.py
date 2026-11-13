"""
OURE Lunar - Moon State
=======================

Where the Moon is, how far away it is and how much of it is lit, computed
from astropy's built-in ephemeris (no downloads, no network, no IERS tables).

Accuracy is that of astropy's built-in low-precision ephemeris. Phase times
agree with published new/full moon times to about a minute (see the tests); it
is intended for display and mission-planning context, not as a replacement for
a JPL DE ephemeris.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import astropy.units as u
import numpy as np
from astropy.coordinates import GeocentricTrueEcliptic, get_body
from astropy.time import Time
from scipy.optimize import brentq

C_KM_S: float = 299_792.458
"""Speed of light (km/s)."""

R_MOON_KM: float = 1737.4
"""Mean lunar radius (km)."""

MU_MOON_KM3_S2: float = 4902.800066
"""Standard gravitational parameter of the Moon (km^3/s^2)."""

SYNODIC_MONTH_DAYS: float = 29.530588
"""Mean length of the lunar day/phase cycle (Earth days)."""

PHASE_NAMES: tuple[str, ...] = (
    "New Moon",
    "Waxing Crescent",
    "First Quarter",
    "Waxing Gibbous",
    "Full Moon",
    "Waning Gibbous",
    "Last Quarter",
    "Waning Crescent",
)


@dataclass(frozen=True)
class MoonState:
    """Snapshot of the Moon as seen from the centre of the Earth."""

    time: datetime
    distance_km: float
    light_time_s: float
    angular_diameter_deg: float
    elongation_deg: float
    """Ecliptic longitude of the Moon minus the Sun, 0-360 (0 new, 180 full)."""
    phase_angle_deg: float
    """Sun-Moon-Earth angle, 0 at full Moon and 180 at new Moon."""
    illuminated_fraction: float
    phase_name: str
    sublunar_lat_deg: float
    sublunar_lon_deg: float
    """Point on Earth where the Moon is at the zenith (geocentric latitude)."""

    def to_dict(self) -> dict[str, float | str]:
        return {
            "time": self.time.isoformat(),
            "distance_km": round(self.distance_km, 1),
            "light_time_s": round(self.light_time_s, 4),
            "angular_diameter_deg": round(self.angular_diameter_deg, 4),
            "elongation_deg": round(self.elongation_deg, 3),
            "phase_angle_deg": round(self.phase_angle_deg, 3),
            "illuminated_percent": round(100.0 * self.illuminated_fraction, 2),
            "phase_name": self.phase_name,
            "sublunar_lat_deg": round(self.sublunar_lat_deg, 3),
            "sublunar_lon_deg": round(self.sublunar_lon_deg, 3),
        }


def _as_utc(when: datetime | None) -> datetime:
    if when is None:
        return datetime.now(UTC)
    if when.tzinfo is None:
        return when.replace(tzinfo=UTC)
    return when.astimezone(UTC)


def _make_time(when: datetime) -> Time:
    t = Time(when, scale="utc")
    # Treat UT1 == UTC (error < 0.9 s, i.e. < 0.004 deg of Earth rotation).
    # This keeps the module working offline, with no IERS download.
    t.delta_ut1_utc = 0.0
    return t


def phase_name_from_elongation(elongation_deg: float) -> str:
    """Map an elongation (0-360 deg) onto one of the eight classic phase names."""
    idx = int(((elongation_deg % 360.0) + 22.5) // 45.0) % 8
    return PHASE_NAMES[idx]


def elongation_deg(when: datetime) -> float:
    """Moon minus Sun ecliptic longitude at ``when``, in [0, 360)."""
    t = _make_time(_as_utc(when))
    frame = GeocentricTrueEcliptic(obstime=t)
    lon_moon = get_body("moon", t).transform_to(frame).lon.to_value(u.deg)
    lon_sun = get_body("sun", t).transform_to(frame).lon.to_value(u.deg)
    return float((lon_moon - lon_sun) % 360.0)


def moon_state(when: datetime | None = None) -> MoonState:
    """Compute the :class:`MoonState` for ``when`` (default: now, UTC)."""
    when = _as_utc(when)
    t = _make_time(when)

    moon = get_body("moon", t)
    sun = get_body("sun", t)
    r_moon = np.asarray(moon.cartesian.xyz.to_value(u.km), dtype=float)
    r_sun = np.asarray(sun.cartesian.xyz.to_value(u.km), dtype=float)

    distance = float(np.linalg.norm(r_moon))

    # Sun-Moon-Earth angle (phase angle) from the Moon's point of view.
    to_earth = -r_moon
    to_sun = r_sun - r_moon
    cos_i = float(
        np.dot(to_earth, to_sun) / (np.linalg.norm(to_earth) * np.linalg.norm(to_sun))
    )
    phase_angle = math.degrees(math.acos(max(-1.0, min(1.0, cos_i))))
    fraction = 0.5 * (1.0 + cos_i)

    elong = elongation_deg(when)

    # Sub-lunar point: geocentric declination, and right ascension minus GMST.
    dec = float(moon.dec.to_value(u.deg))
    ra = float(moon.ra.to_value(u.deg))
    gmst = float(t.sidereal_time("apparent", "greenwich").to_value(u.deg))
    lon = ((ra - gmst + 180.0) % 360.0) - 180.0

    return MoonState(
        time=when,
        distance_km=distance,
        light_time_s=distance / C_KM_S,
        angular_diameter_deg=math.degrees(2.0 * math.atan(R_MOON_KM / distance)),
        elongation_deg=elong,
        phase_angle_deg=phase_angle,
        illuminated_fraction=fraction,
        phase_name=phase_name_from_elongation(elong),
        sublunar_lat_deg=dec,
        sublunar_lon_deg=lon,
    )


def next_phase(
    after: datetime | None = None, target_elongation_deg: float = 180.0
) -> datetime:
    """
    Find the next time the elongation reaches ``target_elongation_deg``.

    Use 0 for new moon, 90 first quarter, 180 full moon, 270 last quarter.
    """
    start = _as_utc(after)
    target = target_elongation_deg % 360.0

    def err(days: float) -> float:
        e = elongation_deg(start + timedelta(days=days))
        return ((e - target + 180.0) % 360.0) - 180.0

    # Elongation grows ~12.2 deg/day, so a 1-day step never skips a crossing.
    prev_day = 0.0
    prev_err = err(prev_day)
    for step in range(1, 33):
        day = float(step)
        cur_err = err(day)
        if prev_err < 0.0 <= cur_err and abs(cur_err - prev_err) < 180.0:
            root = brentq(err, prev_day, day, xtol=1e-6)
            return start + timedelta(days=float(root))
        prev_day, prev_err = day, cur_err
    raise RuntimeError("No phase crossing found within 32 days")  # pragma: no cover
