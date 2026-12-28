# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""
DIGANT Conjunction Assessment - TCA Finder (Fixed)
================================================
Orbit-aware multi-minimum coarse scan followed by golden-section refinement.
Replaces DIGANT's fixed 8-sample coarse scan so fast/multi-orbit encounters
are never missed.
"""

from __future__ import annotations

import math
from datetime import datetime, timedelta

import numpy as np

from digant.core import constants
from digant.core.models import StateVector
from digant.physics.base import BasePropagator


class TCARefinementEngine:
    GOLDEN_RATIO: float = (np.sqrt(5) - 1) / 2

    def __init__(
        self,
        tolerance_seconds: float = 0.1,
        max_iterations: int = 100,
        samples_per_orbit: int = 36,
        max_coarse_samples: int = 1440,
        min_coarse_samples: int = 24,
    ):
        self.tolerance_seconds = tolerance_seconds
        self.max_iterations = max_iterations
        self.samples_per_orbit = samples_per_orbit
        self.max_coarse_samples = max_coarse_samples
        self.min_coarse_samples = min_coarse_samples

    def _estimate_period_seconds(self, state: StateVector) -> float:
        """Estimate orbital period (s) via vis-viva equation; safe fallback for non-bound states."""
        r_mag = float(np.linalg.norm(state.r))
        v_mag = float(np.linalg.norm(state.v))
        if r_mag <= 0.0:
            return 5400.0
        inv_a = 2.0 / r_mag - (v_mag * v_mag) / constants.MU_KM3_S2
        if inv_a <= 1e-9:
            return 5400.0
        a = 1.0 / inv_a
        if a <= constants.R_EARTH_KM * 0.5:
            return 5400.0
        return float(2.0 * math.pi * math.sqrt((a**3) / constants.MU_KM3_S2))

    def _compute_coarse_sample_count(
        self,
        dt_span: float,
        primary_state: StateVector,
        secondary_state: StateVector,
    ) -> int:
        if dt_span <= 0.0:
            return 2
        p_period = self._estimate_period_seconds(primary_state)
        s_period = self._estimate_period_seconds(secondary_state)
        shortest_period = max(600.0, min(p_period, s_period))
        orbits = max(1.0, dt_span / shortest_period)
        needed = int(math.ceil(orbits * self.samples_per_orbit)) + 1
        return max(self.min_coarse_samples, min(self.max_coarse_samples, needed))

    def _sample_ranges(
        self,
        offsets: np.ndarray,
        search_start: datetime,
        p_state: StateVector,
        p_prop: BasePropagator,
        s_state: StateVector,
        s_prop: BasePropagator,
    ) -> np.ndarray:
        epochs = [search_start + timedelta(seconds=float(dt)) for dt in offsets]
        try:
            if hasattr(p_prop, "propagate_sequence") and hasattr(
                s_prop, "propagate_sequence"
            ):
                p_list = p_prop.propagate_sequence(p_state, epochs)
                s_list = s_prop.propagate_sequence(s_state, epochs)
                p_pos = np.array([s.r for s in p_list], dtype=np.float64)
                s_pos = np.array([s.r for s in s_list], dtype=np.float64)
                return np.linalg.norm(p_pos - s_pos, axis=1)
        except Exception:
            pass
        return np.array(
            [
                self._range_at(float(dt), search_start, p_state, p_prop, s_state, s_prop)
                for dt in offsets
            ],
            dtype=np.float64,
        )

    def _refine_bracket(
        self,
        a: float,
        b: float,
        search_start: datetime,
        p_state: StateVector,
        p_prop: BasePropagator,
        s_state: StateVector,
        s_prop: BasePropagator,
    ) -> tuple[float, float]:
        for _ in range(self.max_iterations):
            c = b - self.GOLDEN_RATIO * (b - a)
            d = a + self.GOLDEN_RATIO * (b - a)
            fc = self._range_at(c, search_start, p_state, p_prop, s_state, s_prop)
            fd = self._range_at(d, search_start, p_state, p_prop, s_state, s_prop)
            if fc < fd:
                b = d
            else:
                a = c
            if abs(b - a) < self.tolerance_seconds:
                break
        tca_offset = (a + b) / 2.0
        dist = self._range_at(tca_offset, search_start, p_state, p_prop, s_state, s_prop)
        return tca_offset, dist

    def find_tca(
        self,
        primary_state: StateVector,
        primary_propagator: BasePropagator,
        secondary_state: StateVector,
        secondary_propagator: BasePropagator,
        search_start: datetime,
        search_end: datetime,
    ) -> tuple[datetime, float] | None:
        dt_span = (search_end - search_start).total_seconds()
        if dt_span <= 0.0:
            return None

        n_coarse = self._compute_coarse_sample_count(
            dt_span, primary_state, secondary_state
        )
        coarse_offsets = np.linspace(0.0, dt_span, n_coarse)
        coarse_ranges = self._sample_ranges(
            coarse_offsets,
            search_start,
            primary_state,
            primary_propagator,
            secondary_state,
            secondary_propagator,
        )

        # Collect all local minima (plus global argmin to guarantee boundary/flat cases)
        candidate_indices: list[int] = []
        for idx in range(1, n_coarse - 1):
            if (
                coarse_ranges[idx] <= coarse_ranges[idx - 1]
                and coarse_ranges[idx] <= coarse_ranges[idx + 1]
            ):
                candidate_indices.append(idx)

        global_min_idx = int(np.argmin(coarse_ranges))
        if global_min_idx not in candidate_indices:
            candidate_indices.append(global_min_idx)

        # Refine top local minima (ordered by coarse distance so best valleys are prioritized)
        candidate_indices.sort(key=lambda idx: float(coarse_ranges[idx]))
        best_offset = float(coarse_offsets[global_min_idx])
        best_dist = float(coarse_ranges[global_min_idx])

        for idx in candidate_indices[:12]:
            lo = float(coarse_offsets[max(0, idx - 1)])
            hi = float(coarse_offsets[min(n_coarse - 1, idx + 1)])
            if hi <= lo:
                continue
            off, dist = self._refine_bracket(
                lo,
                hi,
                search_start,
                primary_state,
                primary_propagator,
                secondary_state,
                secondary_propagator,
            )
            if dist < best_dist:
                best_offset = off
                best_dist = dist

        tca_epoch = search_start + timedelta(seconds=best_offset)
        return tca_epoch, best_dist

    def _range_at(
        self,
        dt_offset: float,
        start_epoch: datetime,
        p_state: StateVector,
        p_prop: BasePropagator,
        s_state: StateVector,
        s_prop: BasePropagator,
    ) -> float:
        t = start_epoch + timedelta(seconds=dt_offset)
        rp = p_prop.propagate_to(p_state, t).r
        rs = s_prop.propagate_to(s_state, t).r
        return float(np.linalg.norm(rp - rs))
