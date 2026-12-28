# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""Schmidt-Kalman Filter with ASNC for radar observation updates."""

import numpy as np
from scipy.stats import chi2

from digant.core.models import CovarianceMatrix


class SchmidtKalmanFilter:
    def __init__(
        self, sensor_noise_m: float = 10.0, consider_params_variance: float = 1e-6
    ):
        self.r_sensor = np.eye(3) * (sensor_noise_m / 1000.0) ** 2
        self.c_param = np.eye(3) * consider_params_variance

    def simulate_radar_update(
        self, prior_cov: CovarianceMatrix, observed_residual: np.ndarray | None = None
    ) -> CovarianceMatrix:
        p_minus = prior_cov.matrix
        h = np.zeros((3, 6))
        h[:, :3] = np.eye(3)

        q_adaptive = np.zeros((6, 6))
        if observed_residual is not None:
            s_expected = h @ p_minus @ h.T + self.r_sensor
            s_inv = np.linalg.pinv(s_expected)
            mahalanobis_sq = float(observed_residual.T @ s_inv @ observed_residual)
            if mahalanobis_sq > float(chi2.ppf(0.95, df=3)):
                inflation_factor = (mahalanobis_sq / 3.0) * 1e-4
                q_adaptive[:3, :3] = np.eye(3) * inflation_factor

        p_consider = p_minus + q_adaptive
        h_c = np.zeros((6, 3))
        h_c[3:, :] = np.eye(3)
        p_augmented = p_consider + h_c @ self.c_param @ h_c.T

        s = h @ p_augmented @ h.T + self.r_sensor
        k = p_augmented @ h.T @ np.linalg.pinv(s)

        ikh = np.eye(6) - k @ h
        p_plus = ikh @ p_augmented @ ikh.T + k @ self.r_sensor @ k.T
        p_plus = 0.5 * (p_plus + p_plus.T)

        return CovarianceMatrix(
            matrix=p_plus,
            epoch=prior_cov.epoch,
            sat_id=prior_cov.sat_id,
            frame=prior_cov.frame,
        )

    def validate_covariance_realism(
        self, residuals: np.ndarray, expected_covs: list[np.ndarray]
    ) -> dict[str, float]:
        n_samples = len(residuals)
        mahalanobis_sq = np.zeros(n_samples)
        for i in range(n_samples):
            s_inv = np.linalg.pinv(expected_covs[i])
            mahalanobis_sq[i] = float(residuals[i].T @ s_inv @ residuals[i])

        threshold_95 = float(chi2.ppf(0.95, df=3))
        return {
            "nees": float(np.mean(mahalanobis_sq)),
            "expected_nees": 3.0,
            "within_95_ci_fraction": float(
                np.sum(mahalanobis_sq <= threshold_95) / n_samples
            ),
            "expected_95_ci_fraction": 0.95,
        }


SensorTaskingSimulator = SchmidtKalmanFilter
