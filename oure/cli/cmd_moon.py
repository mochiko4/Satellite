"""
OURE CLI - Moon Command (Lunar State, Phases, Sites and Orbiters)
=================================================================
"""

from datetime import UTC, datetime

import click
from rich.table import Table

from oure.core.exceptions import DataFetchError, LunarError
from oure.lunar.moon import moon_state, next_phase
from oure.lunar.orbiters import LUNAR_ORBITERS, fetch_orbiter_state
from oure.lunar.sites import LANDING_SITES

from .main import cli
from .utils import UI, console

_PHASES = {"new": 0.0, "first-quarter": 90.0, "full": 180.0, "last-quarter": 270.0}


def _parse_time(value: str | None) -> datetime | None:
    if value is None:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise click.BadParameter("use ISO 8601, e.g. 2026-11-12T12:00:00Z") from exc
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


@cli.command()
@click.option("--time", "time_", default=None, help="ISO 8601 UTC time (default: now).")
@click.option("--sites", is_flag=True, help="List landing sites.")
@click.option(
    "--orbiter",
    type=click.Choice(sorted(LUNAR_ORBITERS), case_sensitive=False),
    default=None,
    help="Fetch an orbiter's altitude/speed/period from NASA JPL Horizons (needs internet).",
)
def moon(time_: str | None, sites: bool, orbiter: str | None) -> None:
    """Show the Moon's state, next phases, landing sites and orbiter geometry."""
    when = _parse_time(time_)
    UI.header("Lunar Mode", "Moon state, phases and orbiters")

    state = moon_state(when)
    table = Table(show_header=False, box=None, padding=(0, 2))
    table.add_row("Time (UTC)", state.time.strftime("%Y-%m-%d %H:%M:%S"))
    table.add_row(
        "Phase", f"{state.phase_name} ({100 * state.illuminated_fraction:.1f}% lit)"
    )
    table.add_row(
        "Distance",
        f"{state.distance_km:,.0f} km ({state.light_time_s:.2f} s light time)",
    )
    table.add_row("Angular diameter", f"{state.angular_diameter_deg:.3f} deg")
    table.add_row(
        "Moon overhead at",
        f"{state.sublunar_lat_deg:+.1f} deg lat, {state.sublunar_lon_deg:+.1f} deg lon",
    )
    for label, elong in _PHASES.items():
        table.add_row(
            f"Next {label}",
            next_phase(state.time, elong).strftime("%Y-%m-%d %H:%M UTC"),
        )
    console.print(table)

    if sites:
        sites_table = Table(title="Lunar sites", title_style="bold magenta")
        for col in ("Name", "Mission", "Lat", "Lon", "Kind"):
            sites_table.add_column(col)
        for s in LANDING_SITES:
            sites_table.add_row(
                s.name, s.mission, f"{s.lat_deg:+.2f}", f"{s.lon_deg:+.2f}", s.kind
            )
        console.print(sites_table)

    if orbiter:
        try:
            o = fetch_orbiter_state(orbiter, when)
        except (LunarError, DataFetchError) as exc:
            UI.error(
                str(exc),
                "Horizons only covers the span of the spacecraft's trajectory file.",
            )
            raise SystemExit(1) from exc
        console.print(
            f"[bold]{o.name}[/bold]: altitude {o.altitude_km:,.1f} km, speed {o.speed_km_s:.3f} km/s, "
            f"period {o.period_min:.1f} min, eccentricity {o.eccentricity:.4f}"
        )
