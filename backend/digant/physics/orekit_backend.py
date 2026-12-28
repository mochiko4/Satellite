# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""Optional Orekit backend wrapper."""

from datetime import datetime
from typing import Any

from digant.core.models import StateVector, TLERecord
from digant.physics.base import BasePropagator


class OrekitPropagator(BasePropagator):
    def __init__(self, tle: TLERecord, use_numerical: bool = False):
        self.tle = tle
        self.use_numerical = use_numerical
        try:
            import orekit

            orekit.initVM()
            self._orekit_available = True
        except ImportError:
            self._orekit_available = False
            raise ImportError(
                "The 'orekit' package is not installed. \n\n"
                "Orekit is an optional high-fidelity backend for DIGANT.\n"
                "Install it manually via conda:\n"
                "    conda install -c conda-forge orekit\n\n"
                "Or stick to the default native Python HPOP/SGP4 backend."
            ) from None

    def propagate(self, state: StateVector, dt_seconds: float) -> StateVector:
        raise NotImplementedError("Orekit preview.")

    def propagate_to(self, state: StateVector, target_epoch: datetime) -> StateVector:
        raise NotImplementedError("Orekit preview.")

    def propagate_many_to(
        self, states: Any, initial_epoch: datetime, target_epoch: datetime
    ) -> Any:
        raise NotImplementedError("Orekit preview.")
