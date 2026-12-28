"use client";

import { formatIST } from "@/lib/formatTime";




import { useEffect, useMemo, useState } from "react";

type DashboardVersion = "v81" | "v9";

interface ReferenceBenchmark {
  simulation_hours: number;
  baseline_pairs: number;
  reference_pairs: number;
  v9_pairs: number;
  reference_coverage_pct: number;
  reference_speedup: number;
}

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
  engine_version?: string;
  data_source?: string;
  fetched_at?: string;
  screening_threshold_km?: number;
  reference_coverage_pct?: number;
  reference_speedup?: number;
  reference_missed_pairs?: number;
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
  referenceBenchmarks: ReferenceBenchmark[];
  benchmarks: Benchmark[];
  conjunctions: Event[];
  timeline: Timeline[];
}

async function loadJSON<T>(
  filename: string,
  signal: AbortSignal,
  version: DashboardVersion
): Promise<T> {
  const response = await fetch(
    `/data/hpc/${version}/${filename}.json`,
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
      <p className="text-xs text-slate-400">
        {label}
      </p>
      <p className="mt-2 text-2xl font-bold text-slate-100">
        {value}
      </p>
    </article>
  );
}

function ParamRudraResults({
  version
}: {
  version: DashboardVersion
}) {
  const [data, setData] =
    useState<DashboardData | null>(null);

  const [error, setError] = useState("");
  const [ranks, setRanks] = useState(2);
  const [mode, setMode] = useState("FULL");


  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;

    Promise.all([
      loadJSON<Summary>("summary", signal, version),
      loadJSON<Benchmark[]>("benchmarks", signal, version),
      loadJSON<Event[]>("conjunctions", signal, version),
      loadJSON<Timeline[]>("timeline", signal, version),
      version === "v9"
        ? loadJSON<ReferenceBenchmark[]>(
            "reference-benchmarks", signal, version
          )
        : Promise.resolve([] as ReferenceBenchmark[])
    ])
      .then(([summary, benchmarks,
              conjunctions, timeline, referenceBenchmarks]) => {
        if (signal.aborted) return;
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
          timeline,
          referenceBenchmarks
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
  }, [version]);

  const visible = useMemo(() => {
    return (data?.conjunctions ?? [])
      .filter(e => e.classification !== "STATION_MODULE_PAIR")
      .sort((a, b) => a.distance_km - b.distance_km)
      .slice(0, 10);
  }, [data]);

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


  const maxHourly = Math.max(
    1, ...hourly.map(h => h.count)
  );


  return (
    <section className="my-6 space-y-5">

      <div className="app-panel p-5">
        <h2 className="mt-1 text-2xl font-bold text-slate-100">
          Param Rudra Results — {summary.engine_version ??
            (version === "v9" ? "V9" : "V8.1")}
        </h2>

        <p className="mt-2 text-sm text-slate-300">
          {summary.cluster} | {summary.gpu} |
          {" "}{summary.cpu_cores} CPU cores
        </p>

        <p className="mt-2 text-xs text-slate-400">
          {version === "v9"
            ? "Prediction window:"
            : "Historical prediction window:"}
          {" "}{formatIST(summary.simulation_start)}
          {" to "}{formatIST(summary.simulation_end)}
        </p>

        <p className="mt-3 text-xs leading-relaxed text-slate-400">
          {summary.data_source && (
            <span className="mt-2 block">
              Source: {summary.data_source}
              {" | Retrieved: "}{summary.fetched_at ? formatIST(summary.fetched_at) : "Unavailable"}
            </span>
          )}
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

      {version === "v9" && (
        <div className="app-panel space-y-4 p-5">
          <h3 className="text-lg font-bold text-slate-100">
            Velocity-Aware Reference Validation
          </h3>

          <div className="grid gap-3 sm:grid-cols-3">
            <Metric
              label="Reference coverage"
              value={`${summary.reference_coverage_pct?.toFixed(2)}%`}
            />
            <Metric
              label="Reference simulation speedup"
              value={`${summary.reference_speedup?.toFixed(3)}x`}
            />
            <Metric
              label="Missed reference pairs"
              value={summary.reference_missed_pairs ?? 0}
            />
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-800">
                <tr>
                  {[
                    "Duration",
                    "V8.1 (10s)",
                    "Reference (1s)",
                    "V9 (10s)",
                    "Coverage",
                    "Speedup"
                  ].map(label => (
                    <th key={label} className="p-3">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.referenceBenchmarks.map(b => (
                  <tr key={b.simulation_hours}
                      className="border-b border-slate-700">
                    <td className="p-3">{b.simulation_hours}h</td>
                    <td className="p-3">{b.baseline_pairs.toLocaleString()}</td>
                    <td className="p-3">{b.reference_pairs.toLocaleString()}</td>
                    <td className="p-3 font-semibold">{b.v9_pairs.toLocaleString()}</td>
                    <td className="p-3">{b.reference_coverage_pct.toFixed(2)}%</td>
                    <td className="p-3">{b.reference_speedup.toFixed(2)}x</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <p className="text-xs text-slate-400">
            Coverage is measured against the one-second
            numerical reference, not real-world collision accuracy.
          </p>
        </div>
      )}

      <div className="app-panel space-y-4 p-5">

        <h3 className="text-lg font-bold text-slate-100">
          MPI + OpenMP + CUDA Performance
        </h3>

        <div className="flex flex-wrap gap-4">

          <label className="text-sm">
            MPI ranks
            <select
              className="ml-2 rounded-lg border p-2"
              value={ranks}
              onChange={e => {
                const rank = Number(e.target.value);
                setRanks(rank);
                const next = benchmarks.find(
                  b => b.mpi_ranks === rank && b.mode === mode
                ) ?? benchmarks.find(
                  b => b.mpi_ranks === rank
                );
                if (next) setMode(next.mode);
              }}
            >
              {[...new Set(benchmarks.map(
                b => b.mpi_ranks
              ))].sort((a, b) => a - b).map(n => (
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
              {[...new Set(benchmarks.filter(
                b => b.mpi_ranks === ranks
              ).map(b => b.mode))].map(m => (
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
            label="MPI compute speedup"
            value={`${selected.speedup.toFixed(3)}x`}
          />
          <Metric
            label="MPI compute time reduction"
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

            <div className="h-4 overflow-hidden rounded bg-slate-800">
              <div
                className={
                  b.job_id === selected.job_id
                    ? "h-full rounded bg-teal-500"
                    : "h-full rounded bg-sky-500"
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

        <p className="text-xs text-slate-400">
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

        <h3 className="text-lg font-bold text-slate-100">
          Proximity Timeline
        </h3>

        <p className="mb-4 text-xs text-slate-400">
          Maximum sampled proximity pairs
          within each hourly interval (shown in IST).
        </p>

        <div className="flex h-48 items-end gap-1">
          {hourly.map(h => (
            <div
              key={h.hour}
              className="flex h-full min-w-0 flex-1 items-end"
              title={`${formatIST(h.hour + ':00:00Z')} | ${h.count} pairs`}
            >
              <div
                className="w-full rounded-t bg-sky-500"
                style={{
                  height: `${100 * h.count / maxHourly}%`
                }}
              />
            </div>
          ))}
        </div>

        <div className="mt-2 flex justify-between text-xs text-slate-400">
          <span>Simulation start</span>
          <span>Simulation end</span>
        </div>

      </div>

      <div className="app-panel space-y-4 p-5">

        <h3 className="text-lg font-bold text-slate-100">
          Top 10 Closest Predicted Approaches
        </h3>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">

            <thead className="bg-slate-800">
              <tr>
                {[
                  "Satellite A",
                  "Satellite B",
                  "Distance (m)",
                  "Relative speed (km/s)",
                  "Refined TCA (IST)"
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
                  className="border-b border-slate-700"
                >
                  <td className="p-3">
                    {e.satellite_a.name}
                    <div className="text-slate-400">
                      {e.satellite_a.id}
                    </div>
                  </td>

                  <td className="p-3">
                    {e.satellite_b.name}
                    <div className="text-slate-400">
                      {e.satellite_b.id}
                    </div>
                  </td>

                  <td className="p-3 font-semibold">
                    {(e.distance_km * 1000).toFixed(2)}
                  </td>

                  <td className="p-3">
                    {e.relative_speed_km_s.toFixed(2)}
                  </td>

                  <td className="p-3">
                    {formatIST(e.tca_utc)}
                  </td>
                </tr>
              ))}
            </tbody>

          </table>
        </div>

        {visible.length === 0 && (
          <p className="p-4 text-sm text-slate-400">
            No matching satellite pairs.
          </p>
        )}

        

        <p className="text-xs text-slate-400">
          One refined minimum per satellite pair.
          
          Distance alone does not establish collision risk.
        </p>

      </div>

    </section>
  );
}


export default function ParamRudraDashboard() {
  const [version, setVersion] =
    useState<DashboardVersion>("v9");

  return (
    <section>
      <div className="app-panel my-4 p-4">
        <label className="text-sm font-semibold">
          Orbital engine
          <select
            className="ml-3 rounded-lg border bg-slate-800 p-2 text-slate-100"
            value={version}
            onChange={e =>
              setVersion(e.target.value as DashboardVersion)
            }
          >
            <option value="v9">
              V9 — Velocity-aware SatNOGS
            </option>
            <option value="v81">
              V8.1 — Historical TLE
            </option>
          </select>
        </label>
      </div>

      <ParamRudraResults key={version} version={version} />

      
    </section>
  );
}
