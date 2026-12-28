# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""Abstract base class for all orbit propagators."""

from __future__ import annotations

import uuid
from abc import ABC, abstractmethod
from datetime import datetime

import numpy as np

from digant.core.models import StateVector


class BasePropagator(ABC):
    @property
    def prop_id(self) -> str:
        if not hasattr(self, "_prop_id"):
            self._prop_id = str(uuid.uuid4())
        return self._prop_id

    @abstractmethod
    def propagate(self, state: StateVector, dt_seconds: float) -> StateVector: ...

    @abstractmethod
    def propagate_to(self, state: StateVector, target_epoch: datetime) -> StateVector: ...

    @abstractmethod
    def propagate_many_to(
        self, states: np.ndarray, initial_epoch: datetime, target_epoch: datetime
    ) -> np.ndarray: ...

    def propagate_sequence(
        self, state: StateVector, epochs: list[datetime]
    ) -> list[StateVector]:
        return [self.propagate_to(state, t) for t in epochs]
