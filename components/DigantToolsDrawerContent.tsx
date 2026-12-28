"use client";

import { formatIST } from "@/lib/formatTime";


import React, { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  Bell,
  Download,
  FileJson,
  FileText,
  Flame,
  Handshake,
  History,
  Radar,
  RefreshCw,
  Route,
  ShieldAlert,
  Upload,
} from "lucide-react";
import { formatProbability } from "@/lib/catalogFilters";
import type { Tle } from "@/lib/types";

export interface OureToolsProps {
  mode: "pair" | "ops";
  tles: Tle[];
  primaryNoradId: string;
  secondaryNoradId: string;
  onChangePrimary: (id: string) => void;
  onChangeSecondary: (id: string) => void;
  onEscapeTrajectory: (traj: number[][] | null) => void;
  onDebrisCloud: (pts: number[][] | null) => void;
  onWarningLevel: (level: string | null) => void;
  onFocusNoradPair: (pId: string, sId: string) => void;
}

interface PairAnalysisResult {
  primary_id: string;
  secondary_id: string;
  primary_name?: string;
  secondary_name?: string;
  tca: string;
  pc: number;
  max_pc: number;
  warning_level: string;
  miss_distance_km: number;
  rel_velocity_km_s: number;
  b_plane_sigma_x_km?: number;
  b_plane_sigma_z_km?: number;
  data_is_stale?: boolean;
  data_timestamp?: string | null;
  method?: string;
}

interface AvoidResult {
  dv_km_s: number[];
  dv_mag_cm_s: number;
  burn_epoch: string;
  tca: string;
  nominal_miss_km: number;
  final_pc: number;
  fuel_cost_kg: number;
  station_keeping_ok: boolean;
  escape_trajectory: number[][];
}

interface SensorResult {
  pc_before: number;
  pc_after: number;
  warning_level_before: string;
  warning_level_after: string;
  trace_before_km2: number;
  trace_after_km2: number;
  sigma_x_before_km: number;
  sigma_x_after_km: number;
}

interface ShatterResult {
  tca: string;
  rel_velocity_km_s: number;
  impact_energy_mj: number;
  fragments_count: number;
  propagate_hours: number;
  max_dispersion_km: number;
  fragment_positions_eci_km: number[][];
}

async function readApiError(res: Response): Promise<string> {
  try {
    const data = await res.json();
    if (data && typeof data.detail === "string") return data.detail;
  } catch {
    // ignore parse failure
  }
  return `Request failed (${res.status})`;
}

export default function DigantToolsDrawerContent({
  mode,
  tles,
  primaryNoradId,
  secondaryNoradId,
  onChangePrimary,
  onChangeSecondary,
  onEscapeTrajectory,
  onDebrisCloud,
  onWarningLevel,
  onFocusNoradPair,
}: OureToolsProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [analysis, setAnalysis] = useState<PairAnalysisResult | null>(null);
  const [avoid, setAvoid] = useState<AvoidResult | null>(null);
  const [sensor, setSensor] = useState<SensorResult | null>(null);
  const [shatter, setShatter] = useState<ShatterResult | null>(null);
  const [historyItems, setHistoryItems] = useState<Array<Record<string, unknown>>>([]);

  const [burnHours, setBurnHours] = useState(12);
  const [sensorNoiseM, setSensorNoiseM] = useState(10);
  const [fragments, setFragments] = useState(250);

  // Ops tab states
  const [cdmResult, setCdmResult] = useState<PairAnalysisResult | null>(null);
  const [fleetSecIds, setFleetSecIds] = useState("");
  const [jobId, setJobId] = useState<string | null>(null);
  const [jobState, setJobState] = useState<Record<string, unknown> | null>(null);
  const [watchlist, setWatchlist] = useState<Array<Record<string, unknown>>>([]);
  const [alerts, setAlerts] = useState<Array<Record<string, unknown>>>([]);
  const [watchSatId, setWatchSatId] = useState("25544");
  const [negFuel, setNegFuel] = useState(20);
  const [negPc, setNegPc] = useState(0.0002);
  const [negCanManeuver, setNegCanManeuver] = useState(true);
  const [negDecision, setNegDecision] = useState<{ decision: string; reason: string } | null>(null);

  const runPairAnalysis = async () => {
    if (!primaryNoradId || !secondaryNoradId) {
      setError("Select both a primary and secondary NORAD ID first.");
      return;
    }
    setBusy("analyze");
    setError("");
    try {
      const res = await fetch("/api/digant/analyze/pair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          primary_id: primaryNoradId,
          secondary_id: secondaryNoradId,
          look_ahead_hours: 72,
        }),
      });
      if (!res.ok) throw new Error(await readApiError(res));
      const data: PairAnalysisResult = await res.json();
      setAnalysis(data);
      onWarningLevel(data.warning_level);
      onFocusNoradPair(primaryNoradId, secondaryNoradId);
    } catch (e) {
      setAnalysis(null);
      setError(e instanceof Error ? e.message : "Collision analysis failed.");
    } finally {
      setBusy(null);
    }
  };

  const runAvoid = async () => {
    if (!primaryNoradId || !secondaryNoradId) return;
    setBusy("avoid");
    setError("");
    try {
      const res = await fetch("/api/digant/simulate/avoid", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          primary_id: primaryNoradId,
          secondary_id: secondaryNoradId,
          burn_time_before_tca_hours: burnHours,
        }),
      });
      if (!res.ok) throw new Error(await readApiError(res));
      const data: AvoidResult = await res.json();
      setAvoid(data);
      onEscapeTrajectory(data.escape_trajectory);
      onFocusNoradPair(primaryNoradId, secondaryNoradId);
    } catch (e) {
      setAvoid(null);
      onEscapeTrajectory(null);
      setError(e instanceof Error ? e.message : "Avoidance optimization failed.");
    } finally {
      setBusy(null);
    }
  };

  const runSensor = async () => {
    if (!primaryNoradId || !secondaryNoradId) return;
    setBusy("sensor");
    setError("");
    try {
      const res = await fetch("/api/digant/simulate/sensor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          primary_id: primaryNoradId,
          secondary_id: secondaryNoradId,
          sensor_noise_m: sensorNoiseM,
        }),
      });
      if (!res.ok) throw new Error(await readApiError(res));
      setSensor(await res.json());
    } catch (e) {
      setSensor(null);
      setError(e instanceof Error ? e.message : "Sensor update simulation failed.");
    } finally {
      setBusy(null);
    }
  };

  const runShatter = async () => {
    if (!primaryNoradId || !secondaryNoradId) return;
    setBusy("shatter");
    setError("");
    try {
      const res = await fetch("/api/digant/simulate/shatter", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          primary_id: primaryNoradId,
          secondary_id: secondaryNoradId,
          fragments,
          propagate_hours: 2,
        }),
      });
      if (!res.ok) throw new Error(await readApiError(res));
      const data: ShatterResult = await res.json();
      setShatter(data);
      onDebrisCloud(data.fragment_positions_eci_km);
      onFocusNoradPair(primaryNoradId, secondaryNoradId);
    } catch (e) {
      setShatter(null);
      onDebrisCloud(null);
      setError(e instanceof Error ? e.message : "Breakup simulation failed.");
    } finally {
      setBusy(null);
    }
  };

  const loadHistory = async () => {
    setBusy("history");
    setError("");
    try {
      const qs =
        primaryNoradId && secondaryNoradId
          ? `?primary_id=${encodeURIComponent(primaryNoradId)}&secondary_id=${encodeURIComponent(secondaryNoradId)}`
          : "";
      const res = await fetch(`/api/digant/history${qs}`);
      if (!res.ok) throw new Error(await readApiError(res));
      const data = await res.json();
      setHistoryItems(data.items ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load history.");
    } finally {
      setBusy(null);
    }
  };

  const downloadBinary = async (
    endpoint: string,
    body: Record<string, unknown>,
    filename: string
  ) => {
    setBusy(filename);
    setError("");
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(await readApiError(res));
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Download failed.");
    } finally {
      setBusy(null);
    }
  };

  const uploadCdm = async (file: File) => {
    setBusy("cdm");
    setError("");
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/digant/analyze/cdm", { method: "POST", body: fd });
      if (!res.ok) throw new Error(await readApiError(res));
      setCdmResult(await res.json());
    } catch (e) {
      setCdmResult(null);
      setError(e instanceof Error ? e.message : "CDM upload failed.");
    } finally {
      setBusy(null);
    }
  };

  const submitFleetJob = async () => {
    const ids = fleetSecIds
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!primaryNoradId || ids.length === 0) {
      setError("Enter a primary NORAD ID and one or more secondary NORAD IDs.");
      return;
    }
    setBusy("fleet");
    setError("");
    try {
      const res = await fetch("/api/digant/tasks/screen", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ primary_id: primaryNoradId, secondary_ids: ids }),
      });
      if (!res.ok) throw new Error(await readApiError(res));
      const data = await res.json();
      setJobId(data.task_id);
      setJobState({ state: "PENDING", task_id: data.task_id });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not submit screening job.");
    } finally {
      setBusy(null);
    }
  };

  const pollJob = useCallback(async (id: string) => {
    try {
      const res = await fetch(`/api/digant/tasks/${encodeURIComponent(id)}`);
      if (!res.ok) return;
      const data = await res.json();
      setJobState(data);
    } catch {
      // silent transient poll failure
    }
  }, []);

  useEffect(() => {
    if (!jobId) return;
    const stateStr = String(jobState?.state ?? "");
    if (stateStr === "SUCCESS" || stateStr === "FAILURE") return;
    const timer = window.setInterval(() => {
      pollJob(jobId);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [jobId, jobState?.state, pollJob]);

  const loadWatchlistAndAlerts = useCallback(async () => {
    setBusy("watch");
    setError("");
    try {
      const [wRes, aRes] = await Promise.all([
        fetch("/api/digant/watchlist"),
        fetch("/api/digant/alerts"),
      ]);
      if (wRes.ok) setWatchlist((await wRes.json()).items ?? []);
      if (aRes.ok) setAlerts((await aRes.json()).items ?? []);
      if (!wRes.ok && !aRes.ok) throw new Error(await readApiError(wRes));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load watchlist/alerts.");
    } finally {
      setBusy(null);
    }
  }, []);

  const addWatchSat = async () => {
    if (!watchSatId.trim()) return;
    setError("");
    try {
      const res = await fetch("/api/digant/watchlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sat_id: watchSatId.trim(), pc_threshold: 1e-4 }),
      });
      if (!res.ok) throw new Error(await readApiError(res));
      setWatchlist((await res.json()).items ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not add satellite to watchlist.");
    }
  };

  const runNegotiate = async () => {
    if (!primaryNoradId || !secondaryNoradId) {
      setError("Select primary and secondary NORAD IDs first.");
      return;
    }
    setBusy("negotiate");
    setError("");
    try {
      const res = await fetch("/api/digant/negotiate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          our_sat_id: primaryNoradId,
          their_sat_id: secondaryNoradId,
          tca: analysis?.tca ?? new Date(Date.now() + 3600_000).toISOString(),
          pc: negPc,
          their_fuel_mass_kg: negFuel,
          their_maneuver_capability: negCanManeuver,
        }),
      });
      if (!res.ok) throw new Error(await readApiError(res));
      setNegDecision(await res.json());
    } catch (e) {
      setNegDecision(null);
      setError(e instanceof Error ? e.message : "Negotiation request failed.");
    } finally {
      setBusy(null);
    }
  };

  const warningColor = (level: string) =>
    level === "RED"
      ? "border-rose-500/40 bg-rose-950/70 text-rose-300"
      : level === "YELLOW" || level === "DILUTION_WARNING"
        ? "border-amber-500/40 bg-amber-950/70 text-amber-300"
        : "border-emerald-500/40 bg-emerald-950/70 text-emerald-300";

  return (
    <div className="space-y-4">
      {error && (
        <div
          className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-950/60 px-3 py-2.5 text-xs text-rose-200"
          role="alert"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Primary / Secondary NORAD selector shared across both tabs */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Target pair (NORAD IDs)
          </span>
          <span className="font-mono text-[10px] text-slate-500">
            {tles.length.toLocaleString()} loaded
          </span>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1 text-[11px] text-sky-300">
            Primary
            <input
              list="digant-sat-options"
              value={primaryNoradId}
              onChange={(e) => onChangePrimary(e.target.value)}
              placeholder="e.g. 25544"
              className="w-full rounded-lg border border-slate-800 bg-slate-950/90 px-2.5 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-sky-400/60"
            />
          </label>
          <label className="space-y-1 text-[11px] text-amber-300">
            Secondary
            <input
              list="digant-sat-options"
              value={secondaryNoradId}
              onChange={(e) => onChangeSecondary(e.target.value)}
              placeholder="e.g. 00694"
              className="w-full rounded-lg border border-slate-800 bg-slate-950/90 px-2.5 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-amber-400/60"
            />
          </label>
        </div>
        <datalist id="digant-sat-options">
          {tles.slice(0, 400).map((t) => (
            <option key={t.noradId} value={t.noradId}>
              {t.name}
            </option>
          ))}
        </datalist>
      </div>

      {mode === "pair" && (
        <>
          {/* D. Collision Analysis */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-200">
                <ShieldAlert className="h-3.5 w-3.5 text-teal-300" />
                Pair collision analysis (72h)
              </span>
              {analysis && (
                <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${warningColor(analysis.warning_level)}`}>
                  {analysis.warning_level}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={runPairAnalysis}
              disabled={busy !== null}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#1e5f8a] to-[#2a9d8f] py-2 text-xs font-bold text-white hover:brightness-110 disabled:opacity-50"
            >
              {busy === "analyze" ? "Computing Foster 2D Pc…" : "Analyze collision risk"}
            </button>

            {analysis && (
              <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/80 p-3 font-mono text-[11px]">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <div className="text-[10px] text-slate-400">Pc (Foster)</div>
                    <div className="font-bold text-white">{analysis.pc.toExponential(2)}</div>
                    <div className="text-[9px] text-slate-500">{formatProbability(analysis.pc)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-400">Miss distance</div>
                    <div className="font-bold text-white">{analysis.miss_distance_km.toFixed(3)} km</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-400">Rel. speed</div>
                    <div className="font-bold text-white">{analysis.rel_velocity_km_s.toFixed(2)} km/s</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-400">TCA (IST)</div>
                    <div className="text-[10px] text-slate-200">{formatIST(analysis.tca)}</div>
                  </div>
                </div>
                {analysis.data_is_stale && (
                  <p className="text-[10px] text-amber-300">
                    Using cached real TLE data from {analysis.data_timestamp ?? "unknown date"}.
                  </p>
                )}
              </div>
            )}

            {/* Report / Export buttons */}
            <div className="grid grid-cols-3 gap-1.5 pt-1">
              <button
                type="button"
                disabled={busy !== null || !primaryNoradId || !secondaryNoradId}
                onClick={() =>
                  downloadBinary(
                    "/api/digant/report/pdf",
                    { primary_id: primaryNoradId, secondary_id: secondaryNoradId },
                    `digant-report-${primaryNoradId}-${secondaryNoradId}.pdf`
                  )
                }
                className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-700 bg-slate-950/70 px-2 py-1.5 text-[10px] font-semibold text-slate-200 hover:border-teal-400/50 disabled:opacity-40"
              >
                <FileText className="h-3 w-3" /> PDF
              </button>
              <button
                type="button"
                disabled={busy !== null || !primaryNoradId || !secondaryNoradId}
                onClick={() =>
                  downloadBinary(
                    "/api/digant/export/cdm",
                    { primary_id: primaryNoradId, secondary_id: secondaryNoradId },
                    `cdm-${primaryNoradId}-${secondaryNoradId}.txt`
                  )
                }
                className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-700 bg-slate-950/70 px-2 py-1.5 text-[10px] font-semibold text-slate-200 hover:border-teal-400/50 disabled:opacity-40"
              >
                <Download className="h-3 w-3" /> CDM
              </button>
              <button
                type="button"
                disabled={busy !== null || !primaryNoradId}
                onClick={() =>
                  downloadBinary(
                    "/api/digant/export/oem",
                    { primary_id: primaryNoradId, hours: 24 },
                    `oem-${primaryNoradId}-24h.txt`
                  )
                }
                className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-700 bg-slate-950/70 px-2 py-1.5 text-[10px] font-semibold text-slate-200 hover:border-teal-400/50 disabled:opacity-40"
              >
                <Download className="h-3 w-3" /> OEM
              </button>
            </div>
          </div>

          {/* F. Collision Avoidance */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-200">
                <Route className="h-3.5 w-3.5 text-teal-300" />
                Collision avoidance burn
              </span>
              {avoid && (
                <button
                  type="button"
                  onClick={() => {
                    setAvoid(null);
                    onEscapeTrajectory(null);
                  }}
                  className="text-[10px] text-slate-400 hover:text-white"
                >
                  Clear path
                </button>
              )}
            </div>
            <label className="flex items-center justify-between text-[11px] text-slate-300">
              <span>Burn lead time before TCA (h)</span>
              <input
                type="number"
                min={0.5}
                max={48}
                step={0.5}
                value={burnHours}
                onChange={(e) => setBurnHours(Number(e.target.value) || 12)}
                className="w-20 rounded-lg border border-slate-800 bg-slate-950/90 px-2 py-1 font-mono text-xs text-white"
              />
            </label>
            <button
              type="button"
              onClick={runAvoid}
              disabled={busy !== null || !primaryNoradId || !secondaryNoradId}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-teal-400/40 bg-teal-500/15 py-2 text-xs font-bold text-teal-200 hover:bg-teal-500/25 disabled:opacity-50"
            >
              {busy === "avoid" ? "Optimizing minimum Δv…" : "Find minimum burn & draw path"}
            </button>
            {avoid && (
              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3 font-mono text-[10px] space-y-1 text-slate-200">
                <div>Δv magnitude: <span className="font-bold text-teal-300">{avoid.dv_mag_cm_s.toFixed(3)} cm/s</span></div>
                <div>Fuel cost: <span className="font-bold text-white">{avoid.fuel_cost_kg.toFixed(4)} kg</span></div>
                <div>Post-burn Pc: <span className="font-bold text-emerald-300">{avoid.final_pc.toExponential(2)}</span></div>
                <div>Station keeping: <span className="font-bold">{avoid.station_keeping_ok ? "OK" : "Exceeded ±0.05° RAAN"}</span></div>
              </div>
            )}
          </div>

          {/* G. Sensor Update Simulation */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 space-y-3">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-200">
              <Radar className="h-3.5 w-3.5 text-sky-300" />
              Sensor update simulation (SKF)
            </span>
            <label className="flex items-center justify-between text-[11px] text-slate-300">
              <span>Radar 1σ noise (m)</span>
              <input
                type="number"
                min={1}
                max={1000}
                value={sensorNoiseM}
                onChange={(e) => setSensorNoiseM(Number(e.target.value) || 10)}
                className="w-20 rounded-lg border border-slate-800 bg-slate-950/90 px-2 py-1 font-mono text-xs text-white"
              />
            </label>
            <button
              type="button"
              onClick={runSensor}
              disabled={busy !== null || !primaryNoradId || !secondaryNoradId}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-sky-400/40 bg-sky-500/15 py-2 text-xs font-bold text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
            >
              {busy === "sensor" ? "Running Kalman update…" : "Simulate radar observation"}
            </button>
            {sensor && (
              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3 font-mono text-[10px] space-y-1 text-slate-200">
                <div>Trace: {sensor.trace_before_km2.toFixed(2)} → <span className="text-emerald-300">{sensor.trace_after_km2.toFixed(5)} km²</span></div>
                <div>Pc: {sensor.pc_before.toExponential(2)} → <span className="text-white">{sensor.pc_after.toExponential(2)}</span></div>
                <div>Alert: {sensor.warning_level_before} → <span className="font-bold">{sensor.warning_level_after}</span></div>
              </div>
            )}
          </div>

          {/* I. Debris Breakup Simulation */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-200">
                <Flame className="h-3.5 w-3.5 text-rose-400" />
                Debris breakup simulation
              </span>
              {shatter && (
                <button
                  type="button"
                  onClick={() => {
                    setShatter(null);
                    onDebrisCloud(null);
                  }}
                  className="text-[10px] text-slate-400 hover:text-white"
                >
                  Clear cloud
                </button>
              )}
            </div>
            <label className="flex items-center justify-between text-[11px] text-slate-300">
              <span>Fragments (10–5000)</span>
              <input
                type="number"
                min={10}
                max={5000}
                value={fragments}
                onChange={(e) => setFragments(Math.min(5000, Math.max(10, Number(e.target.value) || 250)))}
                className="w-20 rounded-lg border border-slate-800 bg-slate-950/90 px-2 py-1 font-mono text-xs text-white"
              />
            </label>
            <button
              type="button"
              onClick={runShatter}
              disabled={busy !== null || !primaryNoradId || !secondaryNoradId}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/15 py-2 text-xs font-bold text-rose-200 hover:bg-rose-500/25 disabled:opacity-50"
            >
              {busy === "shatter" ? "Simulating breakup…" : "Simulate collision breakup"}
            </button>
            {shatter && (
              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3 font-mono text-[10px] space-y-1 text-slate-200">
                <div>Impact energy: <span className="text-rose-300">{shatter.impact_energy_mj.toFixed(1)} MJ</span></div>
                <div>Vrel: {shatter.rel_velocity_km_s.toFixed(2)} km/s</div>
                <div>Max dispersion (+{shatter.propagate_hours}h): <span className="text-white">{shatter.max_dispersion_km.toFixed(1)} km</span></div>
              </div>
            )}
          </div>

          {/* History */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-200">
                <History className="h-3.5 w-3.5 text-slate-300" />
                Risk history
              </span>
              <button
                type="button"
                onClick={loadHistory}
                disabled={busy !== null}
                className="text-[10px] font-semibold text-teal-300 hover:underline"
              >
                Load
              </button>
            </div>
            {historyItems.length > 0 && (
              <div className="max-h-36 space-y-1 overflow-y-auto font-mono text-[10px]">
                {historyItems.slice(0, 12).map((row, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between rounded border border-slate-800 bg-slate-950/70 px-2 py-1"
                  >
                    <span className="text-slate-300">
                      {String(row.primary_id)}↔{String(row.secondary_id)}
                    </span>
                    <span className="text-white">{Number(row.pc ?? 0).toExponential(1)}</span>
                    <span className="text-slate-400">{String(row.warning_level)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {mode === "ops" && (
        <>
          {/* J. CDM File Upload */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 space-y-3">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-200">
              <FileJson className="h-3.5 w-3.5 text-teal-300" />
              Upload CCSDS CDM (JSON)
            </span>
            <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-slate-700 bg-slate-950/60 px-3 py-3 text-xs text-slate-300 hover:border-teal-400/60">
              <Upload className="h-4 w-4 text-teal-300" />
              <span>{busy === "cdm" ? "Analyzing CDM…" : "Choose JSON CDM file"}</span>
              <input
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) uploadCdm(f);
                }}
              />
            </label>
            {cdmResult && (
              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3 font-mono text-[10px] space-y-1 text-slate-200">
                <div>{cdmResult.primary_id} vs {cdmResult.secondary_id}</div>
                <div>Pc: <span className="font-bold text-white">{cdmResult.pc.toExponential(2)}</span> ({cdmResult.warning_level})</div>
                <div>Miss: {cdmResult.miss_distance_km.toFixed(3)} km · Vrel: {cdmResult.rel_velocity_km_s.toFixed(2)} km/s</div>
              </div>
            )}
          </div>

          {/* H. Background Fleet Screening Job */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 space-y-3">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-200">
              <RefreshCw className="h-3.5 w-3.5 text-sky-300" />
              Background fleet screening
            </span>
            <textarea
              rows={2}
              value={fleetSecIds}
              onChange={(e) => setFleetSecIds(e.target.value)}
              placeholder="Comma-separated secondary NORAD IDs (e.g. 00694, 00733, 00877)"
              className="w-full rounded-lg border border-slate-800 bg-slate-950/90 px-2.5 py-2 font-mono text-[11px] text-slate-100 outline-none focus:border-teal-400/60"
            />
            <button
              type="button"
              onClick={submitFleetJob}
              disabled={busy !== null}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#1e5f8a] to-[#2a9d8f] py-2 text-xs font-bold text-white hover:brightness-110 disabled:opacity-50"
            >
              Submit screening job
            </button>
            {jobState && (
              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3 font-mono text-[10px] space-y-1 text-slate-200">
                <div>Job: {jobId?.slice(0, 12)}… · State: <span className="text-teal-300">{String(jobState.state)}</span></div>
                {jobState.result != null && (
                  <div className="text-emerald-300">
                    Events found: {String((jobState.result as Record<string, unknown>).events_found ?? 0)}
                  </div>
                )}
                {jobState.error != null && (
                  <div className="text-rose-300">{String(jobState.error)}</div>
                )}
              </div>
            )}
          </div>

          {/* Watchlist & Alerts */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-200">
                <Bell className="h-3.5 w-3.5 text-amber-300" />
                Watchlist &amp; alerts
              </span>
              <button
                type="button"
                onClick={loadWatchlistAndAlerts}
                className="text-[10px] font-semibold text-teal-300 hover:underline"
              >
                Refresh
              </button>
            </div>
            <div className="flex gap-2">
              <input
                value={watchSatId}
                onChange={(e) => setWatchSatId(e.target.value)}
                placeholder="NORAD ID"
                className="flex-1 rounded-lg border border-slate-800 bg-slate-950/90 px-2.5 py-1.5 font-mono text-xs text-white"
              />
              <button
                type="button"
                onClick={addWatchSat}
                className="rounded-lg border border-teal-400/40 bg-teal-500/15 px-3 text-[11px] font-semibold text-teal-200 hover:bg-teal-500/25"
              >
                Add
              </button>
            </div>
            {watchlist.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {watchlist.map((w) => (
                  <span
                    key={String(w.sat_id)}
                    className="rounded-full border border-slate-700 bg-slate-950/80 px-2 py-0.5 font-mono text-[10px] text-slate-200"
                  >
                    {String(w.sat_id)}
                  </span>
                ))}
              </div>
            )}
            {alerts.length > 0 && (
              <div className="max-h-28 space-y-1 overflow-y-auto font-mono text-[10px]">
                {alerts.slice(0, 8).map((a, i) => (
                  <div key={i} className="flex justify-between rounded border border-slate-800 bg-slate-950/70 px-2 py-1">
                    <span>{String(a.asset_norad_id)} vs {String(a.secondary_id)}</span>
                    <span className="text-amber-300">{String(a.alert_level)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* K. Operator Negotiation API (TraCSS) */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 space-y-3">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-200">
              <Handshake className="h-3.5 w-3.5 text-teal-300" />
              Operator negotiation (TraCSS)
            </span>
            <div className="grid grid-cols-2 gap-2 text-[11px] text-slate-300">
              <label className="space-y-1">
                Their fuel (kg)
                <input
                  type="number"
                  min={0}
                  value={negFuel}
                  onChange={(e) => setNegFuel(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-800 bg-slate-950/90 px-2 py-1 font-mono text-xs text-white"
                />
              </label>
              <label className="space-y-1">
                Event Pc
                <input
                  type="number"
                  step="0.0001"
                  value={negPc}
                  onChange={(e) => setNegPc(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-800 bg-slate-950/90 px-2 py-1 font-mono text-xs text-white"
                />
              </label>
            </div>
            <label className="flex items-center gap-2 text-[11px] text-slate-300">
              <input
                type="checkbox"
                checked={negCanManeuver}
                onChange={(e) => setNegCanManeuver(e.target.checked)}
              />
              External satellite can maneuver
            </label>
            <button
              type="button"
              onClick={runNegotiate}
              disabled={busy !== null}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-950/80 py-2 text-xs font-bold text-slate-100 hover:border-teal-400/50 disabled:opacity-50"
            >
              Run negotiation decision
            </button>
            {negDecision && (
              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3 text-[11px] space-y-1">
                <div className="font-mono font-bold text-teal-300">{negDecision.decision}</div>
                <div className="text-slate-300">{negDecision.reason}</div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
