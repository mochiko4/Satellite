"""Lunar endpoints: Moon state, phase search, landing sites and orbiter geometry."""

from datetime import UTC, datetime
from typing import Literal

from fastapi import APIRouter, HTTPException, Query

from oure.core.exceptions import DataFetchError, LunarError
from oure.lunar.moon import moon_state, next_phase
from oure.lunar.orbiters import LUNAR_ORBITERS, fetch_orbiter_state
from oure.lunar.sites import LANDING_SITES

router = APIRouter(prefix="/moon", tags=["moon"])

_PHASE_ELONGATION = {
    "new": 0.0,
    "first_quarter": 90.0,
    "full": 180.0,
    "last_quarter": 270.0,
}


def _parse_time(value: str | None) -> datetime | None:
    if value is None:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="time must be ISO 8601") from exc
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


@router.get("/now")
def moon_now(
    time: str | None = Query(None, description="ISO 8601 UTC time; default is now"),
) -> dict[str, float | str]:
    """Distance, phase, illumination and sub-lunar point of the Moon."""
    return moon_state(_parse_time(time)).to_dict()


@router.get("/next-phase")
def moon_next_phase(
    phase: Literal["new", "first_quarter", "full", "last_quarter"] = "full",
    after: str | None = Query(None, description="ISO 8601 UTC time; default is now"),
) -> dict[str, str]:
    """Time of the next new, quarter or full Moon."""
    when = next_phase(_parse_time(after), _PHASE_ELONGATION[phase])
    return {"phase": phase, "time": when.isoformat()}


@router.get("/sites")
def moon_sites() -> list[dict[str, float | str]]:
    """Catalogue of landing sites and the south-polar Artemis target region."""
    return [site.to_dict() for site in LANDING_SITES]


@router.get("/orbiters")
def moon_orbiters() -> list[dict[str, str]]:
    """Orbiters whose geometry can be fetched."""
    return [
        {"name": o.name, "horizons_id": o.horizons_id, "description": o.description}
        for o in LUNAR_ORBITERS.values()
    ]


@router.get("/orbiters/{name}")
def moon_orbiter_state(
    name: str,
    time: str | None = Query(None, description="ISO 8601 UTC time; default is now"),
) -> dict[str, object]:
    """Altitude, speed and period of a lunar orbiter, from NASA/JPL Horizons."""
    try:
        return fetch_orbiter_state(name, _parse_time(time)).to_dict()
    except LunarError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except DataFetchError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
