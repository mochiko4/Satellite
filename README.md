# DIGANT — Earth Monitoring and HPC Benchmarks

DIGANT combines an Earth-and-satellite visualization with native CPU benchmarks for SGP4 orbit propagation and satellite collision screening.

> Research and learning project. Not an operational collision warning system.


## Features

- 3D Earth and satellite view in the browser
- SGP4 propagation in Web Workers
- Close-pair screening with brute force and a 3D spatial grid
- CPU benchmarks: sequential and OpenMP
- GPU screening with CUDA, hybrid CPU + GPU, and MPI
- Dashboards for performance and close-approach results

## How it works

```
Orbit data (TLE) → SGP4 → position and velocity → screening → closest approach → dashboards
```

- **Spatial grid:** space is split into cubes, and each object is compared only with objects in its own and the 26 neighbouring cubes.
- **V9 screening:** widens the search using satellite speed, estimates approaches between time steps, then refines them with SGP4.

## Tech stack

Next.js, React, TypeScript, Three.js, satellite.js, C++17, OpenMP, CUDA, MPI, SLURM.

## Quick start

Requires Node.js and npm.

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

| Page | Purpose |
|---|---|
| `/radar` | Earth monitor and close-pair screening |
| `/hpc` | Benchmark and HPC results |

## CPU benchmarks

Requires a C++17 compiler with OpenMP.

```bash
npm run hpc:build
npm run hpc:test
npm run test:collision
npm run hpc:benchmark -- --workload collisions --implementation openmp --algorithm spatial_grid --count 500 --threads 4 --repetitions 5
```

## GPU and MPI

Run on Param Rudra (NVIDIA A100) with GCC 12.3, CUDA 12.3 and OpenMPI 4.1.5. SLURM job scripts are in `hpc/slurm/`.

The V9 jobs need the input snapshot `hpc/data/live/satnogs-2026-12-27.txt`, which is not currently included in the repository.

## Project structure

| Folder | Contents |
|---|---|
| `app/`, `components/` | Web pages and interface |
| `hooks/`, `workers/` | Parallel propagation in the browser |
| `lib/`, `src/collision/` | TLE parsing and screening |
| `hpc/src/` | C++ CPU benchmark |
| `hpc/cuda/`, `hpc/mpi/` | GPU and MPI programs |
| `hpc/slurm/`, `hpc/scripts/` | Cluster jobs and result processing |
| `public/data/` | Orbit data and dashboard results |

## Results

Stored measurements. They depend on hardware and input data.

| Test | Result |
|---|---|
| OpenMP propagation, 4 threads | up to 2.9× speedup |
| OpenMP brute-force screening, 4 threads | about 2× speedup |
| CUDA V2 grid vs CPU grid, 10,000 to 1,000,000 objects | 8.6× to 19× faster |
| V9 MPI, 2 processes × 2 threads vs 1 × 4 | 63.8 s → 39.0 s |

V9, 72-hour window, 1,412 objects, 50 km threshold:

| Run | Pairs found |
|---|---|
| V8.1, 10 s step | 26,114 |
| Reference, 1 s step | 35,747 |
| V9, 10 s step | 35,883 |

V9 missed no reference pairs and ran about 9× faster than the reference. This shows agreement between simulations, not real-world accuracy.

## Data sources

[CelesTrak](https://celestrak.org) and [SatNOGS DB](https://db.satnogs.org) (CC BY-SA), with a stored historical file as fallback.

## Limitations

- TLE input excludes objects numbered 100000 and above.
- No covariance data, so no collision probability.
- Debris catalogues are not screened.
- TLE and SGP4 accuracy falls as the data ages.

## Future work

OMM input, debris screening, comparison with CelesTrak SOCRATES, and alerts.
