# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""Process noise covariance model."""

import numpy as np


class ProcessNoiseModel:
    def __init__(self, q_scale: float = 1e-10):
        self.q_scale = q_scale

    def get_noise_matrix(self, dt_seconds: float) -> np.ndarray:
        q = np.zeros((6, 6))
        eye = np.eye(3)
        q[:3, :3] = eye * self.q_scale * (dt_seconds**3) / 3.0
        q[3:, 3:] = eye * self.q_scale * dt_seconds
        q[:3, 3:] = eye * self.q_scale * (dt_seconds**2) / 2.0
        q[3:, :3] = eye * self.q_scale * (dt_seconds**2) / 2.0
        return q
