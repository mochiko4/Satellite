# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""Simplified NASA Standard Breakup Model for hypervelocity debris clouds."""

from __future__ import annotations

import logging
from datetime import datetime

import numpy as np

from digant.core.models import StateVector

logger = logging.getLogger("digant.physics.breakup")


class BreakupModel:
    @staticmethod
    def simulate_collision(
        state1: StateVector,
        mass1_kg: float,
        state2: StateVector,
        mass2_kg: float,
        tca: datetime,
        num_fragments: int = 1000,
        random_seed: int | None = 42,
    ) -> list[StateVector]:
        rng = np.random.default_rng(random_seed)
        v1 = state1.v
        v2 = state2.v
        m_tot = mass1_kg + mass2_kg
        v_com = (mass1_kg * v1 + mass2_kg * v2) / m_tot
        r_impact = state1.r
        v_rel = np.linalg.norm(v1 - v2)

        v_impact = max(float(v_rel), 1e-6)
        mu_log_dv = np.log(0.02 * np.sqrt(v_impact))
        sigma_log_dv = 0.55

        dv_magnitudes = rng.lognormal(
            mean=mu_log_dv, sigma=sigma_log_dv, size=num_fragments
        )
        dv_magnitudes = np.clip(dv_magnitudes, 0.001, 3.0)

        phi = rng.uniform(0, 2 * np.pi, num_fragments)
        costheta = rng.uniform(-1, 1, num_fragments)
        theta = np.arccos(costheta)

        directions = np.column_stack(
            [np.sin(theta) * np.cos(phi), np.sin(theta) * np.sin(phi), np.cos(theta)]
        )
        v_fragments = v_com + directions * dv_magnitudes[:, np.newaxis]

        debris_states = [
            StateVector(
                r=r_impact.copy(),
                v=v_fragments[i],
                epoch=tca,
                sat_id=f"DEBRIS_{state1.sat_id}_{i:05d}",
            )
            for i in range(num_fragments)
        ]
        logger.info(
            f"Simulated collision at {tca}. V_rel = {v_rel:.2f} km/s. Spawned {num_fragments} fragments."
        )
        return debris_states
