"use client";

import React, { useMemo } from "react";
import { Crosshair, Satellite, X } from "lucide-react";
import { computeSatelliteDetails } from "@/lib/orbitalInfo";
import type { Tle } from "@/lib/types";

interface SatelliteInspectorProps {
  tle: Tle;
  simTimeMs: number;
  isPrimary: boolean;
  isSecondary: boolean;
  onSetPrimary: () => void;
  onSetSecondary: () => void;
  onClose: () => void;
}

export default function SatelliteInspector({
  tle,
  simTimeMs,
  isPrimary,
  isSecondary,
  onSetPrimary,
  onSetSecondary,
  onClose,
}: SatelliteInspectorProps) {
  const info = useMemo(() => computeSatelliteDetails(tle, simTimeMs), [tle, simTimeMs]);

  const fmt = (v: number | null, digits = 2, suffix = "") =>
    v !== null && Number.isFinite(v) ? `${v.toFixed(digits)}${suffix}` : "—";

  const ageLabel =
    info.dataAgeHours === null
      ? "—"
      : info.dataAgeHours < 24
        ? `${info.dataAgeHours.toFixed(1)} h`
        : `${(info.dataAgeHours / 24).toFixed(1)} d`;

  return (
    <section className="app-panel app-fade-up p-4 sm:p-5" aria-labelledby="sat-inspector-title">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/10 pb-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-white/[0.06] text-teal-300">
            <Satellite className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="sat-inspector-title" className="text-sm font-bold text-white truncate">
                {info.name}
              </h2>
              <span className="rounded-full border border-teal-400/30 bg-teal-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-teal-300">
                {info.category}
              </span>
              <span className="font-mono text-[11px] text-slate-400">
                NORAD {info.noradId}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-300">{info.description}</p>
          </div>
        </div>



        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onSetPrimary}
            className={`min-h-8 rounded-lg border px-2.5 text-[11px] font-semibold transition-all ${
              isPrimary
                ? "border-sky-400/60 bg-sky-500/20 text-sky-200"
                : "border-white/15 bg-white/[0.04] text-slate-200 hover:border-sky-400/50"
            }`}
          >
            <Crosshair className="mr-1 inline h-3 w-3" />
            {isPrimary ? "Primary set" : "Set primary"}
          </button>
          <button
            type="button"
            onClick={onSetSecondary}
            className={`min-h-8 rounded-lg border px-2.5 text-[11px] font-semibold transition-all ${
              isSecondary
                ? "border-amber-400/60 bg-amber-500/20 text-amber-200"
                : "border-white/15 bg-white/[0.04] text-slate-200 hover:border-amber-400/50"
            }`}
          >
            {isSecondary ? "Secondary set" : "Set secondary"}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close satellite details"
            className="grid h-8 w-8 place-items-center rounded-lg border border-white/10 bg-white/[0.04] text-slate-400 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
        <Metric label="Latitude" value={fmt(info.latitudeDeg, 2, "°")} />
        <Metric label="Longitude" value={fmt(info.longitudeDeg, 2, "°")} />
        <Metric label="Altitude" value={fmt(info.altitudeKm, 1, " km")} />
        <Metric label="Speed" value={fmt(info.speedKmS, 2, " km/s")} />
        <Metric label="Orbit type" value={info.orbitType} />
        <Metric label="Orbit time" value={fmt(info.periodMin, 1, " min")} />
        <Metric label="Lowest (Perigee)" value={fmt(info.perigeeKm, 1, " km")} />
        <Metric label="Highest (Apogee)" value={fmt(info.apogeeKm, 1, " km")} />
        <Metric label="Inclination" value={fmt(info.inclinationDeg, 2, "°")} />
        <Metric label="Data age" value={ageLabel} hint={info.epochIso} />
      </div>
    </section>
  );
}

function Metric({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-white/10 bg-white/[0.04] px-3 py-2" title={hint}>
      <p className="text-[10px] font-medium uppercase tracking-wide text-slate-400">{label}</p>
      <p className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-white">{value}</p>
    </div>
  );
}
