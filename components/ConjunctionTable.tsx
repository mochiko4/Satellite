"use client";

import React from "react";
import { AlertCircle, Satellite, Zap } from "lucide-react";
import { Conjunction, RiskLevel, riskOf, Tle } from "../lib/types";

interface ConjunctionTableProps {
  conjunctions: Conjunction[];
  selectedPair: [number, number] | null;
  onSelectPair: (pair: [number, number] | null) => void;
  tles: Tle[];
}

const riskStyles: Record<RiskLevel, string> = {
  critical: "border-red-200 bg-red-50 text-red-700",
  high: "border-rose-200 bg-rose-50 text-rose-700",
  medium: "border-amber-200 bg-amber-50 text-amber-800",
  low: "border-emerald-200 bg-emerald-50 text-emerald-800",
};

function RiskBadge({ risk }: { risk: RiskLevel }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide ${riskStyles[risk]}`}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {risk}
    </span>
  );
}

export default function ConjunctionTable({
  conjunctions,
  selectedPair,
  onSelectPair,
  tles,
}: ConjunctionTableProps) {
  return (
    <section className="app-panel overflow-hidden" aria-labelledby="conjunctions-title">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-4 sm:px-5">
        <div className="flex items-center gap-2">
          <AlertCircle className="h-4 w-4 text-[#1e5f8a]" />
          <h2 id="conjunctions-title" className="text-sm font-bold text-[#0b1f33]">
            Closest approaches
          </h2>
        </div>
        <span className="text-xs text-slate-500">
          {conjunctions.length ? `${conjunctions.length} ranked pairs` : "No screening results"}
        </span>
      </header>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-left text-xs">
          <thead className="bg-slate-50 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-3 sm:px-5">Satellite A</th>
              <th className="px-4 py-3">Satellite B</th>
              <th className="px-4 py-3 text-right">Miss distance</th>
              <th className="px-4 py-3 text-center">Risk</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {conjunctions.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-4 py-10 text-center text-sm text-slate-500">
                  Run live screening to find close pairs in the current satellite snapshot.
                </td>
              </tr>
            ) : (
              conjunctions.slice(0, 5).map((row) => {
                const isSelected =
                  selectedPair?.[0] === row.a && selectedPair?.[1] === row.b;
                const nameA = tles[row.a]?.name || `SAT #${row.a}`;
                const nameB = tles[row.b]?.name || `SAT #${row.b}`;
                const risk = riskOf(row.distKm);

                return (
                  <tr
                    key={`${row.a}-${row.b}`}
                    aria-selected={Boolean(isSelected)}
                    className={`cursor-pointer transition-colors ${
                      isSelected ? "bg-[#2a9d8f]/10" : "hover:bg-slate-50"
                    }`}
                    onClick={() =>
                      onSelectPair(isSelected ? null : [row.a, row.b])
                    }
                  >
                    <td className="px-4 py-3 sm:px-5">
                      <span className="inline-flex max-w-[220px] items-center gap-2 truncate font-medium text-[#1e5f8a]">
                        <Satellite className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">{nameA}</span>
                        <span className="font-mono text-[10px] text-slate-400">[{row.a}]</span>
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span className="inline-flex max-w-[220px] items-center gap-2 truncate text-slate-700">
                        <Zap className="h-3.5 w-3.5 shrink-0 text-[#2a9d8f]" />
                        <span className="truncate">{nameB}</span>
                        <span className="font-mono text-[10px] text-slate-400">[{row.b}]</span>
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                      {row.distKm.toFixed(3)} km
                    </td>
                    <td className="px-4 py-3 text-center">
                      <RiskBadge risk={risk} />
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {selectedPair && (
        <footer className="flex items-center justify-between gap-3 border-t border-slate-100 bg-slate-50 px-4 py-2.5 text-xs text-[#1e5f8a] sm:px-5">
          <span>
            Pair {selectedPair[0]}–{selectedPair[1]} selected in the 3D view
          </span>
          <button
            className="font-semibold text-slate-500 hover:text-slate-800"
            onClick={() => onSelectPair(null)}
            type="button"
          >
            Clear
          </button>
        </footer>
      )}
    </section>
  );
}
