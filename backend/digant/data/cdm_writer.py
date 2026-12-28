# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""CCSDS 508.0-B-1 compliant CDM writer."""

from datetime import UTC, datetime
from pathlib import Path
from typing import cast

import numpy as np

from digant.core.models import ConjunctionEvent, CovarianceMatrix, StateVector


class CDMWriter:
    """Generates CCSDS 508.0-B-1 compliant CDM files from DIGANT results."""

    def _eci_to_rtn_rotation(self, r_eci: np.ndarray, v_eci: np.ndarray) -> np.ndarray:
        r_norm = r_eci / np.linalg.norm(r_eci)
        h = np.cross(r_eci, v_eci)
        n_norm = h / np.linalg.norm(h)
        t_norm = np.cross(n_norm, r_norm)
        return np.vstack([r_norm, t_norm, n_norm])

    def _cov_eci_to_rtn(self, state: StateVector, cov: CovarianceMatrix) -> np.ndarray:
        R = self._eci_to_rtn_rotation(state.r, state.v)
        R6 = np.zeros((6, 6))
        R6[:3, :3] = R
        R6[3:, 3:] = R
        cov_rtn = R6 @ cov.matrix @ R6.T
        return cast("np.ndarray", cov_rtn)

    def render(
        self,
        event: ConjunctionEvent,
        cov1: CovarianceMatrix,
        cov2: CovarianceMatrix,
        pc: float | None = None,
    ) -> str:
        if pc is None:
            from digant.risk.calculator import RiskCalculator

            pc = RiskCalculator().compute_pc(event).pc

        lines = [
            "CCSDS_CDM_VERS = 1.0",
            f"CREATION_DATE = {datetime.now(UTC).strftime('%Y-%m-%dT%H:%M:%S')}Z",
            "ORIGINATOR = DIGANT",
            "",
            "META_START",
            "OBJECT = OBJECT1",
            f"OBJECT_DESIGNATOR = {event.primary_id}",
            "CATALOG_NAME = NORAD",
            f"OBJECT_NAME = {event.primary_id}",
            "EPHEMERIS_NAME = NONE",
            "COVARIANCE_METHOD = CALCULATED",
            "MANEUVERABLE = N/A",
            "META_STOP",
            "",
            "META_START",
            "OBJECT = OBJECT2",
            f"OBJECT_DESIGNATOR = {event.secondary_id}",
            "CATALOG_NAME = NORAD",
            f"OBJECT_NAME = {event.secondary_id}",
            "EPHEMERIS_NAME = NONE",
            "COVARIANCE_METHOD = CALCULATED",
            "MANEUVERABLE = N/A",
            "META_STOP",
            "",
            f"TCA = {event.tca.strftime('%Y-%m-%dT%H:%M:%S.%f')[:-3]}Z",
            f"MISS_DISTANCE = {event.miss_distance_km * 1000.0:.2f} [m]",
            f"RELATIVE_SPEED = {event.relative_velocity_km_s * 1000.0:.2f} [m/s]",
            f"COLLISION_PROBABILITY = {pc:.4e}",
            "",
        ]

        for state, cov, obj_id in (
            (event.primary_state, cov1, "OBJECT1"),
            (event.secondary_state, cov2, "OBJECT2"),
        ):
            lines.extend(
                [
                    f"X_{obj_id} = {state.r[0]:.6f} [km]",
                    f"Y_{obj_id} = {state.r[1]:.6f} [km]",
                    f"Z_{obj_id} = {state.r[2]:.6f} [km]",
                    f"X_DOT_{obj_id} = {state.v[0]:.6f} [km/s]",
                    f"Y_DOT_{obj_id} = {state.v[1]:.6f} [km/s]",
                    f"Z_DOT_{obj_id} = {state.v[2]:.6f} [km/s]",
                    "",
                ]
            )
            cov_rtn = self._cov_eci_to_rtn(state, cov)
            lines.extend(
                [
                    f"CR_R_{obj_id} = {cov_rtn[0, 0]:.6e} [km**2]",
                    f"CT_R_{obj_id} = {cov_rtn[1, 0]:.6e} [km**2]",
                    f"CT_T_{obj_id} = {cov_rtn[1, 1]:.6e} [km**2]",
                    f"CN_R_{obj_id} = {cov_rtn[2, 0]:.6e} [km**2]",
                    f"CN_T_{obj_id} = {cov_rtn[2, 1]:.6e} [km**2]",
                    f"CN_N_{obj_id} = {cov_rtn[2, 2]:.6e} [km**2]",
                    f"CRDOT_R_{obj_id} = {cov_rtn[3, 0]:.6e} [km**2/s]",
                    f"CRDOT_T_{obj_id} = {cov_rtn[3, 1]:.6e} [km**2/s]",
                    f"CRDOT_N_{obj_id} = {cov_rtn[3, 2]:.6e} [km**2/s]",
                    f"CRDOT_RDOT_{obj_id} = {cov_rtn[3, 3]:.6e} [km**2/s**2]",
                    f"CTDOT_R_{obj_id} = {cov_rtn[4, 0]:.6e} [km**2/s]",
                    f"CTDOT_T_{obj_id} = {cov_rtn[4, 1]:.6e} [km**2/s]",
                    f"CTDOT_N_{obj_id} = {cov_rtn[4, 2]:.6e} [km**2/s]",
                    f"CTDOT_RDOT_{obj_id} = {cov_rtn[4, 3]:.6e} [km**2/s**2]",
                    f"CTDOT_TDOT_{obj_id} = {cov_rtn[4, 4]:.6e} [km**2/s**2]",
                    f"CNDOT_R_{obj_id} = {cov_rtn[5, 0]:.6e} [km**2/s]",
                    f"CNDOT_T_{obj_id} = {cov_rtn[5, 1]:.6e} [km**2/s]",
                    f"CNDOT_N_{obj_id} = {cov_rtn[5, 2]:.6e} [km**2/s]",
                    f"CNDOT_RDOT_{obj_id} = {cov_rtn[5, 3]:.6e} [km**2/s**2]",
                    f"CNDOT_TDOT_{obj_id} = {cov_rtn[5, 4]:.6e} [km**2/s**2]",
                    f"CNDOT_NDOT_{obj_id} = {cov_rtn[5, 5]:.6e} [km**2/s**2]",
                    "",
                ]
            )

        return "\n".join(lines)

    def write(
        self,
        event: ConjunctionEvent,
        cov1: CovarianceMatrix,
        cov2: CovarianceMatrix,
        output_path: Path,
    ) -> None:
        content = self.render(event, cov1, cov2)
        with open(output_path, "w", encoding="utf-8") as f:
            f.write(content)
