# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""
DIGANT CLI - Export / CDM / PDF Report Commands (Fixed)
=====================================================
Uses real cached TLE data and current UTC epoch (no mock events).
"""

from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import click
import numpy as np

from digant.conjunction.tca_finder import TCARefinementEngine
from digant.core.models import ConjunctionEvent, StateVector
from digant.core.utils import default_covariance, tle_to_initial_state
from digant.data.cdm_writer import CDMWriter
from digant.data.oem import OEMWriter
from digant.physics.sgp4_propagator import SGP4Propagator
from digant.reporting.pdf_report import ConjunctionReportGenerator

from .main import cli
from .utils import UI


def _resolve_real_event(
    ctx: Any, primary_id: str, secondary_id: str, look_ahead_hours: float = 72.0
) -> ConjunctionEvent:
    records = {
        r.sat_id: r for r in ctx.tle_fetcher.fetch(sat_ids=[primary_id, secondary_id])
    }
    if primary_id not in records or secondary_id not in records:
        raise click.ClickException(
            f"Real TLE data missing for {primary_id} or {secondary_id}."
        )
    p_tle, s_tle = records[primary_id], records[secondary_id]
    p_state = tle_to_initial_state(p_tle)
    s_state = tle_to_initial_state(s_tle)
    p_prop = SGP4Propagator.from_tle(p_tle)
    s_prop = SGP4Propagator.from_tle(s_tle)
    now = datetime.now(UTC)
    tca_res = TCARefinementEngine().find_tca(
        p_state, p_prop, s_state, s_prop, now, now + timedelta(hours=look_ahead_hours)
    )
    if not tca_res:
        raise click.ClickException(
            f"No close approach found between {primary_id} and {secondary_id} in next {look_ahead_hours:.0f}h."
        )
    tca, miss_km = tca_res
    p_tca = p_prop.propagate_to(p_state, tca)
    s_tca = s_prop.propagate_to(s_state, tca)
    return ConjunctionEvent(
        primary_id=p_tle.sat_id,
        secondary_id=s_tle.sat_id,
        tca=tca,
        miss_distance_km=miss_km,
        relative_velocity_km_s=float(np.linalg.norm(p_tca.v - s_tca.v)),
        primary_state=p_tca,
        secondary_state=s_tca,
        primary_covariance=default_covariance(p_tle.sat_id),
        secondary_covariance=default_covariance(s_tle.sat_id),
    )


@cli.command("generate-cdm")
@click.option("--primary", required=True, help="Primary NORAD ID.")
@click.option("--secondary", required=True, help="Secondary NORAD ID.")
@click.option("--output", type=click.Path(), required=True, help="Output path for CDM.")
@click.pass_obj
def generate_cdm(ctx: Any, primary: str, secondary: str, output: str) -> None:
    """Generate a CCSDS compliant CDM file from real TLE propagation."""
    event = _resolve_real_event(ctx, primary, secondary)
    CDMWriter().write(
        event, event.primary_covariance, event.secondary_covariance, Path(output)
    )
    UI.success(f"Generated CDM for {primary} vs {secondary} at {output}")


@cli.command("report-event")
@click.option("--primary", required=True, help="Primary NORAD ID.")
@click.option("--secondary", required=True, help="Secondary NORAD ID.")
@click.option("--output", type=click.Path(), required=True, help="Output path for PDF.")
@click.pass_obj
def report_event(ctx: Any, primary: str, secondary: str, output: str) -> None:
    """Generate a PDF mission report for a real conjunction pair."""
    event = _resolve_real_event(ctx, primary, secondary)
    ConjunctionReportGenerator().generate(event, None, Path(output))
    UI.success(f"Generated PDF report for {primary} vs {secondary} at {output}")


@cli.command("export-ephemeris")
@click.option("--primary", required=True, help="NORAD catalog ID of the satellite.")
@click.option("--hours", default=24.0, show_default=True, help="Propagation span (hours).")
@click.option("--output", type=click.Path(), required=True, help="Output path for OEM file.")
@click.pass_obj
def export_ephemeris(ctx: Any, primary: str, hours: float, output: str) -> None:
    """Propagate a satellite from current UTC time and export CCSDS OEM ephemeris."""
    records = ctx.tle_fetcher.fetch(sat_ids=[primary])
    if not records:
        raise click.ClickException(f"Real TLE data not found for NORAD ID {primary}.")
    tle = records[0]
    propagator = SGP4Propagator(tle)
    start_time = datetime.now(UTC)
    dummy_state = StateVector(np.zeros(3), np.zeros(3), start_time, tle.sat_id)
    epochs = [
        start_time + timedelta(minutes=m) for m in range(0, int(hours * 60), 5)
    ]
    states = propagator.propagate_sequence(dummy_state, epochs)
    oem_data = OEMWriter.write(states)
    Path(output).write_text(oem_data, encoding="utf-8")
    UI.success(f"Successfully exported {hours:.0f}-hour ephemeris to {output}")
