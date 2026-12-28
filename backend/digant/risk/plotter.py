# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""Interactive 2D B-plane Plotly visualization generator."""

from pathlib import Path
from typing import Any

import numpy as np
import plotly.graph_objects as go


class RiskPlotter:
    @staticmethod
    def create_bplane_figure(event_data: dict[str, Any]) -> go.Figure:
        sigma_x, sigma_z = event_data.get("sigma_bplane_km", [1.0, 1.0])
        miss_dist = float(event_data.get("miss_distance_km", 0.0))
        hbr_km = float(event_data.get("hard_body_radius_m", 20.0)) / 1000.0
        pc = float(event_data.get("pc", 0.0))
        primary_id = event_data.get("primary_id", "Primary")
        secondary_id = event_data.get("secondary_id", "Secondary")

        fig = go.Figure()
        fig.add_shape(
            type="circle",
            xref="x",
            yref="y",
            x0=-hbr_km,
            y0=-hbr_km,
            x1=hbr_km,
            y1=hbr_km,
            fillcolor="rgba(255, 0, 0, 0.5)",
            line_color="red",
        )
        fig.add_trace(
            go.Scatter(
                x=[None],
                y=[None],
                mode="markers",
                marker=dict(size=15, color="rgba(255, 0, 0, 0.5)", line=dict(color="red", width=2)),
                name="Collision Disk (HBR)",
            )
        )

        t = np.linspace(0, 2 * np.pi, 100)
        colors = ["rgba(0, 0, 255, 0.8)", "rgba(0, 0, 255, 0.5)", "rgba(0, 0, 255, 0.2)"]
        for idx, n_sig in enumerate([1, 2, 3]):
            fig.add_trace(
                go.Scatter(
                    x=miss_dist + n_sig * sigma_x * np.cos(t),
                    y=n_sig * sigma_z * np.sin(t),
                    mode="lines",
                    name=f"{n_sig}σ Ellipse",
                    line=dict(color=colors[idx], dash="dash"),
                )
            )

        fig.add_trace(
            go.Scatter(
                x=[0],
                y=[0],
                mode="markers",
                marker=dict(color="black", size=8, symbol="cross"),
                name=f"{primary_id} Center",
            )
        )
        fig.add_trace(
            go.Scatter(
                x=[miss_dist],
                y=[0],
                mode="markers",
                marker=dict(color="blue", size=8, symbol="x"),
                name=f"{secondary_id} Mean",
            )
        )

        axis_range = max(miss_dist + 3 * sigma_x, 3 * sigma_z, 0.1) * 1.1
        fig.update_layout(
            title=f"B-Plane Encounter: {primary_id} vs {secondary_id}<br>Pc = {pc:.2e}",
            xaxis_title="B-Plane ξ (km)",
            yaxis_title="B-Plane ζ (km)",
            xaxis=dict(range=[-axis_range * 0.2, axis_range]),
            yaxis=dict(scaleanchor="x", scaleratio=1),
            plot_bgcolor="white",
            xaxis_showgrid=True,
            xaxis_gridcolor="lightgrey",
            yaxis_showgrid=True,
            yaxis_gridcolor="lightgrey",
            legend=dict(yanchor="top", y=0.99, xanchor="left", x=0.01),
        )
        return fig

    @staticmethod
    def plot_bplane_from_json(event_data: dict[str, Any], output_path: Path) -> None:
        RiskPlotter.create_bplane_figure(event_data).write_html(str(output_path))
