# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""Kepler equation Newton-Raphson solver."""

import numpy as np

from digant.core.exceptions import KeplerConvergenceError


def solve_kepler_vectorized(
    M: np.ndarray, e: np.ndarray, tol: float = 1e-12, max_iter: int = 50
) -> np.ndarray:
    E = M.copy()
    for _ in range(max_iter):
        f = E - e * np.sin(E) - M
        f_prime = 1 - e * np.cos(E)
        f_prime[f_prime < 1e-12] = 1e-12
        delta_E = f / f_prime
        E -= delta_E
        if np.all(np.abs(delta_E) < tol):
            return E

    raise KeplerConvergenceError(
        f"Kepler solver did not converge after {max_iter} iterations."
    )
