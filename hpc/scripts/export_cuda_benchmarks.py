import json
import math
import re
from pathlib import Path
from datetime import datetime, timezone

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "hpc/results/historical"
OUTPUT = ROOT / "public/data/hpc/cuda-benchmarks.json"

# Historical jobs verified through Slurm accounting.
VERIFIED_JOBS = {
    193929: {"node": "rdgpu01", "elapsed_seconds": 154},
    194051: {"node": "rdgpu01", "elapsed_seconds": 233},
    194157: {"node": "rdgpu02", "elapsed_seconds": 160},
    194266: {"node": "rdgpu01", "elapsed_seconds": 46},
    194270: {"node": "rdgpu01", "elapsed_seconds": 45},
    194288: {"node": "rdgpu01", "elapsed_seconds": 45},
    194289: {"node": "rdgpu01", "elapsed_seconds": 42},
}

HEADER = re.compile(
    r"^===== OURE CUDA GRID V([\d.]+) =====\s*$",
    re.MULTILINE
)


def extract(pattern, text, cast=str, required=True):
    match = re.search(pattern, text, re.MULTILINE)

    if not match:
        if required:
            raise ValueError(f"Missing field: {pattern}")
        return None

    return cast(match.group(1))


def parse_log(path):
    job_id = int(path.stem.rsplit("_", 1)[1])

    if job_id not in VERIFIED_JOBS:
        raise ValueError(f"Unverified job: {job_id}")

    text = path.read_text()
    headers = list(HEADER.finditer(text))
    records = []

    if not headers:
        raise ValueError(f"No benchmarks in {path.name}")

    for index, header in enumerate(headers):

        end = (
            headers[index + 1].start()
            if index + 1 < len(headers)
            else len(text)
        )

        block = text[header.end():end]

        # Ignore messages belonging to subsequent runs.
        validation = re.search(
            r"^Validation:\s*(.+)$",
            block,
            re.MULTILINE
        )

        if not validation:
            raise ValueError("Missing benchmark validation")

        block = block[:validation.end()]

        if validation.group(1).strip() != "EXACT PAIR MATCH":
            raise ValueError("Benchmark validation failed")

        version = header.group(1)

        satellites = extract(
            r"^Satellites:\s*(\d+)", block, int
        )

        threshold = extract(
            r"^Threshold:\s*([\d.]+)", block, float
        )

        pairs = extract(
            r"^Collision pairs:\s*(\d+)", block, int
        )

        cpu_ms = extract(
            r"^CPU grid time:\s*([\d.]+)", block, float
        )

        gpu_ms = extract(
            r"^GPU grid total time:\s*([\d.]+)", block, float
        )

        brute_ms = extract(
            r"^CPU brute-force time:\s*([\d.]+)",
            block,
            float,
            required=False
        )

        lookup = extract(
            r"^Lookup mode:\s*(.+)$",
            block,
            required=False
        )

        if not all(
            math.isfinite(x) and x > 0
            for x in [cpu_ms, gpu_ms, threshold]
        ):
            raise ValueError("Invalid timing or threshold")

        if satellites <= 0:
            raise ValueError("Invalid satellite count")

        if pairs > satellites * (satellites - 1) // 2:
            raise ValueError("Invalid pair count")

        if brute_ms is not None:
            if not math.isfinite(brute_ms) or brute_ms <= 0:
                raise ValueError("Invalid brute-force time")

        record = {
            "job_id": job_id,
            "version": version,
            "run_index": index + 1,
            "satellites": satellites,
            "threshold_km": threshold,
            "nearby_pairs": pairs,
            "cpu_grid_ms": cpu_ms,
            "gpu_grid_ms": gpu_ms,
            "cpu_brute_force_ms": brute_ms,
            "speedup_cpu_grid": cpu_ms / gpu_ms,
            "speedup_brute_force": (
                brute_ms / gpu_ms
                if brute_ms is not None else None
            ),
            "runtime_reduction_percent": (
                (1 - gpu_ms / cpu_ms) * 100
            ),
            "satellites_per_second": (
                satellites * 1000 / gpu_ms
            ),
            "lookup_mode": lookup,
            "validation": "EXACT PAIR MATCH",
            "source_file": path.name,
            "node": VERIFIED_JOBS[job_id]["node"]
        }

        records.append(record)

    return records


def main():
    records = []
    recovered_jobs = set()

    for path in sorted(SOURCE.glob("*.out")):
        parsed = parse_log(path)
        records.extend(parsed)
        recovered_jobs.add(parsed[0]["job_id"])

        print(
            f"{path.name}: "
            f"{len(parsed)} validated measurements"
        )

    if recovered_jobs != set(VERIFIED_JOBS):
        raise ValueError("Historical job collection incomplete")

    records.sort(
        key=lambda r: (
            r["job_id"],
            r["run_index"]
        )
    )

    versions = sorted(
        {r["version"] for r in records},
        key=lambda v: tuple(map(int, v.split(".")))
    )

    dataset_sizes = sorted(
        {r["satellites"] for r in records}
    )

    payload = {
        "schema_version": 1,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "cluster": "PARAM Rudra",
        "dataset_type": "Synthetic satellite positions",
        "benchmark_type": "Historical CUDA spatial-grid",
        "verified_jobs": VERIFIED_JOBS,
        "versions": versions,
        "dataset_sizes": dataset_sizes,
        "measurement_count": len(records),
        "records": records,
        "pending_versions": [
            {
                "version": "6.4",
                "feature": "CUDA event stage profiling",
                "status": "PENDING_VALIDATION"
            },
            {
                "version": "6.5",
                "feature": "OpenMP multicore screening",
                "status": "PENDING_VALIDATION"
            },
            {
                "version": "6.6",
                "feature": "Hybrid CPU-GPU screening",
                "status": "PENDING_VALIDATION"
            }
        ]
    }

    OUTPUT.parent.mkdir(parents=True, exist_ok=True)

    temporary = OUTPUT.with_suffix(".json.tmp")

    temporary.write_text(
        json.dumps(payload, indent=2, allow_nan=False)
        + "\n"
    )

    temporary.replace(OUTPUT)

    print("\n===== CUDA EXPORT COMPLETED =====")
    print("Verified jobs:", len(recovered_jobs))
    print("Measurements:", len(records))
    print("CUDA versions:", ", ".join(versions))
    print("Dataset sizes:", dataset_sizes)
    print("Output:", OUTPUT)


if __name__ == "__main__":
    main()
