"""
OURE Lunar - Landing Site Catalogue
===================================

Selenographic coordinates (planetocentric latitude, east-positive longitude) of
a few well-known surface locations. Values are rounded to 0.01 degree, which is
about 300 m on the Moon, and are meant for display and context only.
"""

from __future__ import annotations

from dataclasses import dataclass

from oure.core.exceptions import LunarError


@dataclass(frozen=True)
class LunarSite:
    name: str
    mission: str
    lat_deg: float
    lon_deg: float
    """East-positive longitude, -180 to 180."""
    kind: str

    def to_dict(self) -> dict[str, float | str]:
        return {
            "name": self.name,
            "mission": self.mission,
            "lat_deg": self.lat_deg,
            "lon_deg": self.lon_deg,
            "kind": self.kind,
        }


LANDING_SITES: tuple[LunarSite, ...] = (
    LunarSite("Tranquility Base", "Apollo 11", 0.67, 23.47, "crewed landing"),
    LunarSite("Oceanus Procellarum", "Apollo 12", -3.01, -23.42, "crewed landing"),
    LunarSite("Fra Mauro", "Apollo 14", -3.65, -17.47, "crewed landing"),
    LunarSite("Hadley-Apennine", "Apollo 15", 26.13, 3.63, "crewed landing"),
    LunarSite("Descartes Highlands", "Apollo 16", -8.97, 15.50, "crewed landing"),
    LunarSite("Taurus-Littrow", "Apollo 17", 20.19, 30.77, "crewed landing"),
    LunarSite("Von Karman crater", "Chang'e 4", -45.44, 177.60, "robotic landing"),
    LunarSite("Shiv Shakti point", "Chandrayaan-3", -69.37, 32.32, "robotic landing"),
    LunarSite(
        "Shackleton crater", "(Artemis target region)", -89.90, 129.78, "polar crater"
    ),
)


def get_site(name: str) -> LunarSite:
    """Find a site by (case-insensitive) name or mission."""
    key = name.strip().lower()
    for site in LANDING_SITES:
        if key in (site.name.lower(), site.mission.lower()):
            return site
    raise LunarError(f"Unknown lunar site: {name!r}")
