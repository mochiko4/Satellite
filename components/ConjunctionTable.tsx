"use client";

import { formatIST } from "@/lib/formatTime";


import React, { useMemo, useState } from "react";
import { AlertCircle, ArrowUp, Satellite, Zap } from "lucide-react";
import {
  Conjunction,
  DEFAULT_RISK_THRESHOLDS,
  RiskLevel,
  RiskThresholds,
  riskOf,
  Tle,
} from "../lib/types";

interface ConjunctionTableProps {
  conjunctions: Conjunction[];
  selectedPair: [number, number] | null;
  onSelectPair: (pair: [number, number] | null) => void;
  tles: Tle[];
  thresholds?: RiskThresholds;
  simTimestampMs?: number | null;
}

const riskStyles: Record<RiskLevel, string> = {
  high: "border-rose-400/35 bg-rose-500/15 text-rose-300",
  medium: "border-amber-400/35 bg-amber-500/15 text-amber-300",
  low: "border-teal-400/35 bg-teal-500/15 text-teal-300",
};

function RiskBadge({ risk }: { risk: RiskLevel }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide ${riskStyles[risk]}`}
    >
      <span
        className={`h-1.5 w-1.5 rounded-full bg-current ${
          risk === "high" ? "animate-pulse" : ""
        }`}
      />
      {risk}
    </span>
  );
}

export default function ConjunctionTable({
  conjunctions,
  selectedPair,
  onSelectPair,
  tles,
  thresholds = DEFAULT_RISK_THRESHOLDS,
  simTimestampMs = null,
}: ConjunctionTableProps) {
  const [query, setQuery] = useState("");
  const [riskFilter, setRiskFilter] = useState<"all" | RiskLevel>("all");
  const [sortKey, setSortKey] = useState<"distance" | "name" | "risk">("distance");
  const [descending, setDescending] = useState(false);
  const simTimeLabel = simTimestampMs
    ? formatIST(simTimestampMs)
    : null;
  const visibleRows = useMemo(() => {
    const search = query.trim().toLocaleLowerCase();
    const filtered = conjunctions.filter((row) => {
      const satA = tles[row.a];
      const satB = tles[row.b];
      const risk = riskOf(row.distKm, thresholds);
      if (riskFilter !== "all" && risk !== riskFilter) return false;
      if (!search) return true;
      return [
        satA?.name,
        satA?.noradId,
        satB?.name,
        satB?.noradId,
      ].some((value) => value?.toLocaleLowerCase().includes(search));
    });
    const riskOrder: Record<RiskLevel, number> = {
      high: 0,
      medium: 1,
      low: 2,
    };
    filtered.sort((left, right) => {
      let comparison = 0;
      if (sortKey === "distance") {
        comparison = left.distKm - right.distKm;
      } else if (sortKey === "risk") {
        comparison =
          riskOrder[riskOf(left.distKm, thresholds)] -
          riskOrder[riskOf(right.distKm, thresholds)];
      } else {
        const leftName = `${tles[left.a]?.name ?? ""}:${tles[left.a]?.noradId ?? ""}:${tles[left.b]?.name ?? ""}:${tles[left.b]?.noradId ?? ""}`;
        const rightName = `${tles[right.a]?.name ?? ""}:${tles[right.a]?.noradId ?? ""}:${tles[right.b]?.name ?? ""}:${tles[right.b]?.noradId ?? ""}`;
        comparison = leftName < rightName ? -1 : leftName > rightName ? 1 : 0;
      }
      if (comparison === 0) {
        comparison = left.a !== right.a ? left.a - right.a : left.b - right.b;
      }
      return descending ? -comparison : comparison;
    });
    return filtered;
  }, [conjunctions, descending, query, riskFilter, sortKey, thresholds, tles]);

  const chooseSort = (key: "distance" | "name" | "risk") => {
    if (sortKey === key) setDescending((value) => !value);
    else {
      setSortKey(key);
      setDescending(false);
    }
  };

  const scrollToGlobe = () => {
    document
      .getElementById("visualization")
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  if (conjunctions.length === 0) {
    return (
      <section className="app-panel px-4 py-3.5 sm:px-5" aria-labelledby="conjunctions-title">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <AlertCircle className="h-4 w-4 text-teal-300" />
            <div>
              <h2 id="conjunctions-title" className="text-sm font-bold text-white">
                Closest current approaches
              </h2>
              <p className="text-xs text-slate-400">
                Shows distance now. Run live screening above to detect close pairs within your configured range.
              </p>
            </div>
          </div>
          <span className="rounded-full border border-white/15 bg-white/[0.06] px-2.5 py-1 text-[11px] font-medium text-slate-300">
            Awaiting screening
          </span>
        </div>
      </section>
    );
  }

  return (
    <section className="app-panel overflow-hidden" aria-labelledby="conjunctions-title">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-4 sm:px-5">
        <div className="flex items-center gap-2">
          <AlertCircle className="h-4 w-4 text-teal-300" />
          <div>
            <h2 id="conjunctions-title" className="text-sm font-bold text-white">
              Closest current approaches
            </h2>
            <p className="text-[11px] text-slate-400">
              Shows distance now · Demonstration thresholds: High ≤ {thresholds.criticalKm} km · Medium ≤{" "}
              {thresholds.warningKm} km · Low &gt; {thresholds.warningKm} km
            </p>
          </div>
        </div>
        <div className="text-right text-xs text-slate-300">
          <div>
            {conjunctions.length
              ? `${visibleRows.length} of ${conjunctions.length} unique pairs`
              : "No screening results"}
          </div>
          {simTimeLabel && (
            <div className="font-mono text-[10px] text-slate-400">Snapshot: {simTimeLabel}</div>
          )}
        </div>
      </header>

      <div className="flex flex-wrap gap-2 border-b border-white/10 px-4 py-3 sm:px-5">
        <input
          aria-label="Search satellites by name or NORAD ID"
          className="min-w-[180px] flex-1 rounded-lg border border-white/15 bg-slate-950/50 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 outline-none focus:border-teal-400/60"
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search name or NORAD ID"
          type="search"
          value={query}
        />
        <select
          aria-label="Filter by risk level"
          className="rounded-lg border border-white/15 bg-slate-950/60 px-3 py-2 text-xs text-slate-100 outline-none focus:border-teal-400/60"
          onChange={(event) => setRiskFilter(event.target.value as "all" | RiskLevel)}
          value={riskFilter}
        >
          <option value="all">All risk levels</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
        </select>
        <span className="self-center text-[10px] text-slate-400">
          Sort by{" "}
          <button className="font-semibold text-teal-300 hover:underline" onClick={() => chooseSort("distance")} type="button">
            separation {sortKey === "distance" ? (descending ? "↓" : "↑") : ""}
          </button>
          {" · "}
          <button className="font-semibold text-teal-300 hover:underline" onClick={() => chooseSort("name")} type="button">
            name {sortKey === "name" ? (descending ? "↓" : "↑") : ""}
          </button>
          {" · "}
          <button className="font-semibold text-teal-300 hover:underline" onClick={() => chooseSort("risk")} type="button">
            risk {sortKey === "risk" ? (descending ? "↓" : "↑") : ""}
          </button>
        </span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-left text-xs">
          <thead className="bg-white/[0.04] text-[10px] font-semibold uppercase tracking-wide text-slate-400">
            <tr>
              <th className="px-4 py-3 sm:px-5">Satellite 1 (NORAD ID)</th>
              <th className="px-4 py-3">Satellite 2 (NORAD ID)</th>
              <th className="px-4 py-3 text-right">Current separation (km)</th>
              <th className="px-4 py-3 text-center">Risk</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/10">
            {visibleRows.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-4 py-10 text-center text-sm text-slate-400">
                  {conjunctions.length === 0
                    ? "Run live screening to find close pairs in the current satellite snapshot."
                    : "No pairs match the current search and risk filters."}
                </td>
              </tr>
            ) : (
              visibleRows.slice(0, 250).map((row) => {
                const isSelected =
                  selectedPair?.[0] === row.a && selectedPair?.[1] === row.b;
                const satA = tles[row.a];
                const satB = tles[row.b];
                const nameA = satA?.name || `SAT #${row.a}`;
                const nameB = satB?.name || `SAT #${row.b}`;
                const idA = satA?.noradId || String(row.a);
                const idB = satB?.noradId || String(row.b);
                const risk = riskOf(row.distKm, thresholds);

                return (
                  <tr
                    key={`${row.a}-${row.b}`}
                    aria-selected={Boolean(isSelected)}
                    className={`cursor-pointer transition-colors duration-150 ${
                      isSelected
                        ? "border-l-2 border-l-teal-400 bg-teal-400/10"
                        : "hover:bg-white/[0.04]"
                    }`}
                    onClick={() => {
                      if (isSelected) {
                        onSelectPair(null);
                      } else {
                        onSelectPair([row.a, row.b]);
                        scrollToGlobe();
                      }
                    }}
                  >
                    <td className="px-4 py-3 sm:px-5">
                      <span className="inline-flex max-w-[260px] items-center gap-2 truncate font-medium text-sky-300">
                        <Satellite className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">{nameA}</span>
                        <span className="font-mono text-[10px] text-slate-400">
                          NORAD {idA}
                        </span>
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span className="inline-flex max-w-[260px] items-center gap-2 truncate text-slate-200">
                        <Zap className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                        <span className="truncate">{nameB}</span>
                        <span className="font-mono text-[10px] text-slate-400">
                          NORAD {idB}
                        </span>
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-100">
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
      {visibleRows.length > 250 && (
        <p className="border-t border-white/10 px-4 py-2 text-center text-[10px] text-slate-400">
          Showing 250 of {visibleRows.length} matches. Refine the search or risk filter to narrow results.
        </p>
      )}

      {selectedPair && (
        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 bg-white/[0.04] px-4 py-2.5 text-xs text-slate-200 sm:px-5">
          <span>
            Pair {tles[selectedPair[0]]?.name || selectedPair[0]} (NORAD{" "}
            {tles[selectedPair[0]]?.noradId || selectedPair[0]}) ↔{" "}
            {tles[selectedPair[1]]?.name || selectedPair[1]} (NORAD{" "}
            {tles[selectedPair[1]]?.noradId || selectedPair[1]}) focused in 3D
          </span>
          <div className="flex items-center gap-3">
            <button
              className="inline-flex items-center gap-1 font-semibold text-teal-300 hover:underline"
              onClick={scrollToGlobe}
              type="button"
            >
              <ArrowUp className="h-3.5 w-3.5" />
              View on globe
            </button>
            <button
              className="font-semibold text-slate-400 hover:text-white"
              onClick={() => onSelectPair(null)}
              type="button"
            >
              Clear
            </button>
          </div>
        </footer>
      )}
    </section>
  );
}
