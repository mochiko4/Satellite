# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""Impulsive maneuver propagator."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta

import numpy as np

from digant.core.models import StateVector
from digant.physics.base import BasePropagator


@dataclass
class Maneuver:
    burn_epoch: datetime
    delta_v_eci: np.ndarray


class ManeuverPropagator(BasePropagator):
    def __init__(self, base_propagator: BasePropagator, maneuvers: list[Maneuver]):
        self._base = base_propagator
        self.maneuvers = sorted(maneuvers, key=lambda m: m.burn_epoch)

    def propagate(self, state: StateVector, dt_seconds: float) -> StateVector:
        return self.propagate_to(state, state.epoch + timedelta(seconds=dt_seconds))

    def propagate_to(self, state: StateVector, target_epoch: datetime) -> StateVector:
        current_state = state
        if target_epoch >= state.epoch:
            for man in self.maneuvers:
                if current_state.epoch < man.burn_epoch <= target_epoch:
                    current_state = self._base.propagate_to(current_state, man.burn_epoch)
                    new_v = current_state.v + man.delta_v_eci
                    current_state = StateVector(
                        r=current_state.r,
                        v=new_v,
                        epoch=man.burn_epoch,
                        sat_id=current_state.sat_id,
                    )

        if current_state.epoch != target_epoch:
            current_state = self._base.propagate_to(current_state, target_epoch)
        return current_state

    def propagate_many_to(
        self, states: np.ndarray, initial_epoch: datetime, target_epoch: datetime
    ) -> np.ndarray:
        out_states = np.empty_like(states)
        for i in range(len(states)):
            sv = StateVector(
                r=states[i, :3], v=states[i, 3:], epoch=initial_epoch, sat_id="TBD"
            )
            res_sv = self.propagate_to(sv, target_epoch)
            out_states[i, :3] = res_sv.r
            out_states[i, 3:] = res_sv.v
        return out_states
