# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""Foster (1992) 2D B-plane Probability of Collision & Monte Carlo fallback."""

from __future__ import annotations

import logging
from enum import Enum
from math import exp, lgamma, pi, sqrt

import numpy as np
from scipy.integrate import dblquad
from scipy.special import gammainc


class PcMethod(str, Enum):
    NUMERICAL = "numerical"
    FOSTER_SERIES = "series"
    MONTE_CARLO = "monte_carlo"


class MonteCarloSampler:
    @staticmethod
    def compute_pc(
        b_miss: np.ndarray, C_2d: np.ndarray, R_km: float, n_samples: int = 100000
    ) -> float:
        rng = np.random.default_rng(seed=42)
        samples = rng.multivariate_normal(b_miss, C_2d, n_samples)
        dists = np.linalg.norm(samples, axis=1)
        return float(np.sum(dists < R_km) / n_samples)


class FosterPcCalculator:
    def __init__(
        self,
        hard_body_radius_km: float,
        method: PcMethod = PcMethod.NUMERICAL,
        integration_sigma: float = 5.0,
        series_terms: int = 5,
        use_mc_fallback: bool = True,
        mc_samples: int = 100000,
    ):
        self.R = hard_body_radius_km
        self.method = method
        self.integration_sigma = integration_sigma
        self.series_terms = series_terms
        self.use_mc_fallback = use_mc_fallback
        self.mc_samples = mc_samples

    def compute(
        self, b_miss: np.ndarray, C_2d: np.ndarray, propagation_age_hours: float = 0.0
    ) -> float:
        logger = logging.getLogger("digant.risk.foster")
        miss_distance = float(np.linalg.norm(b_miss))
        if (self.method == PcMethod.MONTE_CARLO) or (
            self.use_mc_fallback
            and (propagation_age_hours > 8.0 or miss_distance < 3.0 * self.R)
        ):
            logger.debug("FosterPcCalculator: Using MONTE_CARLO.")
            self.method = PcMethod.MONTE_CARLO
            return MonteCarloSampler.compute_pc(
                b_miss, C_2d, self.R, n_samples=self.mc_samples
            )

        if self.method == PcMethod.NUMERICAL:
            return self._numerical_integration(b_miss, C_2d)
        return self._foster_series(b_miss, C_2d)

    def _numerical_integration(self, b: np.ndarray, C: np.ndarray) -> float:
        C_inv = np.linalg.pinv(C)
        det_C = float(np.linalg.det(C))
        if det_C <= 0:
            return 1.0 if float(np.linalg.norm(b)) <= self.R else 0.0
        norm_factor = 1.0 / (2 * pi * sqrt(det_C))
        R_sq = self.R**2

        sigma_x = sqrt(max(float(C[0, 0]), 1e-18))
        sigma_z = sqrt(max(float(C[1, 1]), 1e-18))
        xi_lo = -self.integration_sigma * sigma_x
        xi_hi = self.integration_sigma * sigma_x

        def python_integrand(zeta: float, xi: float) -> float:
            if xi**2 + zeta**2 > R_sq:
                return 0.0
            u = np.array([xi - b[0], zeta - b[1]])
            return norm_factor * exp(-0.5 * float(u @ C_inv @ u))

        result, _ = dblquad(
            python_integrand,
            xi_lo,
            xi_hi,
            lambda _xi: -self.integration_sigma * sigma_z,
            lambda _xi: self.integration_sigma * sigma_z,
            epsabs=1e-12,
            epsrel=1e-8,
        )
        return float(np.clip(result, 0.0, 1.0))

    def _foster_series(self, b: np.ndarray, C: np.ndarray) -> float:
        eigenvalues, _ = np.linalg.eigh(C)
        lam1, lam2 = sorted(np.abs(eigenvalues) + 1e-15)
        C_inv = np.linalg.pinv(C)
        u = max(0.5 * float(b @ C_inv @ b), 1e-12)
        v = self.R**2 / (2 * np.sqrt(lam1 * lam2))

        pc = 0.0
        for n in range(self.series_terms):
            log_weight = -u + n * np.log(u) - lgamma(n + 1)
            pc += exp(log_weight) * float(gammainc(n + 1, v))
        return float(np.clip(pc, 0.0, 1.0))
