"use client";

import { formatIST } from "@/lib/formatTime";


import React, { useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import {
  Activity,
  CheckCircle2,
  Cpu,
  Database,
  Layers3,
  Radio,
  Search,
  ShieldAlert,
  Zap,
} from "lucide-react";
import {
  DEFAULT_RISK_THRESHOLDS,
  RiskThresholds,
  Tle,
  Conjunction,
  riskOf,
} from "@/lib/types";
import { parseTlesWithStats } from "@/lib/tle";
import { SATELLITE_FILTERS, getSatelliteCategory } from "@/lib/catalogFilters";
import { usePropagation } from "@/hooks/usePropagation";
import { bruteForce, gridScreen } from "@/lib/screening";
import AppHeader from "@/components/AppHeader";
import ConjunctionTable from "@/components/ConjunctionTable";
import SatelliteInspector from "@/components/SatelliteInspector";
import HighRiskForecastTable, { type HighRiskRow } from "@/components/HighRiskForecastTable";
import AbbreviationsList from "@/components/AbbreviationsList";
import type { CollisionEventVisual } from "@/components/Globe";

const CollisionPanel = dynamic(() => import("@/src/ui/collisionPanel"), {
  ssr: false,
});

const Globe = dynamic(() => import("@/components/Globe"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full min-h-[460px] items-center justify-center rounded-xl bg-[#0b1f33] text-sm text-slate-200">
      <span className="app-status-dot mr-3 animate-pulse" />
      Loading Earth and satellite scene…
    </div>
  ),
});

const SATELLITE_COUNTS = [500, 1000, 1500];
const THREAD_COUNTS = [1, 2, 4, 8];
const SIMULATION_SPEEDS = [1, 5, 10, 30];
const THRESHOLDS_KM = [25, 50, 100];

export default function RadarPage() {
  const [rawTleText, setRawTleText] = useState("");
  const [tleError, setTleError] = useState("");
  const [simulationStartMs, setSimulationStartMs] = useState<number | null>(null);
  const [satelliteCount, setSatelliteCount] = useState(1000);
  const [workerCount, setWorkerCount] = useState(4);
  const [simSpeed, setSimSpeed] = useState(1);
  const [thresholdKm, setThresholdKm] = useState(50);
  const [riskThresholds, setRiskThresholds] = useState<RiskThresholds>(
    DEFAULT_RISK_THRESHOLDS
  );
  const [isScreening, setIsScreening] = useState(false);
  const [screeningStats, setScreeningStats] = useState<{
    bruteTimeMs: number;
    gridTimeMs: number;
    speedup: number;
    pairCount: number;
    matches: boolean;
    simTimestampMs: number;
  } | null>(null);
  const [conjunctions, setConjunctions] = useState<Conjunction[]>([]);
  const [panelEvents, setPanelEvents] = useState<CollisionEventVisual[]>([]);
  const [selectedPair, setSelectedPair] = useState<[number, number] | null>(null);
  const [utcTime, setUtcTime] = useState("");
  const [collisionPanelOpen, setCollisionPanelOpen] = useState(false);
  const [focusedObject, setFocusedObject] = useState<number | null>(null);
  const [selectedSatIndex, setSelectedSatIndex] = useState<number | null>(null);
  const [catalogSearch, setCatalogSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("ALL");
  const [timeOffsetMinutes, setTimeOffsetMinutes] = useState(0);
  const [primaryNoradId, setPrimaryNoradId] = useState("");
  const [secondaryNoradId, setSecondaryNoradId] = useState("");
  const [escapeTrajectory, setEscapeTrajectory] = useState<number[][] | null>(null);
  const [debrisCloud, setDebrisCloud] = useState<number[][] | null>(null);
  const [warningLevel, setWarningLevel] = useState<string | null>(null);
  const [syncStatus, setSyncStatus] = useState<{
    last_updated: string | null;
    next_update: string | null;
    is_stale?: boolean;
    last_status?: string;
    data_source?: string | null;
  } | null>(null);
  const [forecastItems, setForecastItems] = useState<HighRiskRow[]>([]);
  const [forecastComputedAt, setForecastComputedAt] = useState<string | null>(null);
  const [forecastError, setForecastError] = useState("");
  const [forecastLoading, setForecastLoading] = useState(false);
  const [celestrakLastUpdated, setCelestrakLastUpdated] = useState<string | null>(null);

  const loadOureStatusAndForecast = useCallback(() => {
    setForecastLoading(true);
    Promise.all([
      fetch("/api/celestrak-status", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d?.lastUpdated) setCelestrakLastUpdated(d.lastUpdated);
        })
        .catch(() => null),
      fetch("/api/digant/catalog/status", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch("/api/digant/conjunctions/high-risk", { cache: "no-store" })
        .then(async (r) => {
          if (!r.ok) {
            const d = await r.json().catch(() => null);
            throw new Error(d?.detail || `Forecast unavailable (${r.status})`);
          }
          return r.json();
        }),
    ])
      .then(([, statusData, forecastData]) => {
        if (statusData) setSyncStatus(statusData);
        setForecastItems(forecastData.items ?? []);
        setForecastComputedAt(forecastData.computed_at ?? null);
        setForecastError("");
      })
      .catch((err: unknown) => {
        setForecastError(
          err instanceof Error
            ? err.message
            : "DIGANT backend is not running. Start it to view 72-hour Pc forecasts."
        );
      })
      .finally(() => {
        setForecastLoading(false);
      });
  }, []);

  useEffect(() => {
    let active = true;
    setSimulationStartMs(Date.now());
    fetch("/api/orbits", { cache: "no-store" })
      .then((response) => {
        if (!response.ok) {
          throw new Error(`TLE catalog request failed (${response.status})`);
        }
        return response.text();
      })
      .then((text) => {
        if (active) {
          setRawTleText(text);
          setTleError("");
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setTleError(error instanceof Error ? error.message : "Could not load the TLE catalog");
        }
      });

    const istFormatter = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: true,
    });
    const updateTime = () => setUtcTime(`${istFormatter.format(new Date())} IST`);
    updateTime();
    loadOureStatusAndForecast();
    const timer = window.setInterval(updateTime, 1000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [loadOureStatusAndForecast]);

  const catalog = useMemo(() => {
    if (!rawTleText || simulationStartMs === null) {
      return { tles: [] as Tle[], stats: null, error: null as string | null };
    }
    try {
      return {
        ...parseTlesWithStats(rawTleText, satelliteCount, simulationStartMs),
        error: null as string | null,
      };
    } catch (error) {
      return {
        tles: [] as Tle[],
        stats: null,
        error: error instanceof Error ? error.message : "Invalid TLE catalog",
      };
    }
  }, [rawTleText, satelliteCount, simulationStartMs]);
  const tles = catalog.tles;

  const {
    positionsRef,
    velocitiesRef,
    simTimeRef,
    snapshotSimTimeRef,
    latencyMs,
  } = usePropagation(tles, workerCount, simSpeed, simulationStartMs ?? undefined, timeOffsetMinutes);

  const visibleMask = useMemo(() => {
    if (categoryFilter === "ALL" || tles.length === 0) return null;
    const mask = new Uint8Array(tles.length);
    for (let i = 0; i < tles.length; i += 1) {
      mask[i] = getSatelliteCategory(tles[i].name) === categoryFilter ? 1 : 0;
    }
    return mask;
  }, [tles, categoryFilter]);

  const searchMatches = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase();
    if (q.length < 2) return [];
    const matches: Array<{ index: number; tle: Tle }> = [];
    for (let i = 0; i < tles.length; i += 1) {
      if (
        tles[i].name.toLowerCase().includes(q) ||
        tles[i].noradId.toLowerCase().includes(q)
      ) {
        matches.push({ index: i, tle: tles[i] });
        if (matches.length >= 8) break;
      }
    }
    return matches;
  }, [catalogSearch, tles]);

  const focusNoradPair = useCallback(
    (pId: string, sId: string) => {
      const norm = (id: string) => id.trim().replace(/^0+/, "") || "0";
      const idxA = tles.findIndex((t) => norm(t.noradId) === norm(pId));
      const idxB = tles.findIndex((t) => norm(t.noradId) === norm(sId));
      if (idxA >= 0 && idxB >= 0) {
        setSelectedPair([idxA, idxB]);
        setFocusedObject(idxA);
      }
    },
    [tles]
  );

  const throughputSatsPerSec = useMemo(() => {
    if (latencyMs <= 0 || tles.length === 0) return 0;
    return Math.round(tles.length / (latencyMs / 1000));
  }, [tles.length, latencyMs]);

  const handleRunScreening = useCallback(() => {
    if (
      latencyMs <= 0 ||
      positionsRef.current.length === 0 ||
      !Number.isFinite(snapshotSimTimeRef.current) ||
      snapshotSimTimeRef.current <= 0
    ) return;
    setIsScreening(true);

    window.setTimeout(() => {
      try {
        const positions = positionsRef.current;
        const snapshotMs = snapshotSimTimeRef.current;
        const count = Math.min(tles.length, Math.floor(positions.length / 3));
        const options = {
          satIds: tles.slice(0, count).map((tle) => tle.noradId),
          timestamps: new Array(count).fill(snapshotMs),
        };
        const bruteStart = performance.now();
        const brutePairs = bruteForce(positions, thresholdKm, options);
        const bruteTimeMs = performance.now() - bruteStart;

        const gridStart = performance.now();
        const gridPairs = gridScreen(positions, thresholdKm, options);
        const gridTimeMs = performance.now() - gridStart;

        const matches =
          brutePairs.length === gridPairs.length &&
          brutePairs.every(
            (pair, index) =>
              pair.a === gridPairs[index].a &&
              pair.b === gridPairs[index].b &&
              Math.abs(pair.distKm - gridPairs[index].distKm) <= 1e-4
          );
        setScreeningStats({
          bruteTimeMs,
          gridTimeMs,
          speedup: bruteTimeMs / Math.max(gridTimeMs, 0.001),
          pairCount: gridPairs.length,
          matches,
          simTimestampMs: snapshotMs,
        });
        setConjunctions(gridPairs);
        setPanelEvents([]);
        const closestPair = gridPairs.reduce(
          (closest, pair) => (pair.distKm < closest.distKm ? pair : closest),
          gridPairs[0]
        );
        setSelectedPair(
          closestPair ? [closestPair.a, closestPair.b] : null
        );
      } finally {
        setIsScreening(false);
      }
    }, 20);
  }, [latencyMs, positionsRef, snapshotSimTimeRef, thresholdKm, tles]);

  const collisionEvents = useMemo<CollisionEventVisual[]>(() => {
    if (panelEvents.length > 0) return panelEvents;
    return conjunctions.map((c) => ({
      objectA: c.a,
      objectB: c.b,
      distance: c.distKm,
      riskLevel: riskOf(c.distKm, riskThresholds),
    }));
  }, [panelEvents, conjunctions, riskThresholds]);

  const firstTle = tles[0];

  return (
    <div className="app-shell">
      <AppHeader
        active="radar"
        status={tleError || catalog.error ? "DATA UNAVAILABLE" : undefined}
        timestamp={utcTime}
      />

      <main className="mx-auto w-full max-w-[1560px] px-4 py-6 sm:px-6 lg:px-8 space-y-5">
        <section className="app-fade-up flex flex-wrap items-end justify-between gap-4">
          <div>
            {/* <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">
              Live orbital monitor
            </h1> */}
            {/* <p className="mt-1 max-w-xl text-sm text-slate-300">
              Track active satellites in 3D and screen close approaches.
            </p> */}
          </div>

          <button
            className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-white/20 bg-white/10 px-4 text-xs font-semibold text-white backdrop-blur-md transition-all hover:bg-white/20 active:scale-[0.985] cursor-pointer"
            onClick={() => setCollisionPanelOpen(true)}
            type="button"
          >
            <ShieldAlert className="h-4 w-4 text-teal-300" />
            Collision engine
          </button>
        </section>

        {(tleError || catalog.error) && (
          <div
            className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
            role="alert"
          >
            Could not load the satellite catalog: {tleError || catalog.error}
          </div>
        )}

        {/* ── Hero 3D Orbital Stage ── */}
        <section
          id="visualization"
          className="app-fade-up scroll-mt-24 overflow-hidden"
          style={{ animationDelay: "60ms" }}
        >
          <div className="h-[480px] overflow-hidden sm:h-[580px] lg:h-[620px]">
            <Globe
              positionsRef={positionsRef}
              simTimeRef={simTimeRef}
              snapshotSimTimeRef={snapshotSimTimeRef}
              count={tles.length}
              pair={selectedPair}
              onSelectPair={setSelectedPair}
              tles={tles}
              collisionEvents={collisionEvents}
              focusedObject={focusedObject}
              onSelectSat={(idx) => {
                setSelectedSatIndex(idx);
                setFocusedObject(idx);
              }}
              visibleMask={visibleMask}
              escapeTrajectory={escapeTrajectory}
              debrisCloud={debrisCloud}
              warningLevel={warningLevel}
            />
          </div>
        </section>

        {/* ── Live Engine Telemetry Strip ── */}
        <section
          className="app-fade-up grid grid-cols-2 gap-3 lg:grid-cols-4"
          aria-label="Live engine telemetry"
          style={{ animationDelay: "90ms" }}
        >
          <TelemetryPill
            icon={<Layers3 className="h-4 w-4" />}
            label="Satellites"
            value={tles.length ? tles.length.toLocaleString() : "—"}
            summary="Active orbital objects currently tracked in 3D."
            importance="Determines how many trajectories are propagated and screened for close approaches."
          />
          <TelemetryPill
            icon={<Cpu className="h-4 w-4" />}
            label="Workers"
            value={`${workerCount} ${workerCount === 1 ? "thread" : "threads"}`}
            summary="Parallel browser Web Workers computing SGP4 orbits."
            importance="Splits orbit math across CPU cores so the 3D view stays smooth at higher counts."
          />
          <TelemetryPill
            icon={<Activity className="h-4 w-4" />}
            label="Tick"
            value={latencyMs > 0 ? `${latencyMs} ms` : "Starting…"}
            summary="Time taken to compute one full position update."
            importance="Lower tick latency means smoother, more responsive real-time satellite motion."
          />
          <TelemetryPill
            icon={<Radio className="h-4 w-4" />}
            label="Throughput"
            value={throughputSatsPerSec ? `${throughputSatsPerSec.toLocaleString()} /s` : "—"}
            summary="Satellite position updates calculated every second."
            importance="Measures how efficiently your browser scales orbital propagation."
          />
        </section>

        {/* ── Clicked Satellite Details Card (13 fields) ── */}
        {selectedSatIndex !== null && tles[selectedSatIndex] && (
          <SatelliteInspector
            tle={tles[selectedSatIndex]}
            simTimeMs={
              snapshotSimTimeRef.current > 0
                ? snapshotSimTimeRef.current
                : (simulationStartMs ?? Date.now()) + timeOffsetMinutes * 60_000
            }
            isPrimary={primaryNoradId === tles[selectedSatIndex].noradId}
            isSecondary={secondaryNoradId === tles[selectedSatIndex].noradId}
            onSetPrimary={() => {
              setPrimaryNoradId(tles[selectedSatIndex].noradId);
              setCollisionPanelOpen(true);
            }}
            onSetSecondary={() => {
              setSecondaryNoradId(tles[selectedSatIndex].noradId);
              setCollisionPanelOpen(true);
            }}
            onClose={() => {
              setSelectedSatIndex(null);
              if (!selectedPair) setFocusedObject(null);
            }}
          />
        )}

        {/* ── Sleek Horizontal Control Dock ── */}
        <section
          className="app-panel app-fade-up p-4 sm:p-5"
          aria-labelledby="configuration-title"
          style={{ animationDelay: "120ms" }}
        >
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3.5">
            <div>
              <h2 id="configuration-title" className="text-sm font-bold text-white">
                Simulation &amp; screening controls
              </h2>
              <p className="text-xs text-slate-300">
                Adjust propagation scale and proximity thresholds, then screen the live orbital snapshot.
              </p>
            </div>
            <button
              className="app-button app-button-primary min-w-[190px]"
              disabled={latencyMs <= 0 || isScreening || !tles.length}
              onClick={handleRunScreening}
              type="button"
            >
              <Zap className="h-4 w-4" />
              {isScreening ? "Screening…" : "Run live screening"}
            </button>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <ControlGroup
              label="Satellite count"
              summary="Number of active satellites loaded into the 3D view and screening pool."
              importance="Higher counts test real-world orbital density and parallel scaling."
            >
              <div className="grid grid-cols-3 gap-1.5">
                {SATELLITE_COUNTS.map((count) => (
                  <ChoiceButton
                    key={count}
                    selected={satelliteCount === count}
                    onClick={() => setSatelliteCount(count)}
                  >
                    {count.toLocaleString()}
                  </ChoiceButton>
                ))}
              </div>
            </ControlGroup>

            <ControlGroup
              label="Browser workers"
              summary="Parallel Web Worker threads computing SGP4 orbital positions."
              importance="Matches your CPU cores to keep frame updates smooth at higher counts."
            >
              <div className="grid grid-cols-4 gap-1.5">
                {THREAD_COUNTS.map((count) => (
                  <ChoiceButton
                    key={count}
                    selected={workerCount === count}
                    onClick={() => setWorkerCount(count)}
                  >
                    {count}
                  </ChoiceButton>
                ))}
              </div>
            </ControlGroup>

            <ControlGroup
              label="Simulation rate"
              summary="Time-lapse multiplier from real-time (1×) up to 30× fast-forward."
              importance="Speeds up orbital motion so you can watch satellites converge sooner."
            >
              <div className="grid grid-cols-4 gap-1.5">
                {SIMULATION_SPEEDS.map((speed) => (
                  <ChoiceButton
                    key={speed}
                    selected={simSpeed === speed}
                    onClick={() => setSimSpeed(speed)}
                  >
                    {speed}×
                  </ChoiceButton>
                ))}
              </div>
            </ControlGroup>

            <ControlGroup
              label="Screening range"
              summary="Maximum 3D separation distance (km) flagged as a close approach."
              importance="Wider ranges catch early-warning pairs; narrower ranges isolate the closest encounters."
            >
              <div className="grid grid-cols-3 gap-1.5">
                {THRESHOLDS_KM.map((threshold) => (
                  <ChoiceButton
                    key={threshold}
                    selected={thresholdKm === threshold}
                    onClick={() => setThresholdKm(threshold)}
                  >
                    {threshold} km
                  </ChoiceButton>
                ))}
              </div>
            </ControlGroup>
          </div>

          <div className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <ControlGroup
              label="Catalog search"
              summary="Find any loaded satellite by name or NORAD catalog ID."
              importance="Quickly jump to and inspect an individual spacecraft."
            >
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={catalogSearch}
                  onChange={(e) => setCatalogSearch(e.target.value)}
                  placeholder="Name or NORAD ID…"
                  className="app-control min-h-9 py-1.5 pl-8 text-xs"
                />
                {searchMatches.length > 0 && (
                  <div className="absolute left-0 right-0 top-full z-50 mt-1 max-h-48 overflow-y-auto rounded-lg border border-slate-700/80 bg-[#071322] p-1 shadow-xl">
                    {searchMatches.map(({ index, tle }) => (
                      <button
                        key={tle.noradId}
                        type="button"
                        onClick={() => {
                          setSelectedSatIndex(index);
                          setFocusedObject(index);
                          setCatalogSearch("");
                          document
                            .getElementById("visualization")
                            ?.scrollIntoView({ behavior: "smooth", block: "center" });
                        }}
                        className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-[11px] text-slate-200 hover:bg-white/10"
                      >
                        <span className="truncate pr-2">{tle.name}</span>
                        <span className="font-mono text-[10px] text-teal-300">{tle.noradId}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </ControlGroup>

            <ControlGroup
              label="Category filter"
              summary="Show only satellites matching a mission category on the 3D globe."
              importance="Isolates constellations, stations, or debris fields for clearer tracking."
            >
              <select
                aria-label="Filter satellites by category"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="app-control min-h-9 py-1.5 text-xs"
              >
                {SATELLITE_FILTERS.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </ControlGroup>

            <ControlGroup
              label={`Time offset (${timeOffsetMinutes === 0 ? "Live" : `${timeOffsetMinutes > 0 ? "+" : ""}${timeOffsetMinutes}m`})`}
              summary="Scrub simulated orbital time backward or forward up to 2 hours."
              importance="Preview upcoming satellite positions or inspect recent orbital passes."
            >
              <div className="flex items-center gap-2 pt-1">
                <input
                  type="range"
                  min={-120}
                  max={120}
                  step={1}
                  value={timeOffsetMinutes}
                  onChange={(e) => setTimeOffsetMinutes(Number(e.target.value))}
                  className="flex-1"
                  aria-label="Time offset in minutes"
                />
                {timeOffsetMinutes !== 0 && (
                  <button
                    type="button"
                    onClick={() => setTimeOffsetMinutes(0)}
                    className="rounded border border-white/15 bg-white/[0.06] px-2 py-1 text-[10px] font-semibold text-teal-300 hover:bg-white/10"
                  >
                    Live
                  </button>
                )}
              </div>
            </ControlGroup>
          </div>

          <div
            id="tle-data"
            className="mt-4 scroll-mt-24 border-t border-white/10 pt-3 text-[11px] text-slate-400"
          >
            <details className="group">
              <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 select-none">
                <span className="inline-flex flex-wrap items-center gap-2">
                  <Database className="h-3.5 w-3.5 text-teal-300" />
                  <span className="font-semibold text-slate-200">CelesTrak TLE catalog</span>
                  {catalog.stats && (
                    <span>
                      · {catalog.stats.uniqueRecords.toLocaleString()} unique NORAD IDs (
                      {catalog.stats.totalRecords.toLocaleString()} records,{" "}
                      {catalog.stats.duplicateRecordsRemoved.toLocaleString()} duplicates removed)
                    </span>
                  )}
                  {celestrakLastUpdated && (
                    <span className="text-slate-400">
                      · Last updated: {formatIST(celestrakLastUpdated)}
                    </span>
                  )}
                  {syncStatus?.last_updated && (
                    <span className={syncStatus.is_stale ? "text-amber-300" : "text-slate-400"}>
                      · Space-Track &amp; NOAA updated: {formatIST(syncStatus.last_updated)}
                      {syncStatus.is_stale ? " (stale)" : ""}
                    </span>
                  )}
                  {syncStatus?.next_update && (
                    <span>
                      · Next update: {formatIST(syncStatus.next_update)}
                    </span>
                  )}
                </span>
                {firstTle && (
                  <span className="font-semibold text-teal-300 group-hover:underline">
                    Inspect sample TLE · {firstTle.name}
                  </span>
                )}
              </summary>
              {firstTle && (
                <code className="mt-2.5 block break-all rounded-lg border border-white/10 bg-slate-950/60 px-3 py-2 text-[10px] leading-5 text-slate-300">
                  {firstTle.line1}
                  <br />
                  {firstTle.line2}
                </code>
              )}
            </details>
          </div>
        </section>

        {screeningStats && (
          <section className="app-panel app-fade-up p-4 sm:p-5" aria-labelledby="screening-report-title">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 id="screening-report-title" className="text-sm font-bold text-white">
                  Browser screening comparison
                </h2>
                <p className="mt-1 text-xs text-slate-400">
                  Measured on this browser for {tles.length.toLocaleString()} satellites at a{" "}
                  {thresholdKm} km threshold.
                </p>
              </div>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold ${
                  screeningStats.matches
                    ? "border-emerald-400/30 bg-emerald-500/15 text-emerald-300"
                    : "border-rose-400/30 bg-rose-500/15 text-rose-300"
                }`}
              >
                {screeningStats.matches ? (
                  <CheckCircle2 className="h-4 w-4" />
                ) : (
                  <Activity className="h-4 w-4" />
                )}
                {screeningStats.matches ? "Results match" : "Results differ"}
              </span>
            </div>
            <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <ResultMetric label="Brute-force O(N²)" value={`${screeningStats.bruteTimeMs.toFixed(2)} ms`} />
              <ResultMetric label="Spatial grid" value={`${screeningStats.gridTimeMs.toFixed(2)} ms`} />
              <ResultMetric label="Measured ratio" value={`${screeningStats.speedup.toFixed(2)}×`} />
              <ResultMetric label="Close pairs" value={screeningStats.pairCount.toLocaleString()} />
            </div>
          </section>
        )}

        <section id="screening-results" className="app-fade-up scroll-mt-24 space-y-5" style={{ animationDelay: "160ms" }}>
          <ConjunctionTable
            conjunctions={conjunctions}
            selectedPair={selectedPair}
            onSelectPair={setSelectedPair}
            tles={tles}
            thresholds={riskThresholds}
            simTimestampMs={screeningStats?.simTimestampMs ?? null}
          />
          <HighRiskForecastTable
            items={forecastItems}
            computedAt={forecastComputedAt}
            error={forecastError}
            loading={forecastLoading}
            onRefresh={loadOureStatusAndForecast}
            onSelectPair={(pId, sId) => {
              setPrimaryNoradId(pId);
              setSecondaryNoradId(sId);
              focusNoradPair(pId, sId);
              setCollisionPanelOpen(true);
            }}
          />
          <AbbreviationsList />
        </section>
      </main>

      <CollisionPanel
        positionsRef={positionsRef}
        velocitiesRef={velocitiesRef}
        snapshotSimTimeRef={snapshotSimTimeRef}
        totalObjects={tles.length}
        tles={tles}
        selectedPair={selectedPair}
        onSelectPair={(pair: [number, number] | null) => {
          setSelectedPair(pair);
          if (pair) setFocusedObject(pair[0]);
        }}
        onRiskThresholdsChange={setRiskThresholds}
        onEventsChange={setPanelEvents}
        onSelectEvent={(event) => {
          if (event) setFocusedObject(event.objectA);
        }}
        isOpen={collisionPanelOpen}
        onClose={() => setCollisionPanelOpen(false)}
        primaryNoradId={primaryNoradId}
        secondaryNoradId={secondaryNoradId}
        onChangePrimaryNoradId={setPrimaryNoradId}
        onChangeSecondaryNoradId={setSecondaryNoradId}
        onEscapeTrajectory={setEscapeTrajectory}
        onDebrisCloud={setDebrisCloud}
        onWarningLevel={setWarningLevel}
        onFocusNoradPair={focusNoradPair}
      />
    </div>
  );
}

function TelemetryPill({
  icon,
  label,
  value,
  summary,
  importance,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  summary: string;
  importance: string;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div
      tabIndex={0}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      className={`relative flex items-center justify-between gap-3 rounded-xl px-4 py-3 transition-all duration-150 focus-visible:outline-2 focus-visible:outline-teal-400 ${
        open
          ? "z-50 -translate-y-0.5 bg-white/[0.08] backdrop-blur-md"
          : "z-10 bg-transparent hover:bg-white/[0.04]"
      }`}
    >
      <div className="min-w-0">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          {label}
        </p>
        <p className="mt-0.5 text-xl font-bold tracking-tight tabular-nums text-white">
          {value}
        </p>
      </div>
      <span
        className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-white/[0.06] text-teal-300 transition-transform duration-150 ${
          open ? "scale-105 bg-white/[0.12]" : ""
        }`}
      >
        {icon}
      </span>

      {open && (
        <div
          role="tooltip"
          className="pointer-events-none absolute bottom-full left-1/2 z-50 mb-2.5 w-64 -translate-x-1/2 rounded-xl border border-slate-700/80 bg-[#071322]/95 p-3 text-left text-xs text-slate-100 shadow-2xl backdrop-blur-md"
        >
          <p className="font-semibold text-teal-300">{label}</p>
          <p className="mt-1 leading-relaxed text-slate-200">{summary}</p>
          <p className="mt-1.5 border-t border-white/10 pt-1.5 text-[11px] leading-relaxed text-slate-300">
            <span className="font-semibold text-white">Why it matters:</span> {importance}
          </p>
        </div>
      )}
    </div>
  );
}

function ControlGroup({
  label,
  summary,
  importance,
  children,
}: {
  label: string;
  summary: string;
  importance: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      className={`relative rounded-xl border p-3 transition-colors duration-150 ${
        open
          ? "z-50 border-teal-400/50 bg-white/[0.08]"
          : "z-10 border-white/10 bg-white/[0.04]"
      }`}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <label className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
          {label}
        </label>
      </div>
      {children}

      {open && (
        <div
          role="tooltip"
          className="pointer-events-none absolute bottom-full left-1/2 z-50 mb-2.5 w-64 -translate-x-1/2 rounded-xl border border-slate-700/80 bg-[#0b1f33] p-3 text-left text-xs text-slate-100 shadow-2xl"
        >
          <p className="font-semibold text-teal-300">{label}</p>
          <p className="mt-1 leading-relaxed text-slate-200">{summary}</p>
          <p className="mt-1.5 border-t border-white/10 pt-1.5 text-[11px] leading-relaxed text-slate-300">
            <span className="font-semibold text-white">Why it matters:</span> {importance}
          </p>
        </div>
      )}
    </div>
  );
}

function ChoiceButton({
  selected,
  onClick,
  children,
}: {
  selected: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      className={`min-h-9 rounded-lg border px-2 text-xs font-semibold transition-all duration-150 active:scale-[0.97] ${
        selected
          ? "border-teal-400/60 bg-gradient-to-b from-[#1e5f8a] to-[#2a9d8f] text-white shadow-sm"
          : "border-white/15 bg-white/[0.04] text-slate-300 hover:border-teal-400/50 hover:bg-white/[0.08] hover:text-white"
      }`}
      onClick={onClick}
      type="button"
      aria-pressed={selected}
    >
      {children}
    </button>
  );
}

function ResultMetric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-white/10 bg-white/[0.04] px-3 py-3">
      <p className="text-[11px] font-medium text-slate-400">{label}</p>
      <p className="mt-1 text-lg font-bold text-white">{value}</p>
    </div>
  );
}
