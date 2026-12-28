# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""Alfano (2005) Maximum Probability upper bound."""

from math import exp, log

import numpy as np


class AlfanoPcCalculator:
    def __init__(self, hard_body_radius_km: float):
        self.R = hard_body_radius_km

    def compute(
        self, b_miss: np.ndarray, C_2d: np.ndarray, propagation_age_hours: float = 0.0
    ) -> float:
        miss_distance = float(np.linalg.norm(b_miss))
        if miss_distance <= self.R:
            return 1.0
        d = miss_distance
        r = self.R
        sigma_sq = (d**2 - r**2) / (2 * log(d / (d - r)))
        pc_max = exp(-(d**2) / (2 * sigma_sq)) * (
            exp((d * r) / sigma_sq) - exp(-(d * r) / sigma_sq)
        )
        pc_max_approx = (r**2 / (d**2 * 2.718281828)) if d > 3 * r else pc_max
        return float(np.clip(pc_max_approx, 0.0, 1.0))
