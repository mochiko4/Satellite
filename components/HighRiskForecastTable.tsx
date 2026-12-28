"use client";

import { formatIST } from "@/lib/formatTime";


import React from "react";
import { AlertCircle, RefreshCw } from "lucide-react";
import { formatProbability } from "@/lib/catalogFilters";

export interface HighRiskRow {
  primary_id: string;
  primary_name?: string;
  secondary_id: string;
  secondary_name?: string;
  tca: string;
  miss_distance_km: number;
  rel_velocity_km_s: number;
  pc: number;
  warning_level: string;
}

interface HighRiskForecastTableProps {
  items: HighRiskRow[];
  computedAt: string | null;
  error: string;
  loading: boolean;
  onRefresh: () => void;
  onSelectPair: (primaryId: string, secondaryId: string) => void;
}

export default function HighRiskForecastTable({
  items,
  computedAt,
  error,
  loading,
  onRefresh,
  onSelectPair,
}: HighRiskForecastTableProps) {
  const badgeClass = (level: string) =>
    level === "RED"
      ? "border-rose-400/35 bg-rose-500/15 text-rose-300"
      : level === "YELLOW" || level === "DILUTION_WARNING"
        ? "border-amber-400/35 bg-amber-500/15 text-amber-300"
        : "border-teal-400/35 bg-teal-500/15 text-teal-300";

  return (
    <section className="app-panel overflow-hidden" aria-labelledby="forecast-title">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-3.5 sm:px-5">
        <div className="flex items-center gap-2.5">
          <AlertCircle className="h-4 w-4 text-teal-300" />
          <div>
            <h2 id="forecast-title" className="text-sm font-bold text-white">
              Predicted close approaches (next 72 hours)
            </h2>
            <p className="text-[11px] text-slate-400">
              Shows future predictions over the next 72 hours (250 satellites · up to 250 closest pairs). Computed from real TLE data using Foster 2D probability of collision.
              {computedAt ? ` · Last run: ${formatIST(computedAt)}` : ""}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.06] px-3 text-[11px] font-semibold text-slate-100 hover:bg-white/[0.12] disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </header>

      {error ? (
        <div className="px-4 py-4 text-xs text-slate-300 sm:px-5">
          {error}
        </div>
      ) : items.length === 0 ? (
        <div className="px-4 py-4 text-xs text-slate-400 sm:px-5">
          {loading
            ? "Calculating 72-hour conjunction forecast…"
            : "No high-risk close approaches recorded for the current 72-hour window."}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[600px] text-left text-xs">
            <thead className="bg-white/[0.04] text-[10px] font-semibold uppercase tracking-wide text-slate-400">
              <tr>
                <th className="px-4 py-2.5 sm:px-5">Primary</th>
                <th className="px-4 py-2.5">Secondary</th>
                <th className="px-4 py-2.5 text-right">Miss (km)</th>
                <th className="px-4 py-2.5 text-right">Pc</th>
                <th className="px-4 py-2.5 text-right">TCA (IST)</th>
                <th className="px-4 py-2.5 text-center">Alert</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/10">
              {items.map((row, idx) => (
                <tr
                  key={`${row.primary_id}-${row.secondary_id}-${idx}`}
                  className="cursor-pointer hover:bg-white/[0.04]"
                  onClick={() => onSelectPair(row.primary_id, row.secondary_id)}
                >
                  <td className="px-4 py-2.5 font-mono text-sky-300 sm:px-5">
                    {row.primary_name || row.primary_id} ({row.primary_id})
                  </td>
                  <td className="px-4 py-2.5 font-mono text-slate-200">
                    {row.secondary_name || row.secondary_id} ({row.secondary_id})
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-white">
                    {row.miss_distance_km.toFixed(3)}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-white" title={formatProbability(row.pc)}>
                    {row.pc.toExponential(2)}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-[11px] text-slate-300">
                    {formatIST(row.tca)}
                  </td>
                  <td className="px-4 py-2.5 text-center">
                    <span className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${badgeClass(row.warning_level)}`}>
                      {row.warning_level}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
