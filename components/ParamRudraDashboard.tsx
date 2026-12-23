"use client";

import { useEffect, useMemo, useState } from "react";

interface Benchmark {
  job_id: number;
  mpi_ranks: number;
  omp_threads: number;
  mode: string;
  compute_seconds: number;
  workflow_seconds: number;
  speedup: number;
  reduction_pct: number;
}

interface Summary {
  cluster: string;
  gpu: string;
  cpu_cores: number;
  catalog_objects: number;
  valid_objects: number;
  unique_pairs: number;
  timestamps: number;
  simulation_hours: number;
  simulation_start: string;
  simulation_end: string;
  step_seconds: number;
  distance_counts: Record<string, number>;
  selected_configuration: Benchmark;
}

interface Satellite {
  id: string;
  name: string;
}

interface Event {
  satellite_a: Satellite;
  satellite_b: Satellite;
  distance_km: number;
  relative_speed_km_s: number;
  tca_utc: string;
  classification: string;
}

interface Timeline {
  timestamp: string;
  valid_objects: number;
  proximity_pairs: number;
}

interface DashboardData {
  summary: Summary;
  benchmarks: Benchmark[];
  conjunctions: Event[];
  timeline: Timeline[];
}

async function loadJSON<T>(
  filename: string,
  signal: AbortSignal
): Promise<T> {
  const response = await fetch(
    `/data/hpc/v81/${filename}.json`,
    { signal, cache: "no-store" }
  );

  if (!response.ok) {
    throw new Error(
      `${filename}: HTTP ${response.status}`
    );
  }

  return response.json() as Promise<T>;
}

function Metric({
  label,
  value
}: {
  label: string;
  value: string | number;
}) {
  return (
    <article className="app-panel p-4">
      <p className="text-xs text-slate-500">
        {label}
      </p>
      <p className="mt-2 text-2xl font-bold text-[#0b1f33]">
        {value}
      </p>
    </article>
  );
}

export default function ParamRudraDashboard() {
  const [data, setData] =
    useState<DashboardData | null>(null);

  const [error, setError] = useState("");
  const [ranks, setRanks] = useState(2);
  const [mode, setMode] = useState("SAMPLED");
  const [threshold, setThreshold] = useState(100);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [hideModules, setHideModules] =
    useState(false);

  const pageSize = 20;

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;

    Promise.all([
      loadJSON<Summary>("summary", signal),
      loadJSON<Benchmark[]>("benchmarks", signal),
      loadJSON<Event[]>("conjunctions", signal),
      loadJSON<Timeline[]>("timeline", signal)
    ])
      .then(([summary, benchmarks,
              conjunctions, timeline]) => {
        if (
          conjunctions.length !== summary.unique_pairs ||
          timeline.length !== summary.timestamps
        ) {
          throw new Error("Dataset count mismatch");
        }

        setData({
          summary,
          benchmarks,
          conjunctions,
          timeline
        });
      })
      .catch((err: unknown) => {
        if (!signal.aborted) {
          setError(
            err instanceof Error
              ? err.message
              : "Unable to load HPC data"
          );
        }
      });

    return () => controller.abort();
  }, []);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();

    return (data?.conjunctions ?? []).filter(e => {
      if (e.distance_km >= threshold) return false;

      if (
        hideModules &&
        e.classification === "STATION_MODULE_PAIR"
      ) return false;

      const text = [
        e.satellite_a.name,
        e.satellite_a.id,
        e.satellite_b.name,
        e.satellite_b.id
      ].join(" ").toLowerCase();

      return text.includes(query);
    });
  }, [data, threshold, search, hideModules]);

  const hourly = useMemo(() => {
    const groups = new Map<string, number>();

    for (const row of data?.timeline ?? []) {
      const hour = row.timestamp.slice(0, 13);
      groups.set(
        hour,
        Math.max(
          groups.get(hour) ?? 0,
          row.proximity_pairs
        )
      );
    }

    return Array.from(groups, ([hour, count]) => ({
      hour,
      count
    }));
  }, [data]);

  if (error) {
    return (
      <section className="app-panel p-5 text-red-700"
               role="alert">
        Param Rudra data error: {error}
      </section>
    );
  }

  if (!data) {
    return (
      <section className="app-panel p-5">
        Loading Param Rudra results...
      </section>
    );
  }

  const { summary, benchmarks } = data;

  const selected = benchmarks.find(
    b => b.mpi_ranks === ranks && b.mode === mode
  ) ?? summary.selected_configuration;

  const totalPages = Math.max(
    1, Math.ceil(filtered.length / pageSize)
  );

  const maxHourly = Math.max(
    1, ...hourly.map(h => h.count)
  );

  const visible = filtered.slice(
    page * pageSize,
    (page + 1) * pageSize
  );

  return (
    <section className="my-6 space-y-5">

      <div className="app-panel p-5">
        <p className="text-xs font-semibold uppercase text-[#2a9d8f]">
          High Performance Computing
        </p>

        <h2 className="mt-1 text-2xl font-bold text-[#0b1f33]">
          Param Rudra Simulation Results
        </h2>

        <p className="mt-2 text-sm text-slate-600">
          {summary.cluster} | {summary.gpu} |
          {" "}{summary.cpu_cores} CPU cores
        </p>

        <p className="mt-2 text-xs text-slate-500">
          Historical simulation:
          {" "}{summary.simulation_start}
          {" to "}{summary.simulation_end}
        </p>

        <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
          Historical TLE predictions, not live tracking
          or confirmed collisions.
          Collision probability is unavailable.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Metric
          label="Valid orbital objects"
          value={summary.valid_objects.toLocaleString()}
        />
        <Metric
          label="Unique proximity pairs"
          value={summary.unique_pairs.toLocaleString()}
        />
        <Metric
          label="Simulation timestamps"
          value={summary.timestamps.toLocaleString()}
        />
        <Metric
          label="Simulated duration"
          value={`${summary.simulation_hours} hours`}
        />
      </div>

      <div className="app-panel space-y-4 p-5">

        <h3 className="text-lg font-bold text-[#0b1f33]">
          MPI + OpenMP + CUDA Performance
        </h3>

        <div className="flex flex-wrap gap-4">

          <label className="text-sm">
            MPI ranks
            <select
              className="ml-2 rounded-lg border p-2"
              value={ranks}
              onChange={e =>
                setRanks(Number(e.target.value))
              }
            >
              {[1, 2, 4].map(n => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>

          <label className="text-sm">
            Validation mode
            <select
              className="ml-2 rounded-lg border p-2"
              value={mode}
              onChange={e => setMode(e.target.value)}
            >
              {["FULL", "SAMPLED", "FAST"].map(m => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </label>

        </div>

        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Metric
            label="Workflow runtime"
            value={`${selected.workflow_seconds.toFixed(3)} s`}
          />
          <Metric
            label="Speedup vs 1-rank FULL"
            value={`${selected.speedup.toFixed(3)}x`}
          />
          <Metric
            label="Runtime reduction"
            value={`${selected.reduction_pct.toFixed(2)}%`}
          />
          <Metric
            label="OpenMP threads per rank"
            value={selected.omp_threads}
          />
        </div>

        {benchmarks.map(b => (
          <div key={b.job_id}>
            <div className="mb-1 flex justify-between gap-2 text-xs">
              <span>
                {b.mpi_ranks} MPI x {b.omp_threads}
                {" "}OMP | {b.mode}
              </span>
              <strong>
                {b.workflow_seconds.toFixed(3)} s
              </strong>
            </div>

            <div className="h-4 overflow-hidden rounded bg-slate-100">
              <div
                className={
                  b.job_id === selected.job_id
                    ? "h-full rounded bg-[#2a9d8f]"
                    : "h-full rounded bg-[#1e5f8a]"
                }
                style={{
                  width: `${
                    100 * b.workflow_seconds /
                    Math.max(...benchmarks.map(
                      x => x.workflow_seconds
                    ))
                  }%`
                }}
              />
            </div>
          </div>
        ))}

        <p className="text-xs text-slate-500">
          {mode === "FULL"
            ? "CPU validation at every sampled timestamp."
            : mode === "SAMPLED"
            ? "Periodic CPU validation."
            : "Runtime CPU validation disabled."}
          {" "}Single-run benchmark measurements.
          Configuration selection does not launch a job.
        </p>

      </div>

      <div className="app-panel p-5">

        <h3 className="text-lg font-bold text-[#0b1f33]">
          Proximity Timeline
        </h3>

        <p className="mb-4 text-xs text-slate-500">
          Maximum simultaneous proximity pairs
          within each UTC hour.
        </p>

        <div className="flex h-48 items-end gap-1">
          {hourly.map(h => (
            <div
              key={h.hour}
              className="flex h-full min-w-0 flex-1 items-end"
              title={`${h.hour}:00 UTC | ${h.count} pairs`}
            >
              <div
                className="w-full rounded-t bg-[#1e5f8a]"
                style={{
                  height: `${100 * h.count / maxHourly}%`
                }}
              />
            </div>
          ))}
        </div>

        <div className="mt-2 flex justify-between text-xs text-slate-500">
          <span>Simulation start</span>
          <span>Simulation end</span>
        </div>

      </div>

      <div className="app-panel space-y-4 p-5">

        <h3 className="text-lg font-bold text-[#0b1f33]">
          Refined Satellite Proximity Results
        </h3>

        <div className="flex flex-wrap items-center gap-3">

          <input
            className="min-w-48 rounded-lg border p-2 text-sm"
            placeholder="Search satellite name or ID"
            value={search}
            onChange={e => {
              setSearch(e.target.value);
              setPage(0);
            }}
          />

          <label className="text-sm">
            Distance below
            <select
              className="ml-2 rounded-lg border p-2"
              value={threshold}
              onChange={e => {
                setThreshold(Number(e.target.value));
                setPage(0);
              }}
            >
              {[1, 5, 10, 25, 50, 100].map(n => (
                <option key={n} value={n}>
                  {n} km
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={hideModules}
              onChange={e => {
                setHideModules(e.target.checked);
                setPage(0);
              }}
            />
            Hide known station module pairs
          </label>

        </div>

        <p className="text-sm font-semibold">
          {filtered.length.toLocaleString()} matching pairs
        </p>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">

            <thead className="bg-slate-100">
              <tr>
                {[
                  "Satellite A",
                  "Satellite B",
                  "Distance (km)",
                  "Relative speed (km/s)",
                  "Refined TCA (UTC)",
                  "Classification"
                ].map(label => (
                  <th key={label} className="p-3">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>

            <tbody>
              {visible.map(e => (
                <tr
                  key={`${e.satellite_a.id}-${e.satellite_b.id}`}
                  className="border-b border-slate-100"
                >
                  <td className="p-3">
                    {e.satellite_a.name}
                    <div className="text-slate-500">
                      {e.satellite_a.id}
                    </div>
                  </td>

                  <td className="p-3">
                    {e.satellite_b.name}
                    <div className="text-slate-500">
                      {e.satellite_b.id}
                    </div>
                  </td>

                  <td className="p-3 font-semibold">
                    {e.distance_km.toFixed(6)}
                  </td>

                  <td className="p-3">
                    {e.relative_speed_km_s.toFixed(4)}
                  </td>

                  <td className="p-3">
                    {e.tca_utc}
                  </td>

                  <td className="p-3">
                    {e.classification.replaceAll("_", " ")}
                  </td>
                </tr>
              ))}
            </tbody>

          </table>
        </div>

        {visible.length === 0 && (
          <p className="p-4 text-sm text-slate-500">
            No matching satellite pairs.
          </p>
        )}

        <div className="flex items-center justify-between">

          <button
            type="button"
            className="app-button app-button-secondary"
            disabled={page === 0}
            onClick={() => setPage(p => p - 1)}
          >
            Previous
          </button>

          <span className="text-xs">
            Page {page + 1} of {totalPages}
          </span>

          <button
            type="button"
            className="app-button app-button-secondary"
            disabled={page + 1 >= totalPages}
            onClick={() => setPage(p => p + 1)}
          >
            Next
          </button>

        </div>

        <p className="text-xs text-slate-500">
          One refined minimum per satellite pair.
          Classifications are preliminary.
          Distance alone does not establish collision risk.
        </p>

      </div>

    </section>
  );
}
