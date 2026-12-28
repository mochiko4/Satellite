"use client";
import { formatIST } from "@/lib/formatTime";


import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  Zap,
  ShieldAlert,
  Activity,
  CheckCircle2,
  XCircle,
  X,
  Crosshair,
} from "lucide-react";
import { COLLISION_CONFIG } from "../collision/config.js";
import { runSequentialCollisionDetection } from "../collision/sequential.js";
import { ParallelCollisionEngine } from "../collision/parallel.js";
import { compareCollisionResults } from "../collision/verify.js";
import DigantToolsDrawerContent from "../../components/DigantToolsDrawerContent";
import AbbreviationsList from "../../components/AbbreviationsList";

/**
 * Collisions & HPC Benchmark Panel
 * Side panel on desktop, bottom sheet on mobile.
 */
export default function CollisionPanel({
  positionsRef,
  velocitiesRef,
  snapshotSimTimeRef,
  totalObjects = 1000,
  tles = [],
  selectedPair = null,
  onSelectPair = () => {},
  onSelectEvent = () => {},
  onEventsChange = () => {},
  onRiskThresholdsChange = () => {},
  isOpen = true,
  onClose = () => {},
  primaryNoradId = "",
  secondaryNoradId = "",
  onChangePrimaryNoradId = () => {},
  onChangeSecondaryNoradId = () => {},
  onEscapeTrajectory = () => {},
  onDebrisCloud = () => {},
  onWarningLevel = () => {},
  onFocusNoradPair = () => {}
}) {
  const [panelTab, setPanelTab] = useState("live");
  const [mode, setMode] = useState("parallel");
  const [workerCount, setWorkerCount] = useState(() =>
    typeof navigator !== "undefined" ? Math.min(4, navigator.hardwareConcurrency || 4) : 4
  );
  const [isRunning, setIsRunning] = useState(false);
  const [detectionError, setDetectionError] = useState("");
  const [eventSearch, setEventSearch] = useState("");
  const [eventRiskFilter, setEventRiskFilter] = useState("all");
  const [eventSort, setEventSort] = useState("distance-asc");

  // Configurable demonstration thresholds (km)
  const [screeningThresholdKm, setScreeningThresholdKm] = useState(
    COLLISION_CONFIG.maxDistanceThresholdKm
  );
  const [warningThresholdKm, setWarningThresholdKm] = useState(
    COLLISION_CONFIG.risk.warningKm
  );
  const [criticalThresholdKm, setCriticalThresholdKm] = useState(
    COLLISION_CONFIG.risk.criticalKm
  );

  // Auto re-check state
  const [autoRecheck, setAutoRecheck] = useState(false);
  const [recheckIntervalSec, setRecheckIntervalSec] = useState(5);

  // Live detection metrics
  const [lastRunStats, setLastRunStats] = useState(null);
  const [events, setEvents] = useState([]);
  const [focusedEvent, setFocusedEvent] = useState(null);
  const [parityStatus, setParityStatus] = useState(null); // { matches: boolean, message: string }

  const parallelEngineRef = useRef(null);

  // Initialize the browser worker pool.
  useEffect(() => {
    parallelEngineRef.current = new ParallelCollisionEngine(4);

    return () => {
      if (parallelEngineRef.current) {
        parallelEngineRef.current.terminate();
      }
    };
  }, []);

  // Sync worker engine count
  useEffect(() => {
    if (parallelEngineRef.current) {
      parallelEngineRef.current.setWorkerCount(workerCount);
    }
  }, [workerCount]);

  // Execute Detection Run
  const handleRunDetection = useCallback(async () => {
    const pos = positionsRef?.current;
    if (!pos || pos.length < 3 || !tles.length) {
      setDetectionError("No current satellite position snapshot is available.");
      return;
    }

    setIsRunning(true);
    setDetectionError("");
    const vel = velocitiesRef?.current || null;
    const n = Math.min(totalObjects, tles.length, Math.floor(pos.length / 3));
    const snapshotMs = snapshotSimTimeRef?.current;
    if (!Number.isFinite(snapshotMs) || snapshotMs <= 0) {
      setDetectionError("Waiting for a complete satellite snapshot at one simulation timestamp.");
      setIsRunning(false);
      return;
    }
    const satIds = tles.slice(0, n).map((t) => t.noradId);
    const timestamps = new Array(n).fill(snapshotMs);
    const safeCritical = criticalThresholdKm;
    const safeWarning = warningThresholdKm;
    const safeScreening = screeningThresholdKm;
    let validPositionCount = 0;
    for (let index = 0; index < n; index += 1) {
      const offset = index * 3;
      if (
        Number.isFinite(pos[offset]) &&
        Number.isFinite(pos[offset + 1]) &&
        Number.isFinite(pos[offset + 2])
      ) {
        validPositionCount += 1;
      }
    }
    const options = {
      satIds,
      timestamps,
      riskThresholds: {
        criticalKm: safeCritical,
        warningKm: safeWarning,
      },
    };

    try {
      let runResult;

      if (mode === "sequential") {
        runResult = runSequentialCollisionDetection(pos, vel, n, safeScreening, options);
        setParityStatus({ matches: true, message: "Baseline sequential execution" });
      } else {
        // Parallel mode execution
        runResult = await parallelEngineRef.current.run(pos, vel, n, safeScreening, options);

        // Verification against sequential baseline
        const seqResult = runSequentialCollisionDetection(pos, vel, n, safeScreening, options);
        const parity = compareCollisionResults(seqResult.events, runResult.events);
        setParityStatus(parity);
      }

      const sortedEvents = [...runResult.events].sort((a, b) => a.distance - b.distance);
      const highCount = sortedEvents.filter((e) => e.riskLevel === "high").length;
      const mediumCount = sortedEvents.filter((e) => e.riskLevel === "medium").length;
      const lowCount = sortedEvents.filter((e) => e.riskLevel === "low").length;
      const minSeparationKm = sortedEvents.length > 0 ? sortedEvents[0].distance : null;

      setDetectionError("");
      setEvents(sortedEvents);
      onEventsChange(sortedEvents);
      setLastRunStats({
        timeMs: runResult.executionTimeMs,
        pairsChecked: runResult.candidatePairsCount,
        possiblePairs: (n * (n - 1)) / 2,
        collisionsFound: sortedEvents.length,
        highCount,
        mediumCount,
        lowCount,
        minSeparationKm,
        objectsScanned: n,
        validPositions: validPositionCount,
        invalidPositions: n - validPositionCount,
        mode: runResult.mode,
        workers: mode === "parallel" ? workerCount : 1,
        simTimestampUtc: new Date(snapshotMs).toISOString().replace(".000Z", "Z"),
        timestamp: new Date().toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour12: false }) + " IST"
      });

      // Highlight closest pair if any
      if (sortedEvents.length > 0) {
        const top = sortedEvents[0];
        onSelectPair([top.objectA, top.objectB]);
        setFocusedEvent(top);
      } else {
        setFocusedEvent(null);
      }
    } catch (err) {
      console.error("Collision detection run error:", err);
      setDetectionError(err instanceof Error ? err.message : "Collision detection failed.");
    } finally {
      setIsRunning(false);
    }
  }, [
    positionsRef,
    velocitiesRef,
    snapshotSimTimeRef,
    totalObjects,
    tles,
    mode,
    workerCount,
    criticalThresholdKm,
    warningThresholdKm,
    screeningThresholdKm,
    setDetectionError,
    onSelectPair,
    onEventsChange,
  ]);

  // Auto Re-check timer
  useEffect(() => {
    if (!autoRecheck) return;
    const timer = setInterval(() => {
      if (!isRunning) {
        handleRunDetection();
      }
    }, recheckIntervalSec * 1000);
    return () => clearInterval(timer);
  }, [autoRecheck, recheckIntervalSec, isRunning, handleRunDetection]);

  const getObjectLabel = (idx) => {
    const sat = tles && tles[idx];
    if (sat && sat.name) {
      return sat.noradId ? `${sat.name} (${sat.noradId})` : sat.name;
    }
    return `OBJ-${idx.toString().padStart(4, "0")}`;
  };

  const getObjectNoradId = (idx) => {
    const sat = tles && tles[idx];
    return sat?.noradId || String(idx);
  };

  const visibleEvents = events
    .filter((event) => {
      if (eventRiskFilter !== "all" && event.riskLevel !== eventRiskFilter) {
        return false;
      }
      const query = eventSearch.trim().toLowerCase();
      if (!query) return true;
      return `${getObjectLabel(event.objectA)} ${getObjectLabel(event.objectB)}`
        .toLowerCase()
        .includes(query);
    })
    .sort((left, right) => {
      const descending = eventSort.endsWith("desc");
      let difference;
      if (eventSort.startsWith("risk")) {
        const order = { high: 0, medium: 1, low: 2 };
        difference = order[left.riskLevel] - order[right.riskLevel];
      } else {
        difference = left.distance - right.distance;
      }
      return descending ? -difference : difference;
    });

  if (!isOpen) return null;

  return (
    <div
      className="collision-engine-panel fixed inset-x-0 bottom-0 z-40 flex max-h-[85vh] flex-col overflow-hidden rounded-t-2xl border border-slate-800/90 bg-slate-950/95 font-sans text-slate-100 shadow-2xl backdrop-blur-xl md:inset-y-16 md:right-0 md:left-auto md:w-[460px] md:max-h-none md:rounded-l-2xl md:rounded-tr-none"
    >
      {/* Panel Header */}
      <div className="flex shrink-0 items-center justify-between border-b border-slate-800/80 px-5 py-3.5">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-teal-400/30 bg-gradient-to-br from-[#1e5f8a]/30 to-[#2a9d8f]/25 text-teal-300">
            <ShieldAlert className="h-4 w-4" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-bold tracking-tight text-white">
                Collision engine
              </h2>
              <span className="rounded-md border border-teal-400/25 bg-teal-400/10 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-wider text-teal-300">
                JS workers
              </span>
            </div>
            <p className="text-[11px] text-slate-400">
              Short-horizon close-approach screening
            </p>
          </div>
        </div>

        <button
          onClick={onClose}
          aria-label="Close collision panel"
          className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-800 bg-slate-900/70 text-slate-400 transition-colors hover:border-slate-700 hover:bg-slate-800 hover:text-white cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Main Body */}
      <div className="flex-1 overflow-y-auto p-5 space-y-5">
        {/* Panel View Tabs */}
        <div className="grid grid-cols-3 gap-1 rounded-xl border border-slate-800 bg-slate-950/80 p-1 text-[11px] font-semibold">
          {[
            { id: "live", label: "Live JS" },
            { id: "pair", label: "Pair & Avoid" },
            { id: "ops", label: "CDM / Fleet" },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setPanelTab(tab.id)}
              className={`rounded-lg py-1.5 transition-all cursor-pointer ${
                panelTab === tab.id
                  ? "bg-gradient-to-r from-[#1e5f8a] to-[#2a9d8f] text-white shadow-sm"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {panelTab !== "live" ? (
          <DigantToolsDrawerContent
            mode={panelTab}
            tles={tles}
            primaryNoradId={primaryNoradId}
            secondaryNoradId={secondaryNoradId}
            onChangePrimary={onChangePrimaryNoradId}
            onChangeSecondary={onChangeSecondaryNoradId}
            onEscapeTrajectory={onEscapeTrajectory}
            onDebrisCloud={onDebrisCloud}
            onWarningLevel={onWarningLevel}
            onFocusNoradPair={onFocusNoradPair}
          />
        ) : (
        <>
        {detectionError && (
          <div
            className="rounded-xl border border-rose-500/40 bg-rose-950/60 px-3.5 py-2.5 text-xs text-rose-200"
            role="alert"
          >
            {detectionError}
          </div>
        )}

        {/* Execution & Thresholds Card */}
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Execution pipeline
            </span>

            {parityStatus && (
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                  parityStatus.matches
                    ? "border-emerald-500/40 bg-emerald-950/80 text-emerald-300"
                    : "border-rose-500/40 bg-rose-950/80 text-rose-300"
                }`}
              >
                {parityStatus.matches ? (
                  <>
                    <CheckCircle2 className="h-3 w-3" />
                    <span>Parity verified</span>
                  </>
                ) : (
                  <>
                    <XCircle className="h-3 w-3" />
                    <span>Mismatch</span>
                  </>
                )}
              </span>
            )}
          </div>

          {/* Mode Segmented Control */}
          <div className="grid grid-cols-2 gap-1 rounded-xl border border-slate-800 bg-slate-950/80 p-1 text-xs font-semibold">
            <button
              onClick={() => setMode("sequential")}
              className={`rounded-lg py-2 transition-all cursor-pointer ${
                mode === "sequential"
                  ? "bg-slate-800 text-white shadow-sm"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Sequential (1T)
            </button>
            <button
              onClick={() => setMode("parallel")}
              className={`rounded-lg py-2 transition-all cursor-pointer ${
                mode === "parallel"
                  ? "bg-gradient-to-r from-[#1e5f8a] to-[#2a9d8f] text-white shadow-sm"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Parallel ({workerCount}T)
            </button>
          </div>

          {/* Worker Count (if parallel) */}
          {mode === "parallel" && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400">Active workers</span>
                <span className="font-mono text-[11px] font-semibold text-teal-300">
                  {workerCount} {workerCount === 1 ? "thread" : "threads"}
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1.5 font-mono text-xs">
                {[1, 2, 4, 8].map((w) => (
                  <button
                    key={w}
                    onClick={() => setWorkerCount(w)}
                    className={`rounded-lg border py-1.5 font-semibold transition-all cursor-pointer ${
                      workerCount === w
                        ? "border-teal-400/50 bg-teal-500/20 text-teal-200"
                        : "border-slate-800 bg-slate-950/70 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                    }`}
                  >
                    {w}T
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Auto Re-check Controls */}
          <div className="flex items-center justify-between border-t border-slate-800/80 pt-3 text-xs">
            <button
              type="button"
              role="switch"
              aria-checked={autoRecheck}
              onClick={() => setAutoRecheck((v) => !v)}
              className="flex items-center gap-2.5 text-slate-300 hover:text-white cursor-pointer"
            >
              <span
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors ${
                  autoRecheck
                    ? "border-teal-400/60 bg-[#2a9d8f]"
                    : "border-slate-700 bg-slate-800"
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                    autoRecheck ? "translate-x-4" : "translate-x-0.5"
                  }`}
                />
              </span>
              <span>Auto re-check</span>
            </button>

            <div className="flex items-center gap-1 font-mono">
              {[3, 5, 10].map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setRecheckIntervalSec(s)}
                  className={`rounded-md border px-2 py-1 text-[11px] transition-colors cursor-pointer ${
                    recheckIntervalSec === s
                      ? "border-teal-400/40 bg-teal-500/15 text-teal-300"
                      : "border-slate-800 bg-slate-950/70 text-slate-500 hover:text-slate-300"
                  }`}
                >
                  {s}s
                </button>
              ))}
            </div>
          </div>

          {/* Configurable Demonstration Risk Thresholds */}
          <div className="space-y-2.5 border-t border-slate-800/80 pt-3.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Proximity thresholds
              </span>
              <span className="text-[11px] text-slate-500">km · demo bands</span>
            </div>
            <div className="grid grid-cols-3 gap-2.5">
              <label className="space-y-1">
                <span className="block text-[11px] font-medium text-rose-400">Critical</span>
                <input
                  type="number"
                  min={0}
                  max={Math.max(0, warningThresholdKm - 0.1)}
                  step={0.1}
                  value={criticalThresholdKm}
                  onChange={(e) => {
                    const value = Number(e.target.value);
                    if (Number.isFinite(value)) {
                      const nextCriticalKm = Math.max(
                        0,
                        Math.min(warningThresholdKm - 0.1, value)
                      );
                      setCriticalThresholdKm(nextCriticalKm);
                      onRiskThresholdsChange({
                        criticalKm: nextCriticalKm,
                        warningKm: warningThresholdKm,
                      });
                    }
                  }}
                  className="w-full rounded-lg border border-slate-800 bg-slate-950/90 px-2.5 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-rose-400/60"
                />
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] font-medium text-amber-400">Warning</span>
                <input
                  type="number"
                  min={criticalThresholdKm + 0.1}
                  max={screeningThresholdKm - 0.1}
                  step={0.1}
                  value={warningThresholdKm}
                  onChange={(e) => {
                    const value = Number(e.target.value);
                    if (Number.isFinite(value)) {
                      const nextWarningKm =
                        Math.max(
                          criticalThresholdKm + 0.1,
                          Math.min(screeningThresholdKm - 0.1, value)
                        );
                      setWarningThresholdKm(nextWarningKm);
                      onRiskThresholdsChange({
                        criticalKm: criticalThresholdKm,
                        warningKm: nextWarningKm,
                      });
                    }
                  }}
                  className="w-full rounded-lg border border-slate-800 bg-slate-950/90 px-2.5 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-amber-400/60"
                />
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] font-medium text-teal-400">Screen</span>
                <input
                  type="number"
                  min={warningThresholdKm + 0.1}
                  max={1000}
                  step={0.1}
                  value={screeningThresholdKm}
                  onChange={(e) => {
                    const value = Number(e.target.value);
                    if (Number.isFinite(value)) {
                      setScreeningThresholdKm(
                        Math.max(warningThresholdKm + 0.1, Math.min(1000, value))
                      );
                    }
                  }}
                  className="w-full rounded-lg border border-slate-800 bg-slate-950/90 px-2.5 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-teal-400/60"
                />
              </label>
            </div>
            <p className="text-[11px] leading-relaxed text-slate-400">
              High ≤ {criticalThresholdKm} km · Medium ≤ {warningThresholdKm} km · Low &gt; {warningThresholdKm} km
            </p>
          </div>

          {/* Primary CTA */}
          <button
            onClick={handleRunDetection}
            disabled={isRunning}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#1e5f8a] to-[#2a9d8f] py-2.5 text-xs font-bold tracking-wide text-white shadow-lg transition-all hover:brightness-110 active:scale-[0.99] cursor-pointer disabled:opacity-50"
          >
            <Zap className={`h-4 w-4 ${isRunning ? "animate-spin" : ""}`} />
            <span>{isRunning ? "Screening in flight…" : `Run ${mode} detection`}</span>
          </button>
        </div>

            {/* Live Counters Banner */}
            {lastRunStats && (
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 font-mono text-[11px]">
                  <div
                    style={{ backgroundColor: "var(--bg)", borderColor: "var(--panel-border)" }}
                    className="rounded-lg border p-2 text-center"
                  >
                    <div style={{ color: "var(--text-dim)" }} className="text-[10px] uppercase">
                      Satellites processed
                    </div>
                    <div className="text-slate-100 font-bold text-sm">
                      {lastRunStats.objectsScanned}
                    </div>
                  </div>

                  <div
                    style={{ backgroundColor: "var(--bg)", borderColor: "var(--panel-border)" }}
                    className="rounded-lg border p-2 text-center"
                  >
                    <div style={{ color: "var(--text-dim)" }} className="text-[10px] uppercase">
                      Valid positions
                    </div>
                    <div className="text-slate-100 font-bold text-sm">
                      {lastRunStats.validPositions}
                    </div>
                  </div>

                  <div
                    style={{ backgroundColor: "var(--bg)", borderColor: "var(--panel-border)" }}
                    className="rounded-lg border p-2 text-center"
                  >
                    <div style={{ color: "var(--text-dim)" }} className="text-[10px] uppercase">
                      Candidate pairs checked
                    </div>
                    <div className="text-amber-300 font-bold text-sm">
                      {lastRunStats.pairsChecked.toLocaleString()}
                    </div>
                  </div>

                  <div
                    style={{ backgroundColor: "var(--bg)", borderColor: "var(--panel-border)" }}
                    className="rounded-lg border p-2 text-center"
                  >
                    <div style={{ color: "var(--text-dim)" }} className="text-[10px] uppercase">
                      Unique close approaches
                    </div>
                    <div className="text-rose-400 font-bold text-sm">
                      {lastRunStats.collisionsFound}
                    </div>
                  </div>

                  <div
                    style={{ backgroundColor: "var(--bg)", borderColor: "var(--panel-border)" }}
                    className="rounded-lg border p-2 text-center"
                  >
                    <div style={{ color: "var(--text-dim)" }} className="text-[10px] uppercase">
                      Minimum separation
                    </div>
                    <div style={{ color: "var(--accent)" }} className="font-bold text-sm">
                      {lastRunStats.minSeparationKm !== null
                        ? `${lastRunStats.minSeparationKm.toFixed(3)} km`
                        : "—"}
                    </div>
                  </div>

                  <div
                    style={{ backgroundColor: "var(--bg)", borderColor: "var(--panel-border)" }}
                    className="rounded-lg border p-2 text-center"
                  >
                    <div style={{ color: "var(--text-dim)" }} className="text-[10px] uppercase">
                      Detection time
                    </div>
                    <div className="text-emerald-400 font-bold text-sm">
                      {lastRunStats.timeMs.toFixed(1)} ms
                    </div>
                  </div>
                </div>

                <div
                  style={{ backgroundColor: "var(--bg)", borderColor: "var(--panel-border)" }}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-1.5 font-mono text-[10px]"
                >
                  <div className="flex items-center gap-3">
                    <span className="text-rose-400 font-bold">HIGH: {lastRunStats.highCount}</span>
                    <span className="text-amber-400 font-bold">MED: {lastRunStats.mediumCount}</span>
                    <span className="text-emerald-400 font-bold">LOW: {lastRunStats.lowCount}</span>
                  </div>
                  <span className="text-slate-400">{formatIST(lastRunStats.simTimestampUtc)}</span>
                </div>
                <p className="text-[10px] text-slate-400">
                  Invalid positions rejected: {lastRunStats.invalidPositions} · Candidate pairs checked:{" "}
                  {lastRunStats.pairsChecked.toLocaleString()} of{" "}
                  {lastRunStats.possiblePairs.toLocaleString()} possible unique pairs · Current-proximity
                  thresholds are demonstration-only.
                </p>
              </div>
            )}

            {/* Focused Event Detail Card */}
            {focusedEvent && (
              <div
                style={{
                  backgroundColor: "var(--bg)",
                  borderColor: focusedEvent.riskLevel === "high" ? "#ef4444" : focusedEvent.riskLevel === "medium" ? "#f59e0b" : "#10b981"
                }}
                className="rounded-xl border p-3 font-mono text-xs space-y-2 relative"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Crosshair className="h-4 w-4 text-cyan-400" />
                      <span className="font-bold text-slate-100">CURRENT PROXIMITY</span>
                  </div>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                      focusedEvent.riskLevel === "high"
                        ? "bg-rose-950 text-rose-400 border border-rose-500/40"
                        : focusedEvent.riskLevel === "medium"
                        ? "bg-amber-950 text-amber-400 border border-amber-500/40"
                        : "bg-emerald-950 text-emerald-400 border border-emerald-500/40"
                    }`}
                  >
                    {focusedEvent.riskLevel} RISK
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2 text-[11px] pt-1">
                  <div>
                    <span className="text-slate-400">Sat 1: </span>
                    <span className="text-cyan-300 font-bold">{getObjectLabel(focusedEvent.objectA)}</span>
                    <div className="text-[10px] text-slate-400">NORAD ID: {getObjectNoradId(focusedEvent.objectA)}</div>
                  </div>
                  <div>
                    <span className="text-slate-400">Sat 2: </span>
                    <span className="text-rose-300 font-bold">{getObjectLabel(focusedEvent.objectB)}</span>
                    <div className="text-[10px] text-slate-400">NORAD ID: {getObjectNoradId(focusedEvent.objectB)}</div>
                  </div>
                  <div>
                    <span className="text-slate-400">Current Sep: </span>
                    <span className="text-slate-100 font-bold">{focusedEvent.distance.toFixed(3)} km</span>
                  </div>
                  <div>
                    <span className="text-slate-400">Rel Speed: </span>
                    <span className="text-slate-100 font-bold">{focusedEvent.relativeSpeed.toFixed(2)} km/s</span>
                  </div>
                  {focusedEvent.predictionAvailable ? (
                    <>
                      <div>
                        <span className="text-slate-400">Linear TCA: </span>
                        <span className="text-slate-100 font-bold">
                          {focusedEvent.timeOfClosestApproach > 0
                            ? `${focusedEvent.timeOfClosestApproach.toFixed(1)} s`
                            : "No future TCA"}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400">Linear min. separation: </span>
                        <span className="text-slate-100 font-bold">
                          {focusedEvent.closestApproachDistance.toFixed(3)} km
                        </span>
                      </div>
                    </>
                  ) : (
                    <div className="col-span-2 text-slate-400">
                      Predicted approach unavailable: valid relative velocities were not supplied.
                    </div>
                  )}
                </div>
                {lastRunStats?.simTimestampUtc && (
                  <div className="text-[10px] text-slate-400 pt-1 border-t border-slate-800">
                    Snapshot: {formatIST(lastRunStats.simTimestampUtc)} · Current proximity, not a confirmed collision
                    {focusedEvent.predictionAvailable
                      ? ` · Linear relative-motion estimate, ${COLLISION_CONFIG.maxTimeHorizonSec} s horizon`
                      : ""}
                  </div>
                )}
              </div>
            )}

            {/* Collision Event List */}
            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold uppercase tracking-wider text-slate-300">
                  Candidates ({events.length})
                </span>
                <span className="text-[11px] text-slate-500">Click a pair to focus</span>
              </div>

              <div className="space-y-2">
                <input
                  aria-label="Search close approaches by satellite name or NORAD ID"
                  className="w-full rounded-lg border border-slate-800 bg-slate-900/80 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 outline-none focus:border-teal-400/60"
                  onChange={(event) => setEventSearch(event.target.value)}
                  placeholder="Search satellite name or NORAD ID…"
                  type="search"
                  value={eventSearch}
                />
                <div className="grid grid-cols-2 gap-2">
                  <select
                    aria-label="Filter close approaches by risk"
                    className="rounded-lg border border-slate-800 bg-slate-900/80 px-2.5 py-2 text-xs text-slate-200 outline-none focus:border-teal-400/60"
                    onChange={(event) => setEventRiskFilter(event.target.value)}
                    value={eventRiskFilter}
                  >
                    <option value="all">All risk levels</option>
                    <option value="high">High risk</option>
                    <option value="medium">Medium risk</option>
                    <option value="low">Low risk</option>
                  </select>
                  <select
                    aria-label="Sort close approaches"
                    className="rounded-lg border border-slate-800 bg-slate-900/80 px-2.5 py-2 text-xs text-slate-200 outline-none focus:border-teal-400/60"
                    onChange={(event) => setEventSort(event.target.value)}
                    value={eventSort}
                  >
                    <option value="distance-asc">Closest first</option>
                    <option value="distance-desc">Farthest first</option>
                    <option value="risk-asc">High risk first</option>
                    <option value="risk-desc">Low risk first</option>
                  </select>
                </div>
              </div>

              {events.length === 0 ? (
                <div className="rounded-2xl border border-slate-800/80 bg-slate-900/40 p-6 text-center text-xs text-slate-400">
                  <Activity className="mx-auto mb-2 h-5 w-5 text-slate-600" />
                  <span>Run detection to screen close approaches in the current snapshot.</span>
                </div>
              ) : visibleEvents.length === 0 ? (
                <div className="rounded-2xl border border-slate-800/80 bg-slate-900/40 p-4 text-center text-xs text-slate-400">
                  No candidates match the current search and risk filter.
                </div>
              ) : (
                <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
                  {visibleEvents.map((ev, idx) => {
                    const isSelected = selectedPair && selectedPair[0] === ev.objectA && selectedPair[1] === ev.objectB;
                    return (
                      <div
                        key={`${ev.objectA}-${ev.objectB}-${idx}`}
                        onClick={() => {
                          onSelectPair([ev.objectA, ev.objectB]);
                          setFocusedEvent(ev);
                          onSelectEvent(ev);
                        }}
                        style={{
                          backgroundColor: isSelected ? "var(--accent-soft)" : "var(--bg)",
                          borderColor: isSelected ? "var(--accent)" : "var(--panel-border)"
                        }}
                        className="rounded-lg border p-2 font-mono text-xs cursor-pointer hover:border-slate-600 transition-all flex items-center justify-between"
                      >
                        <div className="flex items-center gap-2">
                          <span
                            className={`h-2 w-2 rounded-full ${
                              ev.riskLevel === "high"
                                ? "bg-rose-500 animate-pulse"
                                : ev.riskLevel === "medium"
                                ? "bg-amber-500"
                                : "bg-emerald-500"
                            }`}
                          />
                          <div>
                            <div className="font-bold text-slate-200 text-[11px]">
                              {getObjectLabel(ev.objectA)} ↔ {getObjectLabel(ev.objectB)}
                            </div>
                            <div className="text-[10px] text-slate-400">
                              Current separation: {ev.distance.toFixed(3)} km · Vrel: {ev.relativeSpeed.toFixed(1)} km/s
                            </div>
                          </div>
                        </div>

                        <div className="text-right">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase ${
                              ev.riskLevel === "high"
                                ? "bg-rose-950 text-rose-400 border border-rose-500/40"
                                : ev.riskLevel === "medium"
                                ? "bg-amber-950 text-amber-400 border border-amber-500/40"
                                : "bg-emerald-950 text-emerald-400 border border-emerald-500/40"
                            }`}
                          >
                            {ev.riskLevel}
                          </span>
                          <div className="text-[10px] text-slate-400 mt-0.5">
                            {ev.predictionAvailable
                              ? ev.timeOfClosestApproach > 0
                                ? `Linear TCA: ${ev.timeOfClosestApproach.toFixed(0)} s`
                                : "No future linear TCA"
                              : "TCA unavailable"}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
        </>
        )}
        <div className="mt-4">
          <AbbreviationsList compact />
        </div>
      </div>
    </div>
  );
}
