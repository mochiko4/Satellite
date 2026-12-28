# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""B-plane coordinate system and covariance projection."""

from __future__ import annotations

import numpy as np

from digant.core.exceptions import BPlaneError
from digant.core.models import BPlaneProjection, ConjunctionEvent


class BPlaneProjector:
    def project(self, event: ConjunctionEvent) -> BPlaneProjection:
        r_p = event.primary_state.r
        r_s = event.secondary_state.r
        v_p = event.primary_state.v
        v_s = event.secondary_state.v

        dr = r_p - r_s
        dv = v_p - v_s

        v_mag = float(np.linalg.norm(dv))
        if v_mag < 1e-9:
            raise BPlaneError("Relative velocity is near zero, B-plane is undefined.")

        v_hat = dv / v_mag
        ref = np.array([0.0, 0.0, 1.0])
        if abs(float(np.dot(v_hat, ref))) > 0.99:
            ref = np.array([0.0, 1.0, 0.0])

        xi_hat = np.cross(ref, v_hat)
        xi_hat /= np.linalg.norm(xi_hat)
        zeta_hat = np.cross(v_hat, xi_hat)
        zeta_hat /= np.linalg.norm(zeta_hat)

        T = np.array([xi_hat, zeta_hat])
        T_full = np.zeros((2, 6))
        T_full[:, :3] = T

        C_combined = event.primary_covariance.matrix + event.secondary_covariance.matrix
        C_2d = T_full @ C_combined @ T_full.T
        b_vec_2d = T @ dr

        return BPlaneProjection(
            xi_hat=xi_hat,
            zeta_hat=zeta_hat,
            T_matrix=T,
            b_vec_2d=b_vec_2d,
            C_2d=C_2d,
        )
