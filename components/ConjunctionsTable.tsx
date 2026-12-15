"use client";

import React from "react";
import { AlertCircle, RefreshCw, Satellite, Zap } from "lucide-react";

export type RiskLevel = "low" | "medium" | "high";

export interface Conjunction {
  id: string;
  satelliteA: string;
  satelliteB: string;
  satAId: number;
  satBId: number;
  missDistanceKm: number;
  probabilityOfCollision: number;
  riskLevel: RiskLevel;
  timeToClosestApproach: string;
}

interface ConjunctionsTableProps {
  conjunctions: Conjunction[];
  selectedId: string | null;
  onSelect: (item: Conjunction) => void;
  onRefresh: () => void;
  isRefreshing: boolean;
}

export default function ConjunctionsTable({
  conjunctions,
  selectedId,
  onSelect,
  onRefresh,
  isRefreshing,
}: ConjunctionsTableProps) {
  const getRiskBadge = (level: RiskLevel) => {
    switch (level) {
      case "high":
        return (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/40 bg-rose-950/70 px-2.5 py-0.5 text-[11px] font-mono font-semibold uppercase tracking-wider text-rose-400 shadow-[0_0_10px_rgba(244,63,94,0.2)]">
            <span className="h-1.5 w-1.5 rounded-full bg-rose-500 animate-pulse" />
            High
          </span>
        );
      case "medium":
        return (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-950/70 px-2.5 py-0.5 text-[11px] font-mono font-semibold uppercase tracking-wider text-amber-400 shadow-[0_0_10px_rgba(245,158,11,0.2)]">
            <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
            Medium
          </span>
        );
      case "low":
        return (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-950/70 px-2.5 py-0.5 text-[11px] font-mono font-semibold uppercase tracking-wider text-emerald-400 shadow-[0_0_10px_rgba(16,185,129,0.2)]">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            Low
          </span>
        );
    }
  };

  return (
    <div className="flex flex-col rounded-xl border border-cyan-950/80 bg-slate-900/50 backdrop-blur-md shadow-[0_0_25px_rgba(6,182,212,0.05)]">
      {/* Card Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-950/80 px-4 py-3.5 sm:px-5">
        <div>
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 text-cyan-400" />
            <h2 className="font-mono text-sm font-bold tracking-wider text-slate-100 uppercase">
              Top 5 Conjunctions
            </h2>
          </div>
          <p className="mt-0.5 text-[11px] text-slate-400">
            Real-time pairwise proximity screening • Click row to highlight orbit
          </p>
        </div>

        {/* Refresh Button with Spinner */}
        <button
          onClick={onRefresh}
          disabled={isRefreshing}
          className="group flex items-center gap-2 rounded-lg border border-cyan-500/30 bg-slate-900/90 px-3.5 py-1.5 text-xs font-mono font-medium text-cyan-300 shadow-[0_0_15px_rgba(6,182,212,0.15)] transition-all hover:border-cyan-400/60 hover:bg-cyan-950/40 hover:text-cyan-200 active:scale-95 disabled:pointer-events-none disabled:opacity-60"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 text-cyan-400 transition-transform ${
              isRefreshing ? "animate-spin" : "group-hover:rotate-180"
            }`}
          />
          <span>{isRefreshing ? "SCANNING..." : "REFRESH"}</span>
        </button>
      </div>

      {/* Table Content */}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-cyan-950/80 bg-slate-950/40 font-mono text-[11px] uppercase tracking-wider text-slate-400">
              <th className="px-4 py-2.5 sm:px-5">Satellite A</th>
              <th className="px-4 py-2.5">Satellite B</th>
              <th className="px-4 py-2.5 text-right font-mono">Miss Distance</th>
              <th className="px-4 py-2.5 text-right font-mono">Probability (Pc)</th>
              <th className="px-4 py-2.5 text-center">Risk Level</th>
              <th className="hidden px-4 py-2.5 text-right font-mono sm:table-cell">TCA</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-cyan-950/40 font-sans">
            {conjunctions.map((row, index) => {
              const isSelected = selectedId === row.id;

              return (
                <tr
                  key={row.id}
                  onClick={() => onSelect(row)}
                  style={{
                    animationDelay: `${index * 60}ms`,
                  }}
                  className={`cursor-pointer transition-all duration-300 ${
                    isSelected
                      ? "bg-cyan-950/60 ring-1 ring-inset ring-cyan-500/40 font-medium text-slate-100"
                      : "text-slate-300 hover:bg-cyan-950/20"
                  }`}
                >
                  {/* Sat A */}
                  <td className="px-4 py-3 sm:px-5">
                    <div className="flex items-center gap-2">
                      <Satellite className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
                      <span className="font-mono text-xs font-semibold text-cyan-300">
                        {row.satelliteA}
                      </span>
                    </div>
                  </td>

                  {/* Sat B */}
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2">
                      <Zap className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                      <span className="font-mono text-xs text-slate-300">
                        {row.satelliteB}
                      </span>
                    </div>
                  </td>

                  {/* Miss Distance (km) */}
                  <td className="px-4 py-3 text-right font-mono text-xs text-slate-200">
                    <span className="text-cyan-400 font-semibold">
                      {row.missDistanceKm.toFixed(2)}
                    </span>{" "}
                    <span className="text-[10px] text-slate-400">km</span>
                  </td>

                  {/* Probability of collision (scientific notation) */}
                  <td className="px-4 py-3 text-right font-mono text-xs">
                    <span
                      className={
                        row.riskLevel === "high"
                          ? "text-rose-400 font-bold"
                          : row.riskLevel === "medium"
                          ? "text-amber-400 font-semibold"
                          : "text-emerald-400"
                      }
                    >
                      {row.probabilityOfCollision.toExponential(2)}
                    </span>
                  </td>

                  {/* Risk Badge */}
                  <td className="px-4 py-3 text-center">
                    {getRiskBadge(row.riskLevel)}
                  </td>

                  {/* Time to Closest Approach */}
                  <td className="hidden px-4 py-3 text-right font-mono text-[11px] text-slate-400 sm:table-cell">
                    +{row.timeToClosestApproach}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Selected Row Footer Details */}
      {selectedId && (
        <div className="flex flex-wrap items-center justify-between border-t border-cyan-950/80 bg-cyan-950/20 px-4 py-2 font-mono text-[11px] text-cyan-300 sm:px-5">
          <div className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-cyan-400 animate-ping" />
            <span>Active target pair locked onto 3D orbital view</span>
          </div>
          <span className="text-slate-400 text-[10px]">
            Press row again or refresh to cycle
          </span>
        </div>
      )}
    </div>
  );
}

