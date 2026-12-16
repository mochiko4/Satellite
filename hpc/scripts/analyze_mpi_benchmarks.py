import re
import csv
from pathlib import Path

root = Path("hpc/results/mpi")

jobs = range(194187, 194196)
results = []

for job in jobs:

    out = root / f"opt_{job}.out"
    err = root / f"opt_{job}.err"

    if not out.exists() or not err.exists():
        print(job, "Waiting for results")
        continue

    log = out.read_text()
    errors = err.read_text()

    if "OPTIMIZED MPI COMPLETED" not in log:
        print(job, "Incomplete or failed")
        continue

    def extract(pattern, text):
        match = re.search(pattern, text)
        if not match:
            raise RuntimeError(
                f"Job {job}: missing {pattern}"
            )
        return match.group(1)

    row = {
        "job_id": job,
        "ranks": int(extract(
            r"MPI ranks: (\d+)", log)),
        "threads": int(extract(
            r"Threads per rank: (\d+)", log)),
        "mode": extract(
            r"Validation mode: (\w+)", log),
        "compute_seconds": float(extract(
            r"MPI compute wall time: ([\d.]+)", log)),
        "workflow_seconds": float(extract(
            r"Total workflow wall time: ([\d.]+)", errors)),
        "pairs": int(extract(
            r"Global unique pairs: (\d+)", log)),
        "timestamps": int(extract(
            r"Global unique timestamps: (\d+)", log))
    }

    assert row["pairs"] == 17067
    assert row["timestamps"] == 8641

    results.append(row)

if len(results) != 9:
    print("Completed benchmarks:", len(results), "/ 9")
    raise SystemExit("Wait for all jobs before comparison")

baseline = next(
    r["workflow_seconds"] for r in results
    if r["ranks"] == 1 and r["mode"] == "FULL"
)

for r in results:
    r["speedup"] = baseline / r["workflow_seconds"]
    r["reduction_pct"] = 100 * (
        1 - r["workflow_seconds"] / baseline
    )

print("\n===== FINAL MPI BENCHMARK =====")

print(f"{'Ranks':<7}{'Threads':<9}{'Mode':<10}"
      f"{'Compute(s)':<13}{'Workflow(s)':<14}"
      f"{'Speedup':<10}")

for r in results:
    print(
        f"{r['ranks']:<7}"
        f"{r['threads']:<9}"
        f"{r['mode']:<10}"
        f"{r['compute_seconds']:<13.3f}"
        f"{r['workflow_seconds']:<14.3f}"
        f"{r['speedup']:<10.3f}"
    )

best = min(results, key=lambda r: r["workflow_seconds"])

print("\n===== FASTEST CONFIGURATION =====")

for key, value in best.items():
    print(key, ":", value)

output = root / "mpi_benchmark_summary.csv"

with output.open("w", newline="") as f:
    writer = csv.DictWriter(
        f, fieldnames=list(results[0])
    )
    writer.writeheader()
    writer.writerows(results)

print("\nSaved:", output)
