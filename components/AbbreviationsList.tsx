"use client";

import React from "react";

export const ABBREVIATIONS: ReadonlyArray<{ short: string; full: string }> = [
  { short: "NORAD", full: "North American Aerospace Defense Command" },
  { short: "TLE", full: "Two-Line Element set" },
  { short: "TCA", full: "Time of Closest Approach" },
  { short: "Pc", full: "Probability of Collision" },
  { short: "CDM", full: "Conjunction Data Message" },
  { short: "OEM", full: "Orbit Ephemeris Message" },
  { short: "CCSDS", full: "Consultative Committee for Space Data Systems" },
  { short: "PDF", full: "Portable Document Format" },
  { short: "SKF", full: "Schmidt-Kalman Filter" },
  { short: "TraCSS", full: "Traffic Coordination System for Space" },
  { short: "NOAA", full: "National Oceanic and Atmospheric Administration" },
  { short: "SGP4", full: "Simplified General Perturbations 4" },
  { short: "UTC", full: "Coordinated Universal Time" },
  { short: "JS", full: "JavaScript" },
  { short: "Δv", full: "Delta-v (change in velocity)" },
  { short: "1σ", full: "one standard deviation" },
  { short: "R/B", full: "Rocket Body" },
  { short: "DEB", full: "Debris" },
  { short: "km", full: "kilometre" },
  { short: "m", full: "metre" },
  { short: "h", full: "hour" },
  { short: "LEO", full: "Low Earth Orbit" },
  { short: "MEO", full: "Medium Earth Orbit" },
  { short: "GEO", full: "Geostationary Orbit" },
  { short: "HEO", full: "Highly Elliptical Orbit" },
  { short: "HPC", full: "High-Performance Computing" },
  { short: "OpenMP", full: "Open Multi-Processing" },
  { short: "CSV", full: "Comma-Separated Values" },
  { short: "API", full: "Application Programming Interface" },
  { short: "CLI", full: "Command-Line Interface" },
  { short: "SLURM", full: "Simple Linux Utility for Resource Management" },
];

export const ABBREVIATION_MAP: Record<string, string> = Object.fromEntries(
  ABBREVIATIONS.map((item) => [item.short, item.full])
);

export function Abbr({
  term,
  children,
}: {
  term: string;
  children?: React.ReactNode;
}) {
  const full = ABBREVIATION_MAP[term];
  if (!full) return <>{children ?? term}</>;
  return (
    <abbr title={full} className="cursor-help no-underline">
      {children ?? term}
    </abbr>
  );
}

export default function AbbreviationsList({
  compact = false,
}: {
  compact?: boolean;
}) {
  return (
    <details className="group rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5 text-[11px] text-slate-400">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-semibold text-slate-200 select-none">
        <span>Abbreviations</span>
        <span className="text-[10px] font-normal text-slate-400 group-open:hidden">
          Show ({ABBREVIATIONS.length})
        </span>
        <span className="hidden text-[10px] font-normal text-slate-400 group-open:inline">
          Hide
        </span>
      </summary>
      <dl
        className={`mt-2.5 grid gap-x-4 gap-y-1 border-t border-white/10 pt-2.5 ${
          compact ? "grid-cols-1" : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3"
        }`}
      >
        {ABBREVIATIONS.map((item) => (
          <div key={item.short} className="flex items-baseline gap-1.5">
            <dt className="shrink-0 font-semibold text-slate-200">{item.short}</dt>
            <dd className="text-slate-400">— {item.full}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
