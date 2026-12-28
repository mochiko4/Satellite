# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""KD-Tree spatial index for O(N log N) satellite proximity queries."""

from __future__ import annotations

import numpy as np
from scipy.spatial import KDTree


class KDTreeSpatialIndex:
    def __init__(self, positions: np.ndarray):
        if (
            not isinstance(positions, np.ndarray)
            or positions.ndim != 2
            or positions.shape[1] != 3
        ):
            raise ValueError("Input 'positions' must be a NumPy array of shape (N, 3)")
        self._tree = KDTree(positions)

    def query_radius(self, point: np.ndarray, radius_km: float) -> list[int]:
        return list(self._tree.query_ball_point(point, r=radius_km))
