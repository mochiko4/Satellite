# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""
DIGANT Data Ingestion - High Speed I/O
====================================
Utilizes Polars for fast DataFrame and Parquet conversions.
"""

from __future__ import annotations

import logging
from datetime import UTC

import numpy as np
import polars as pl

from digant.core.models import StateVector

logger = logging.getLogger("digant.data.fast_io")


class EphemerisIO:
    """Provides high-speed DataFrame conversions for StateVectors."""

    @staticmethod
    def to_dataframe(states: list[StateVector]) -> pl.DataFrame:
        if not states:
            return pl.DataFrame()

        data = {
            "sat_id": [s.sat_id for s in states],
            "epoch": [s.epoch for s in states],
            "x": [s.r[0] for s in states],
            "y": [s.r[1] for s in states],
            "z": [s.r[2] for s in states],
            "vx": [s.v[0] for s in states],
            "vy": [s.v[1] for s in states],
            "vz": [s.v[2] for s in states],
        }
        return pl.DataFrame(data)

    @staticmethod
    def from_dataframe(df: pl.DataFrame) -> list[StateVector]:
        if df.is_empty():
            return []

        data_dict = df.to_dict(as_series=False)
        sat_ids = data_dict["sat_id"]
        epochs = data_dict["epoch"]
        xs = np.array(data_dict["x"])
        ys = np.array(data_dict["y"])
        zs = np.array(data_dict["z"])
        vxs = np.array(data_dict["vx"])
        vys = np.array(data_dict["vy"])
        vzs = np.array(data_dict["vz"])

        states = []
        for i in range(len(sat_ids)):
            r = np.array([xs[i], ys[i], zs[i]])
            v = np.array([vxs[i], vys[i], vzs[i]])
            epoch = epochs[i]
            if epoch.tzinfo is None:
                epoch = epoch.replace(tzinfo=UTC)
            states.append(StateVector(r=r, v=v, epoch=epoch, sat_id=sat_ids[i]))

        return states

    @staticmethod
    def save_parquet(states: list[StateVector], filepath: str) -> None:
        df = EphemerisIO.to_dataframe(states)
        df.write_parquet(filepath)
        logger.info(f"Saved {len(states)} records to {filepath}")

    @staticmethod
    def load_parquet(filepath: str) -> list[StateVector]:
        df = pl.read_parquet(filepath)
        states = EphemerisIO.from_dataframe(df)
        logger.info(f"Loaded {len(states)} records from {filepath}")
        return states
