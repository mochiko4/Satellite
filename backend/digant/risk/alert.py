# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""Alert level classifier with probability dilution warning."""

from __future__ import annotations

from digant.core.models import RiskResult


class AlertClassifier:
    def __init__(self, red_threshold: float = 1e-3, yellow_threshold: float = 1e-5):
        self.red_threshold = red_threshold
        self.yellow_threshold = yellow_threshold

    def classify(self, result: RiskResult) -> str:
        if result.pc >= self.red_threshold:
            return "RED"
        elif result.pc >= self.yellow_threshold:
            return "YELLOW"
        if result.max_pc >= self.red_threshold:
            return "DILUTION_WARNING"
        return "GREEN"
