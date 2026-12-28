# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""Chan (1997) isotropic series method for Probability of Collision."""

from __future__ import annotations

import logging
from math import exp, lgamma

import numpy as np
from scipy.special import gammainc

from .foster import MonteCarloSampler, PcMethod

logger = logging.getLogger("digant.risk.chan")


class ChanPcCalculator:
    def __init__(
        self,
        hard_body_radius_km: float,
        series_terms: int = 10,
        use_mc_fallback: bool = True,
    ):
        self.R = hard_body_radius_km
        self.series_terms = series_terms
        self.use_mc_fallback = use_mc_fallback
        self.method = PcMethod.FOSTER_SERIES

    def compute(
        self, b_miss: np.ndarray, C_2d: np.ndarray, propagation_age_hours: float = 0.0
    ) -> float:
        miss_distance = float(np.linalg.norm(b_miss))
        if self.use_mc_fallback and (
            propagation_age_hours > 8.0 or miss_distance < 3.0 * self.R
        ):
            self.method = PcMethod.MONTE_CARLO
            return MonteCarloSampler.compute_pc(b_miss, C_2d, self.R)
        return self._chan_series(b_miss, C_2d)

    def _chan_series(self, b: np.ndarray, C: np.ndarray) -> float:
        det_C = float(np.linalg.det(C))
        if det_C <= 1e-20:
            return 1.0 if float(np.linalg.norm(b)) <= self.R else 0.0

        C_inv = np.linalg.pinv(C)
        u = max(0.5 * float(b @ C_inv @ b), 1e-12)
        eigenvalues, _ = np.linalg.eigh(C)
        lam1, lam2 = sorted(np.abs(eigenvalues) + 1e-15)
        v = self.R**2 / (2 * np.sqrt(lam1 * lam2))
        v_log = max(float(v), 1e-300)

        pc = 0.0
        for m in range(self.series_terms):
            log_weight = -v + m * np.log(v_log) - lgamma(m + 1)
            pc += float(exp(log_weight) * gammainc(m + 1, u))
        return float(np.clip(pc, 0.0, 1.0))
