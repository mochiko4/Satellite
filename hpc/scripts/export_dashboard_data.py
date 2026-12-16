import csv
import json
import math
from pathlib import Path
from datetime import datetime, timezone

JOB_ID = 194191

root = Path("hpc/results/mpi")
source = root / f"run_{JOB_ID}"

output = Path("public/data/hpc")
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

benchmarks = read_csv(
    root / "mpi_benchmark_summary.csv"
)

assert len(events) == 17067
assert len(timeline) == 8641
assert len(benchmarks) == 9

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
    "cluster": "Param Rudra",
    "gpu": "NVIDIA A100 80GB PCIe",
    "cpu_cores": 4,
    "catalog_objects": 1516,
    "valid_objects": 1515,
    "simulation_hours": 24,
    "step_seconds": 10,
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
