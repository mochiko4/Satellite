# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""
DIGANT Conjunction Assessment - Assessor (Fixed)
==============================================
Two-stage conjunction detection orchestrator with:
1. Screening start at current UTC time (not stale TLE epoch) by default.
2. Velocity-aware wide first-pass filter radius so fast encounters between
   coarse timesteps are never missed before exact TCA refinement.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime, timedelta

import numpy as np

from digant.core.models import ConjunctionEvent, CovarianceMatrix, StateVector
from digant.physics.base import BasePropagator

from .spatial_index import KDTreeSpatialIndex
from .tca_finder import TCARefinementEngine

logger = logging.getLogger("digant.conjunction.assessor")


class ConjunctionAssessor:
    def __init__(
        self,
        screening_distance_km: float = 5.0,
        tca_time_step_s: float = 30.0,
        tca_refinement_tol_s: float = 0.1,
        max_rel_speed_km_s: float = 16.0,
    ):
        self.screening_distance = screening_distance_km
        self.tca_time_step_s = tca_time_step_s
        self.max_rel_speed_km_s = max_rel_speed_km_s
        self.tca_finder = TCARefinementEngine(tolerance_seconds=tca_refinement_tol_s)

    def broad_screening_radius_km(self) -> float:
        """
        Compute safe broad-phase radius that accounts for relative motion across a timestep.
        Between two samples separated by dt, two objects closing at v_max can move up to
        v_max * dt / 2 from the closest sample (we use full dt/2 + 10% + 5 km margin).
        """
        return float(
            self.screening_distance
            + 0.5 * self.max_rel_speed_km_s * self.tca_time_step_s * 1.15
            + 5.0
        )

    def _proximity_filter(
        self,
        primary: StateVector,
        primary_propagator: BasePropagator,
        secondaries: list[tuple[StateVector, CovarianceMatrix, BasePropagator]],
        time_offsets: list[float],
        t0: datetime,
        broad_radius_km: float | None = None,
    ) -> dict[int, tuple[datetime, datetime]]:
        """Stage 1: Velocity-aware wide spatial filtering using KD-Tree or vectorized norms."""
        candidate_pairs: dict[int, tuple[datetime, datetime]] = {}
        n_sec = len(secondaries)
        if n_sec == 0:
            return candidate_pairs
        n_times = len(time_offsets)
        query_radius = (
            broad_radius_km
            if broad_radius_km is not None
            else self.broad_screening_radius_km()
        )

        epochs = [t0 + timedelta(seconds=dt) for dt in time_offsets]
        p_states = primary_propagator.propagate_sequence(primary, epochs)
        p_positions = np.array([s.r for s in p_states], dtype=np.float64)

        sec_positions_all = np.zeros((n_times, n_sec, 3), dtype=np.float64)
        for idx, (s_state, _, s_prop) in enumerate(secondaries):
            try:
                s_states = s_prop.propagate_sequence(s_state, epochs)
                sec_positions_all[:, idx, :] = np.array([s.r for s in s_states])
            except Exception as e:
                logger.warning(
                    f"Batch propagation failed for secondary index {idx}: {e}. Skipping."
                )
                sec_positions_all[:, idx, :] = (1e9, 1e9, 1e9)

        for t_idx, epoch in enumerate(epochs):
            p_pos = p_positions[t_idx]
            sec_positions = sec_positions_all[t_idx]

            if n_sec > 500:
                index = KDTreeSpatialIndex(sec_positions)
                close_indices = index.query_radius(p_pos, radius_km=query_radius)
            else:
                dists = np.linalg.norm(sec_positions - p_pos, axis=1)
                close_indices = np.where(dists <= query_radius)[0].tolist()

            for idx in close_indices:
                i = int(idx)
                if i not in candidate_pairs:
                    candidate_pairs[i] = (epoch, epoch)
                else:
                    t_min, t_max = candidate_pairs[i]
                    candidate_pairs[i] = (min(t_min, epoch), max(t_max, epoch))

        return candidate_pairs

    def _golden_section_refinement(
        self,
        primary: StateVector,
        primary_cov: CovarianceMatrix,
        primary_propagator: BasePropagator,
        secondaries: list[tuple[StateVector, CovarianceMatrix, BasePropagator]],
        candidate_pairs: dict[int, tuple[datetime, datetime]],
        window_start: datetime | None = None,
        window_end: datetime | None = None,
    ) -> list[ConjunctionEvent]:
        """Stage 2: High precision TCA refinement using orbit-aware golden-section search."""
        conjunction_events: list[ConjunctionEvent] = []
        margin = timedelta(seconds=self.tca_time_step_s)

        for sec_idx, (t_start, t_end) in candidate_pairs.items():
            s_state, s_cov, s_prop = secondaries[sec_idx]
            lo = t_start - margin
            hi = t_end + margin
            if window_start is not None:
                lo = max(lo, window_start)
            if window_end is not None:
                hi = min(hi, window_end)
            if hi <= lo:
                hi = lo + timedelta(seconds=max(1.0, self.tca_time_step_s))

            tca_result = self.tca_finder.find_tca(
                primary, primary_propagator, s_state, s_prop, lo, hi
            )

            if tca_result:
                tca_epoch, miss_distance = tca_result
                if miss_distance <= self.screening_distance:
                    p_tca = primary_propagator.propagate_to(primary, tca_epoch)
                    s_tca = s_prop.propagate_to(s_state, tca_epoch)
                    v_rel = float(np.linalg.norm(p_tca.v - s_tca.v))

                    from digant.uncertainty.stm import STMCalculator

                    stm_calc = STMCalculator(fidelity=1)
                    dt_p = (tca_epoch - primary_cov.epoch).total_seconds()
                    phi_p = stm_calc.compute(primary, dt_p)
                    p_cov_tca = CovarianceMatrix(
                        matrix=phi_p @ primary_cov.matrix @ phi_p.T,
                        epoch=tca_epoch,
                        sat_id=primary.sat_id,
                    )

                    dt_s = (tca_epoch - s_cov.epoch).total_seconds()
                    phi_s = stm_calc.compute(s_state, dt_s)
                    s_cov_tca = CovarianceMatrix(
                        matrix=phi_s @ s_cov.matrix @ phi_s.T,
                        epoch=tca_epoch,
                        sat_id=s_state.sat_id,
                    )

                    conjunction_events.append(
                        ConjunctionEvent(
                            primary_id=primary.sat_id,
                            secondary_id=s_state.sat_id,
                            tca=tca_epoch,
                            miss_distance_km=miss_distance,
                            relative_velocity_km_s=v_rel,
                            primary_state=p_tca,
                            secondary_state=s_tca,
                            primary_covariance=p_cov_tca,
                            secondary_covariance=s_cov_tca,
                        )
                    )

        return conjunction_events

    def find_conjunctions(
        self,
        primary: StateVector,
        primary_cov: CovarianceMatrix,
        primary_propagator: BasePropagator,
        secondaries: list[tuple[StateVector, CovarianceMatrix, BasePropagator]],
        look_ahead_hours: float = 72.0,
        start_epoch: datetime | None = None,
    ) -> list[ConjunctionEvent]:
        """
        Screen primary against all secondaries over a look-ahead window starting at
        `start_epoch` (defaults to current UTC time, NOT old TLE epoch).
        """
        t0 = start_epoch if start_epoch is not None else datetime.now(UTC)
        if t0.tzinfo is None:
            t0 = t0.replace(tzinfo=UTC)
        t_end = t0 + timedelta(hours=look_ahead_hours)

        n_steps = max(2, int(look_ahead_hours * 3600 / self.tca_time_step_s) + 1)
        time_offsets = [i * self.tca_time_step_s for i in range(n_steps)]
        broad_radius = self.broad_screening_radius_km()

        logger.info(
            f"Screening {len(secondaries)} objects from {t0.isoformat()} for {look_ahead_hours}h "
            f"(fine={self.screening_distance:.1f} km, broad={broad_radius:.1f} km, steps={n_steps})"
        )

        candidate_pairs = self._proximity_filter(
            primary,
            primary_propagator,
            secondaries,
            time_offsets,
            t0,
            broad_radius_km=broad_radius,
        )
        logger.info(f"Stage 1 found {len(candidate_pairs)} candidate pairs")

        conjunction_events = self._golden_section_refinement(
            primary,
            primary_cov,
            primary_propagator,
            secondaries,
            candidate_pairs,
            window_start=t0,
            window_end=t_end,
        )
        conjunction_events.sort(key=lambda e: e.miss_distance_km)
        logger.info(f"Stage 2 produced {len(conjunction_events)} conjunction events")
        return conjunction_events
