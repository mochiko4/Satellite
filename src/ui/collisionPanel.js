"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  Zap,
  ShieldAlert,
  Activity,
  CheckCircle2,
  XCircle,
  Download,
  BarChart3,
  X,
  Crosshair,
} from "lucide-react";
import { COLLISION_CONFIG } from "../collision/config.js";
import { runSequentialCollisionDetection } from "../collision/sequential.js";
import { ParallelCollisionEngine } from "../collision/parallel.js";
import { compareCollisionResults } from "../collision/verify.js";
import {
  runBenchmarkSuite,
  exportBenchmarkCsv,
  renderBenchmarkChartPng
} from "../collision/benchmark.js";

/**
 * Collisions & HPC Benchmark Panel
 * Side panel on desktop, bottom sheet on mobile.
 */
export default function CollisionPanel({
  positionsRef,
  velocitiesRef,
  totalObjects = 1000,
  tles = [],
  selectedPair = null,
  onSelectPair = () => {},
  onSelectEvent = () => {},
  isOpen = true,
  onClose = () => {}
}) {
  const [activeTab, setActiveTab] = useState("detection"); // 'detection' | 'benchmark'
  const [mode, setMode] = useState("parallel");
  const [workerCount, setWorkerCount] = useState(() =>
    typeof navigator !== "undefined" ? Math.min(4, navigator.hardwareConcurrency || 4) : 4
  );
  const [isRunning, setIsRunning] = useState(false);

  // Auto re-check state
  const [autoRecheck, setAutoRecheck] = useState(false);
  const [recheckIntervalSec, setRecheckIntervalSec] = useState(5);

  // Live detection metrics
  const [lastRunStats, setLastRunStats] = useState(null);
  const [events, setEvents] = useState([]);
  const [focusedEvent, setFocusedEvent] = useState(null);
  const [parityStatus, setParityStatus] = useState(null); // { matches: boolean, message: string }

  // Benchmark Tab States
  const [benchObjectCount, setBenchObjectCount] = useState(10000);
  const benchWorkers = [1, 2, 4, 8];
  const [isBenchmarking, setIsBenchmarking] = useState(false);
  const [benchmarkProgress, setBenchmarkProgress] = useState(null);
  const [benchmarkResults, setBenchmarkResults] = useState(null);
  const [chartPngUrl, setChartPngUrl] = useState(null);

  const parallelEngineRef = useRef(null);
  const hiddenCanvasRef = useRef(null);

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
    if (!pos || pos.length < 3) return;

    setIsRunning(true);
    const vel = velocitiesRef?.current || null;
    const n = Math.min(totalObjects, Math.floor(pos.length / 3));

    try {
      let runResult;

      if (mode === "sequential") {
        runResult = runSequentialCollisionDetection(pos, vel, n, COLLISION_CONFIG.maxDistanceThresholdKm);
        setParityStatus({ matches: true, message: "Baseline sequential execution" });
      } else {
        // Parallel mode execution
        runResult = await parallelEngineRef.current.run(pos, vel, n, COLLISION_CONFIG.maxDistanceThresholdKm);

        // Verification against sequential baseline
        const seqResult = runSequentialCollisionDetection(pos, vel, n, COLLISION_CONFIG.maxDistanceThresholdKm);
        const parity = compareCollisionResults(seqResult.events, runResult.events);
        setParityStatus(parity);
      }

      setEvents(runResult.events);
      setLastRunStats({
        timeMs: runResult.executionTimeMs,
        pairsChecked: runResult.candidatePairsCount,
        collisionsFound: runResult.events.length,
        objectsScanned: n,
        mode: runResult.mode,
        workers: mode === "parallel" ? workerCount : 1,
        timestamp: new Date().toLocaleTimeString()
      });

      // Highlight first collision if any
      if (runResult.events.length > 0) {
        const top = runResult.events[0];
        onSelectPair([top.objectA, top.objectB]);
        setFocusedEvent(top);
      }
    } catch (err) {
      console.error("Collision detection run error:", err);
    } finally {
      setIsRunning(false);
    }
  }, [positionsRef, velocitiesRef, totalObjects, mode, workerCount, onSelectPair]);

  // Auto Re-check timer
  useEffect(() => {
    if (!autoRecheck) return;
    const timer = setInterval(() => {
      if (!isRunning && !isBenchmarking) {
        handleRunDetection();
      }
    }, recheckIntervalSec * 1000);
    return () => clearInterval(timer);
  }, [autoRecheck, recheckIntervalSec, isRunning, isBenchmarking, handleRunDetection]);

  // Run HPC Benchmark Suite
  const handleStartBenchmark = async () => {
    setIsBenchmarking(true);
    setBenchmarkProgress({ progress: 0.05, message: "Initializing HPC environment..." });

    try {
      const pos = positionsRef?.current || null;
      const vel = velocitiesRef?.current || null;

      const results = await runBenchmarkSuite({
        positions: pos,
        velocities: vel,
        objectCount: benchObjectCount,
        workerCounts: benchWorkers,
        warmupRuns: 1,
        measuredRuns: 3,
        thresholdKm: COLLISION_CONFIG.maxDistanceThresholdKm,
        onProgress: (p) => setBenchmarkProgress(p)
      });

      setBenchmarkResults(results);

      // Render chart to PNG
      const png = renderBenchmarkChartPng(results.resultsTable, results.objectCount, hiddenCanvasRef.current);
      setChartPngUrl(png);
    } catch (err) {
      console.error("Benchmark error:", err);
    } finally {
      setIsBenchmarking(false);
      setBenchmarkProgress(null);
    }
  };

  // Download CSV
  const handleDownloadCsv = () => {
    if (!benchmarkResults) return;
    const csvData = exportBenchmarkCsv(benchmarkResults.resultsTable, benchmarkResults.objectCount);
    const blob = new Blob([csvData], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.setAttribute("download", `collision_benchmark_N${benchmarkResults.objectCount}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Download PNG Chart
  const handleDownloadPng = () => {
    if (!chartPngUrl) return;
    const link = document.createElement("a");
    link.href = chartPngUrl;
    link.setAttribute("download", `hpc_benchmark_chart_N${benchmarkResults?.objectCount || benchObjectCount}.png`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const getObjectName = (idx) => {
    if (tles && tles[idx] && tles[idx].name) {
      return tles[idx].name;
    }
    return `OBJ-${idx.toString().padStart(4, "0")}`;
  };

  if (!isOpen) return null;

  return (
    <div
      style={{
        backgroundColor: "var(--panel-bg)",
        borderColor: "var(--panel-border)",
        boxShadow: "0 0 35px var(--glow)"
      }}
      className="collision-engine-panel fixed inset-x-0 bottom-0 z-40 max-h-[85vh] overflow-hidden rounded-t-2xl border backdrop-blur-xl md:inset-y-16 md:right-0 md:left-auto md:w-[480px] md:max-h-none md:rounded-l-2xl md:rounded-tr-none themed-transition flex flex-col font-sans"
    >
      {/* Hidden canvas for offscreen PNG generation */}
      <canvas ref={hiddenCanvasRef} className="hidden" />

      {/* Panel Header */}
      <div
        style={{ borderColor: "var(--panel-border)" }}
        className="flex items-center justify-between border-b px-4 py-3 shrink-0"
      >
        <div className="flex items-center gap-2.5">
          <div
            style={{ backgroundColor: "var(--accent-soft)", borderColor: "var(--accent)" }}
            className="flex h-7 w-7 items-center justify-center rounded-lg border"
          >
            <ShieldAlert style={{ color: "var(--accent)" }} className="h-4 w-4" />
          </div>
          <div>
            <h2 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-100 flex items-center gap-2">
              <span>Browser collision engine</span>
              <span
                style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent)" }}
                className="rounded px-1.5 py-0.2 text-[9px] font-mono uppercase"
              >
                JS workers
              </span>
            </h2>
            <p style={{ color: "var(--text-dim)" }} className="text-[10px] font-mono">
              Broad + Narrow Phase Astrodynamics
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={onClose}
            aria-label="Close collision panel"
            className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Tab Switcher */}
      <div
        style={{ borderColor: "var(--panel-border)", backgroundColor: "var(--bg)" }}
        className="flex border-b p-1 shrink-0 gap-1 text-xs font-mono font-medium"
      >
        <button
          onClick={() => setActiveTab("detection")}
          style={{
            backgroundColor: activeTab === "detection" ? "var(--accent)" : "transparent",
            color: activeTab === "detection" ? "var(--bg)" : "var(--text-dim)"
          }}
          className="flex-1 rounded-md py-1.5 text-center font-bold tracking-wider transition-all cursor-pointer"
        >
          LIVE DETECTION
        </button>

        <button
          onClick={() => setActiveTab("benchmark")}
          style={{
            backgroundColor: activeTab === "benchmark" ? "var(--accent)" : "transparent",
            color: activeTab === "benchmark" ? "var(--bg)" : "var(--text-dim)"
          }}
          className="flex-1 rounded-md py-1.5 text-center font-bold tracking-wider transition-all cursor-pointer flex items-center justify-center gap-1.5"
        >
          <BarChart3 className="h-3.5 w-3.5" />
          <span>BROWSER BENCHMARK</span>
        </button>
      </div>

      {/* Main Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {activeTab === "detection" ? (
          <>
            {/* Mode Selector & Execution Trigger */}
            <div
              style={{ backgroundColor: "var(--bg)", borderColor: "var(--panel-border)" }}
              className="rounded-xl border p-3 space-y-3"
            >
              <div className="flex items-center justify-between">
                <span className="font-mono text-[11px] font-bold text-slate-300 uppercase tracking-wider">
                  Execution Pipeline
                </span>

                {/* Parity Badge */}
                {parityStatus && (
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-mono font-semibold border ${
                      parityStatus.matches
                        ? "bg-emerald-950/80 text-emerald-400 border-emerald-500/40"
                        : "bg-rose-950/80 text-rose-400 border-rose-500/40"
                    }`}
                  >
                    {parityStatus.matches ? (
                      <>
                        <CheckCircle2 className="h-3 w-3" />
                        <span>RESULTS MATCH</span>
                      </>
                    ) : (
                      <>
                        <XCircle className="h-3 w-3" />
                        <span>MISMATCH DETECTED</span>
                      </>
                    )}
                  </span>
                )}
              </div>

              {/* Mode Buttons */}
              <div className="grid grid-cols-2 gap-2 text-xs font-mono">
                <button
                  onClick={() => setMode("sequential")}
                  style={{
                    backgroundColor: mode === "sequential" ? "var(--accent)" : "var(--panel-bg)",
                    color: mode === "sequential" ? "var(--bg)" : "var(--text-dim)",
                    borderColor: mode === "sequential" ? "var(--accent)" : "var(--panel-border)"
                  }}
                  className="rounded-lg border py-2 font-bold transition-all cursor-pointer text-center"
                >
                  SEQUENTIAL (1T)
                </button>

                <button
                  onClick={() => setMode("parallel")}
                  style={{
                    backgroundColor: mode === "parallel" ? "var(--accent)" : "var(--panel-bg)",
                    color: mode === "parallel" ? "var(--bg)" : "var(--text-dim)",
                    borderColor: mode === "parallel" ? "var(--accent)" : "var(--panel-border)"
                  }}
                  className="rounded-lg border py-2 font-bold transition-all cursor-pointer text-center"
                >
                  PARALLEL ({workerCount}T)
                </button>
              </div>

              {/* Worker Count (if parallel) */}
              {mode === "parallel" && (
                <div className="space-y-1.5 pt-1">
                  <div className="flex justify-between text-[11px] font-mono text-slate-400">
                    <span>Active Workers:</span>
                    <span style={{ color: "var(--accent)" }} className="font-bold">
                      {workerCount} Threads
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-1.5 text-xs font-mono">
                    {[1, 2, 4, 8].map((w) => (
                      <button
                        key={w}
                        onClick={() => setWorkerCount(w)}
                        style={{
                          backgroundColor: workerCount === w ? "var(--accent)" : "var(--panel-bg)",
                          color: workerCount === w ? "var(--bg)" : "var(--text-dim)",
                          borderColor: workerCount === w ? "var(--accent)" : "var(--panel-border)"
                        }}
                        className="rounded py-1.5 border font-semibold transition-all cursor-pointer"
                      >
                        {w}T
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Auto Re-check Controls */}
              <div className="flex items-center justify-between pt-1 border-t border-slate-800 text-[11px] font-mono">
                <label className="flex items-center gap-2 cursor-pointer text-slate-300">
                  <input
                    type="checkbox"
                    checked={autoRecheck}
                    onChange={(e) => setAutoRecheck(e.target.checked)}
                    className="rounded border-slate-700 bg-slate-900 text-cyan-500 focus:ring-0 cursor-pointer"
                  />
                  <span>Auto Re-check every</span>
                </label>
                <div className="flex items-center gap-1">
                  {[3, 5, 10].map((s) => (
                    <button
                      key={s}
                      onClick={() => setRecheckIntervalSec(s)}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                        recheckIntervalSec === s
                          ? "bg-slate-700 text-cyan-300 border-cyan-500/40"
                          : "bg-slate-900 text-slate-500 border-slate-800"
                      }`}
                    >
                      {s}s
                    </button>
                  ))}
                </div>
              </div>

              {/* Run Trigger Button */}
              <button
                onClick={handleRunDetection}
                disabled={isRunning}
                style={{
                  backgroundColor: "var(--accent-soft)",
                  borderColor: "var(--accent)",
                  color: "var(--accent)"
                }}
                className="w-full rounded-xl border py-2.5 font-mono text-xs font-bold uppercase tracking-wider flex items-center justify-center gap-2 hover:brightness-125 transition-all cursor-pointer disabled:opacity-50"
              >
                <Zap className={`h-4 w-4 ${isRunning ? "animate-spin" : ""}`} />
                <span>{isRunning ? "SCREENING IN FLIGHT..." : `RUN ${mode.toUpperCase()} DETECTION`}</span>
              </button>
            </div>

            {/* Live Counters Banner */}
            {lastRunStats && (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 font-mono text-[11px]">
                <div
                  style={{ backgroundColor: "var(--bg)", borderColor: "var(--panel-border)" }}
                  className="rounded-lg border p-2 text-center"
                >
                  <div style={{ color: "var(--text-dim)" }} className="text-[10px] uppercase">
                    Objects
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
                    Pairs Checked
                  </div>
                  <div style={{ color: "var(--accent)" }} className="font-bold text-sm">
                    {lastRunStats.pairsChecked.toLocaleString()}
                  </div>
                </div>

                <div
                  style={{ backgroundColor: "var(--bg)", borderColor: "var(--panel-border)" }}
                  className="rounded-lg border p-2 text-center"
                >
                  <div style={{ color: "var(--text-dim)" }} className="text-[10px] uppercase">
                    Collisions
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
                    Latency
                  </div>
                  <div className="text-emerald-400 font-bold text-sm">
                    {lastRunStats.timeMs.toFixed(1)} ms
                  </div>
                </div>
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
                    <span className="font-bold text-slate-100">CONJUNCTION TELEMETRY</span>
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
                    <span className="text-slate-400">Target A: </span>
                    <span className="text-cyan-300 font-bold">{getObjectName(focusedEvent.objectA)}</span>
                  </div>
                  <div>
                    <span className="text-slate-400">Target B: </span>
                    <span className="text-rose-300 font-bold">{getObjectName(focusedEvent.objectB)}</span>
                  </div>
                  <div>
                    <span className="text-slate-400">Separation: </span>
                    <span className="text-slate-100 font-bold">{focusedEvent.distance.toFixed(3)} km</span>
                  </div>
                  <div>
                    <span className="text-slate-400">Rel Speed: </span>
                    <span className="text-slate-100 font-bold">{focusedEvent.relativeSpeed.toFixed(2)} km/s</span>
                  </div>
                  <div>
                    <span className="text-slate-400">TCA Time: </span>
                    <span className="text-slate-100 font-bold">{focusedEvent.timeOfClosestApproach.toFixed(1)} s</span>
                  </div>
                  <div>
                    <span className="text-slate-400">Miss Dist: </span>
                    <span className="text-slate-100 font-bold">{focusedEvent.closestApproachDistance.toFixed(3)} km</span>
                  </div>
                </div>
              </div>
            )}

            {/* Collision Event List */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs font-mono text-slate-400">
                <span>DETECTED ENCOUNTERS ({events.length})</span>
                <span className="text-[10px]">Click row to focus 3D camera</span>
              </div>

              {events.length === 0 ? (
                <div
                  style={{ backgroundColor: "var(--bg)", borderColor: "var(--panel-border)" }}
                  className="rounded-xl border p-6 text-center font-mono text-xs text-slate-400"
                >
                  <Activity className="h-6 w-6 mx-auto text-slate-600 mb-2" />
                  <span>No active conjunctions detected under {COLLISION_CONFIG.maxDistanceThresholdKm} km threshold.</span>
                </div>
              ) : (
                <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
                  {events.map((ev, idx) => {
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
                              {getObjectName(ev.objectA)} ↔ {getObjectName(ev.objectB)}
                            </div>
                            <div className="text-[10px] text-slate-400">
                              Dist: {ev.distance.toFixed(2)} km · Vrel: {ev.relativeSpeed.toFixed(1)} km/s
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
                            TCA: {ev.timeOfClosestApproach.toFixed(0)}s
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        ) : (
          /* ── BENCHMARK TAB ── */
          <div className="space-y-4 font-mono text-xs">
            {/* Benchmark Setup Form */}
            <div
              style={{ backgroundColor: "var(--bg)", borderColor: "var(--panel-border)" }}
              className="rounded-xl border p-3 space-y-3"
            >
              <div className="font-bold text-slate-200 text-xs uppercase tracking-wider flex items-center gap-2">
                <BarChart3 className="h-4 w-4 text-cyan-400" />
                <span>HPC Scaling Parameters</span>
              </div>

              {/* Object Count Slider (1,000 to 100,000) */}
              <div className="space-y-1.5">
                <div className="flex justify-between text-[11px]">
                  <span className="text-slate-400">Population Size (N):</span>
                  <span style={{ color: "var(--accent)" }} className="font-bold">
                    {benchObjectCount.toLocaleString()} Objects
                  </span>
                </div>
                <input
                  type="range"
                  min={1000}
                  max={100000}
                  step={1000}
                  value={benchObjectCount}
                  onChange={(e) => setBenchObjectCount(Number(e.target.value))}
                  className="w-full accent-cyan-500 cursor-pointer"
                />
                <div className="flex justify-between text-[10px] text-slate-500">
                  <button onClick={() => setBenchObjectCount(1000)} className="hover:text-cyan-400">1k</button>
                  <button onClick={() => setBenchObjectCount(10000)} className="hover:text-cyan-400">10k</button>
                  <button onClick={() => setBenchObjectCount(25000)} className="hover:text-cyan-400">25k</button>
                  <button onClick={() => setBenchObjectCount(50000)} className="hover:text-cyan-400">50k</button>
                  <button onClick={() => setBenchObjectCount(100000)} className="hover:text-cyan-400">100k</button>
                </div>
              </div>

              {/* Workers Configurations */}
              <div className="space-y-1.5">
                <span className="text-slate-400 text-[11px]">Worker Topologies:</span>
                <div className="grid grid-cols-4 gap-1.5 text-xs">
                  {[1, 2, 4, 8].map((w) => (
                    <div
                      key={w}
                      className="rounded py-1.5 border border-slate-700 bg-slate-900/80 text-center font-semibold text-cyan-300 text-[11px]"
                    >
                      {w} Worker{w > 1 ? "s" : ""}
                    </div>
                  ))}
                </div>
              </div>

              {/* Run Benchmark Button */}
              <button
                onClick={handleStartBenchmark}
                disabled={isBenchmarking}
                style={{
                  backgroundColor: "var(--accent-soft)",
                  borderColor: "var(--accent)",
                  color: "var(--accent)"
                }}
                className="w-full rounded-xl border py-2.5 font-bold uppercase tracking-wider flex items-center justify-center gap-2 hover:brightness-125 transition-all cursor-pointer disabled:opacity-50"
              >
                <Zap className={`h-4 w-4 ${isBenchmarking ? "animate-spin" : ""}`} />
                <span>{isBenchmarking ? "RUNNING BROWSER BENCHMARK..." : "RUN BROWSER BENCHMARK"}</span>
              </button>

              {/* Progress Indicator */}
              {benchmarkProgress && (
                <div className="space-y-1 text-[11px]">
                  <div className="flex justify-between text-slate-400">
                    <span>{benchmarkProgress.message}</span>
                    <span>{Math.round(benchmarkProgress.progress * 100)}%</span>
                  </div>
                  <div className="w-full bg-slate-800 rounded-full h-1.5 overflow-hidden">
                    <div
                      className="bg-cyan-500 h-1.5 rounded-full transition-all duration-300"
                      style={{ width: `${Math.round(benchmarkProgress.progress * 100)}%` }}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Results Table & Charts */}
            {benchmarkResults && (
              <div className="space-y-3">
                {/* Benchmark Table */}
                <div
                  style={{ backgroundColor: "var(--bg)", borderColor: "var(--panel-border)" }}
                  className="rounded-xl border overflow-hidden"
                >
                  <div className="border-b border-slate-800 px-3 py-2 font-bold text-slate-200 text-[11px] uppercase flex justify-between items-center">
                    <span>HPC Execution Comparison</span>
                    <span className="text-cyan-400 text-[10px]">N = {benchmarkResults.objectCount.toLocaleString()}</span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-[11px]">
                      <thead>
                        <tr className="border-b border-slate-800 text-slate-400 uppercase text-[9px]">
                          <th className="p-2">Workers</th>
                          <th className="p-2">Time (ms)</th>
                          <th className="p-2">Speedup</th>
                          <th className="p-2">Efficiency</th>
                          <th className="p-2">Parity</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60">
                        {benchmarkResults.resultsTable.map((row) => (
                          <tr key={row.workers} className="hover:bg-slate-900/40">
                            <td className="p-2 font-bold text-slate-200">{row.workers}T</td>
                            <td className="p-2 font-bold text-cyan-300">{row.timeMs.toFixed(1)} ms</td>
                            <td className="p-2 font-bold text-emerald-400">{row.speedup.toFixed(2)}x</td>
                            <td className="p-2 text-slate-300">{(row.efficiency * 100).toFixed(0)}%</td>
                            <td className="p-2">
                              {row.matchesBaseline ? (
                                <span className="text-emerald-400 font-bold">✓ 100%</span>
                              ) : (
                                <span className="text-rose-400 font-bold">FAIL</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Plain-Language HPC Note */}
                <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 text-[11px] text-slate-300 leading-relaxed">
                  <div className="font-bold text-cyan-400 mb-1 flex items-center gap-1.5">
                    <Activity className="h-3.5 w-3.5" />
                    <span>HPC SCALING ANALYSIS</span>
                  </div>
                  <p>{benchmarkResults.analysisNote}</p>
                </div>

                {/* Rendered Chart Visual */}
                {chartPngUrl && (
                  <div
                    style={{ backgroundColor: "var(--bg)", borderColor: "var(--panel-border)" }}
                    className="rounded-xl border p-2 space-y-2"
                  >
                    <div className="flex justify-between items-center px-1 text-[11px] text-slate-400">
                      <span>PERFORMANCE VISUALIZATION</span>
                      <span className="text-[10px] text-cyan-400">Time &amp; Speedup vs Ideal</span>
                    </div>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={chartPngUrl}
                      alt="HPC Scaling Chart"
                      className="w-full rounded-lg border border-slate-800"
                    />
                  </div>
                )}

                {/* Export Actions */}
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <button
                    onClick={handleDownloadCsv}
                    className="rounded-lg border border-slate-700 bg-slate-900/80 py-2 font-mono text-xs text-slate-200 font-bold flex items-center justify-center gap-1.5 hover:border-cyan-500/50 hover:text-cyan-300 transition-all cursor-pointer"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>EXPORT CSV</span>
                  </button>

                  <button
                    onClick={handleDownloadPng}
                    disabled={!chartPngUrl}
                    className="rounded-lg border border-slate-700 bg-slate-900/80 py-2 font-mono text-xs text-slate-200 font-bold flex items-center justify-center gap-1.5 hover:border-cyan-500/50 hover:text-cyan-300 transition-all cursor-pointer disabled:opacity-50"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>EXPORT PNG</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
