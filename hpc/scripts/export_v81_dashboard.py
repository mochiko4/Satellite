import argparse
import re

import csv
import json
import math
from pathlib import Path
from datetime import datetime, timezone

parser = argparse.ArgumentParser()
parser.add_argument("--job", type=int, default=195326)
parser.add_argument("--output", default="public/data/hpc/v81")
args = parser.parse_args()

JOB_ID = args.job

root = Path("hpc/results/mpi")
source = root / f"run_{JOB_ID}"

output = Path(args.output)
output.mkdir(parents=True, exist_ok=True)

def read_csv(path):
    with path.open(newline="") as f:
        return list(csv.DictReader(f))

def save_json(filename, data):
    path = output / filename
    with path.open("w") as f:
        json.dump(data, f, allow_nan=False,
                  separators=(",", ":"))
    print("Created:", path)

events = read_csv(
    source / "merged_refined_events.csv"
)

timeline = read_csv(
    source / "merged_timeline.csv"
)

configurations = [
    (195324, 1, 4),
    (195325, 2, 2),
    (195326, 4, 1)
]

benchmarks = []

for job, ranks, threads in configurations:

    log = (root / f"v81_{job}.out").read_text()
    err = (root / f"v81_{job}.err").read_text()

    assert "MPI execution: PASSED" in log
    assert "AGGREGATION COMPLETED" in log

    compute = float(re.search(
        r"MPI compute wall time:\s*([\d.]+)",
        log
    ).group(1))

    workflow = float(re.search(
        r"Total workflow wall time:\s*([\d.]+)",
        err
    ).group(1))

    benchmarks.append({
        "job_id": job,
        "ranks": ranks,
        "threads": threads,
        "mode": "FULL",
        "compute_seconds": compute,
        "workflow_seconds": workflow
    })

baseline = benchmarks[0]["compute_seconds"]

for row in benchmarks:
    row["speedup"] = baseline / row["compute_seconds"]
    row["reduction_pct"] = (
        1 - row["compute_seconds"] / baseline
    ) * 100

assert len(events) == 29829
assert len(timeline) == 4321
assert len(benchmarks) == 3

converted_events = []
seen = set()

for row in events:

    distance = float(row["refined_distance_km"])
    speed = float(row["relative_speed_km_s"])
    timestamp = float(row["refined_tca_unix"])

    assert math.isfinite(distance) and distance >= 0
    assert math.isfinite(speed) and speed >= 0
    assert math.isfinite(timestamp)

    a = row["satellite_a_id"]
    b = row["satellite_b_id"]

    key = tuple(sorted([a, b]))

    assert a != b
    assert key not in seen
    seen.add(key)

    classification = "PROXIMITY_CANDIDATE"

    if {a, b} <= {"48274", "54216", "53239"}:
        classification = "STATION_MODULE_PAIR"

    elif {a, b} <= {"25544", "49044", "36086"}:
        classification = "STATION_MODULE_PAIR"

    elif {a, b} == {"69049", "69180"}:
        classification = "COINCIDENT_ORBIT_REVIEW"

    elif distance < 0.001 and speed < 0.000001:
        classification = "COINCIDENT_ORBIT_REVIEW"

    converted_events.append({
        "satellite_a": {
            "id": a,
            "name": row["satellite_a_name"]
        },
        "satellite_b": {
            "id": b,
            "name": row["satellite_b_name"]
        },
        "distance_km": distance,
        "relative_speed_km_s": speed,
        "tca_utc": datetime.fromtimestamp(
            timestamp, timezone.utc
        ).isoformat(),
        "sampled_distance_km": float(
            row["sampled_distance_km"]
        ),
        "improvement_km": float(
            row["improvement_km"]
        ),
        "classification": classification
    })

converted_events.sort(
    key=lambda x: x["distance_km"]
)

converted_timeline = [
    {
        "timestamp": r["timestamp_utc"],
        "valid_objects": int(r["valid_objects"]),
        "proximity_pairs": int(r["proximity_pairs"]),
        "propagation_ms": float(r["propagation_ms"]),
        "gpu_screening_ms": float(r["gpu_screening_ms"])
    }
    for r in timeline
]

converted_benchmarks = [
    {
        "job_id": int(r["job_id"]),
        "mpi_ranks": int(r["ranks"]),
        "omp_threads": int(r["threads"]),
        "mode": r["mode"],
        "compute_seconds": float(r["compute_seconds"]),
        "workflow_seconds": float(r["workflow_seconds"]),
        "speedup": float(r["speedup"]),
        "reduction_pct": float(r["reduction_pct"])
    }
    for r in benchmarks
]

selected = next(
    r for r in converted_benchmarks
    if r["job_id"] == JOB_ID
)

distance_counts = {
    str(km): sum(
        e["distance_km"] < km
        for e in converted_events
    )
    for km in [1, 5, 10, 25, 50, 100]
}

summary = {
    "project": "OURE",
    "engine_version": "V8.1",
    "validation_mode": "FULL",
    "validated_mpi_ranks": [1, 2, 4],
    "mpi_mismatched_pairs": 0,
    "max_distance_difference_km": 0.0,
    "max_tca_difference_seconds": 0.0,
    "unique_timestamp_sgp4_calculations": 6550636,
    "cluster": "Param Rudra",
    "gpu": "NVIDIA A100 80GB PCIe",
    "cpu_cores": 4,
    "catalog_objects": 1516,
    "valid_objects": 1515,
    "simulation_hours": 72,
    "step_seconds": 60,
    "screening_threshold_km": 100,
    "unique_pairs": len(converted_events),
    "timestamps": len(converted_timeline),
    "simulation_start": timeline[0]["timestamp_utc"],
    "simulation_end": timeline[-1]["timestamp_utc"],
    "data_type": "Historical TLE simulation",
    "live": False,
    "collision_probability_available": False,
    "selected_configuration": selected,
    "distance_counts": distance_counts,
    "exported_at": datetime.now(
        timezone.utc
    ).isoformat()
}

save_json("summary.json", summary)
save_json("conjunctions.json", converted_events)
save_json("timeline.json", converted_timeline)
save_json("benchmarks.json", converted_benchmarks)

print("\n===== DASHBOARD EXPORT COMPLETED =====")
print("Events:", len(converted_events))
print("Timestamps:", len(converted_timeline))
print("Benchmarks:", len(converted_benchmarks))
print("Workflow runtime:", selected["workflow_seconds"])
print("Speedup:", selected["speedup"])
print("Distance counts:", distance_counts)
