# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""Propagator factory assembling SGP4 or HPOP propagators."""

from __future__ import annotations

import logging

from digant.core.constants import SOLAR_FLUX_MEAN_SFU
from digant.core.models import TLERecord

from .base import BasePropagator
from .numerical import NumericalPropagator
from .sgp4_propagator import SGP4Propagator

logger = logging.getLogger("digant.physics.factory")


class PropagatorFactory:
    @staticmethod
    def build(
        tle: TLERecord,
        solar_flux: float = SOLAR_FLUX_MEAN_SFU,
        use_analytical: bool = True,
        include_srp: bool = False,
        use_third_body: bool = False,
        cd: float = 2.2,
        cr: float = 1.2,
        area_m2: float = 10.0,
        mass_kg: float = 500.0,
        ap: float = 4.0,
        backend: str = "native",
    ) -> BasePropagator:
        if backend == "orekit":
            from .orekit_backend import OrekitPropagator

            return OrekitPropagator(tle, use_numerical=not use_analytical)

        if use_analytical:
            return SGP4Propagator.from_tle(tle)

        return NumericalPropagator(
            cd=cd,
            cr=cr,
            area_m2=area_m2,
            mass_kg=mass_kg,
            solar_flux=solar_flux,
            include_srp=include_srp,
            ap=ap,
            use_third_body=use_third_body,
        )
