# OURE — Earth Monitoring and HPC Benchmarks

OURE combines an Earth-and-satellite visualization with native CPU benchmarks for SGP4 orbit propagation and satellite collision screening.

## Web application

```powershell
npm install
npm run dev
```

Open `http://localhost:3000`. The Earth monitor is at `/radar`; the HPC results dashboard is at `/hpc`.

The monitor retains the existing Earth model, textures, lighting, satellite/orbit rendering, TLE input, JavaScript SGP4 propagation, browser workers, and collision detection. The Sun and Moon models and their related interface have been removed.

The `/hpc` dashboard reads measured rows from `public/data/hpc-results.csv`. It supports workload and implementation filters, speedup/efficiency/scalability charts, CSV download, and benchmark command generation. It does not run native binaries from the browser; run benchmarks locally or on a cluster, then refresh the dashboard to load the results.

## Native benchmark requirements

- C++17 compiler (`g++` recommended)
- OpenMP support in that compiler
- Node.js and the installed npm dependencies, for JavaScript reference generation

Build and run the native self-tests:

```powershell
npm run hpc:build
npm run hpc:test
```

`hpc:test` builds the executable and checks collision-pair uniqueness, invalid positions, spatial-grid parity, and OpenMP parity.

Run five-repeat benchmarks (the minimum accepted repetition count):

```powershell
# Sequential SGP4, validating positions against satellite.js
npm run hpc:benchmark -- --workload propagation --implementation sequential --algorithm sgp4 --count 500 --threads 1 --repetitions 5

# OpenMP SGP4 with four threads
npm run hpc:benchmark -- --workload propagation --implementation openmp --algorithm sgp4 --count 500 --threads 4 --repetitions 5

# Sequential all-pairs collision screening
npm run hpc:benchmark -- --workload collisions --implementation sequential --algorithm brute_force --count 500 --threads 1 --repetitions 5

# OpenMP spatial-grid collision screening with four threads
npm run hpc:benchmark -- --workload collisions --implementation openmp --algorithm spatial_grid --count 500 --threads 4 --repetitions 5
```

The benchmark defaults to `public/data/active.txt`, the epoch `2026-12-01T00:00:00Z`, a 50 km screening distance, and appending results to `public/data/hpc-results.csv`. Options include `--tle`, `--epoch`, `--threshold-km`, `--results`, and `--positions-out`. Use `--results` to write to a separate file instead of appending to the dashboard's data file.

Each successful run validates SGP4 output against `satellite.js`, or checks collision results against the sequential baseline, before recording measured runtimes. CSV rows include the workload, implementation, algorithm, object count, thread count, repetitions, timing statistics, speedup, and efficiency. The results are measurements from the machine that ran the benchmark; they are not prefilled estimates.

## Param Rudra / SLURM

The six CPU-only job templates are in `hpc/slurm/`. Before submitting an SGP4 job, generate and transfer a JavaScript reference file with the same TLE set, object count, and epoch:

```powershell
npm run hpc:reference -- --count 500 --epoch 2026-12-01T00:00:00Z --output hpc/input/js-reference-500.csv
```

Build `hpc/build/hpc-benchmark` on the cluster with an OpenMP-capable C++17 compiler, stage the TLE and reference files, then submit a template, for example:

```bash
sbatch --export=ALL,THREADS=4,SATELLITE_COUNT=500,EPOCH=2026-12-01T00:00:00Z,REFERENCE_FILE=hpc/input/js-reference-500.csv hpc/slurm/propagation-openmp.sbatch
```

Jobs write per-job result files under `hpc/results/` by default to avoid concurrent writes to one CSV. Transfer completed results into `public/data/hpc-results.csv` (or its served equivalent) to display them in the dashboard.

## GPU status

The required implementations are CPU sequential and OpenMP. This project has no CUDA or WebGPU benchmark backend; the browser collision UI does not claim GPU acceleration. Although an NVIDIA GPU is present on the development machine, the CUDA compiler/toolkit needed to build and validate a GPU implementation was unavailable, so no GPU path is offered.
