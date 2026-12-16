import os
import csv
import sys
import math
from pathlib import Path

job = sys.argv[1]
ranks = int(sys.argv[2])

root = Path(f"hpc/results/mpi/run_{job}")

pairs = {}
timeline = {}

local_pairs = 0
local_timestamps = 0

for rank in range(ranks):

    folder = root / f"rank_{rank}"

    with (folder / "engine.out").open() as f:
        log = f.read()

    assert "SIMULATION COMPLETED" in log

    mode = os.environ.get("OURE_VALIDATION", "FULL")

    expected = {
        "FULL":
            "Validation: EXACT PAIR MATCH AT EVERY TIMESTAMP",
        "SAMPLED":
            "Validation: EXACT PAIR MATCH AT CHECKED TIMESTAMPS",
        "FAST":
            "Validation: DISABLED"
    }

    assert mode in expected
    assert f"Validation mode: {mode}" in log
    assert expected[mode] in log

    print(f"Rank {rank}: {mode} status verified")


    with (folder / "refined_events.csv").open() as f:

        for row in csv.DictReader(f):

            local_pairs += 1

            key = tuple(sorted([
                row["satellite_a_id"],
                row["satellite_b_id"]
            ]))

            distance = float(
                row["refined_distance_km"]
            )

            assert math.isfinite(distance)
            assert distance >= 0

            if key not in pairs or distance < float(
                pairs[key]["refined_distance_km"]
            ):
                pairs[key] = row

    with (folder / "timeline.csv").open() as f:

        for row in csv.DictReader(f):

            local_timestamps += 1

            timestamp = row["timestamp_utc"]

            if timestamp in timeline:
                old = timeline[timestamp]

                assert old["valid_objects"] == \
                    row["valid_objects"]

                assert old["proximity_pairs"] == \
                    row["proximity_pairs"]

            timeline[timestamp] = row

rows = sorted(
    pairs.values(),
    key=lambda r: float(r["refined_distance_km"])
)

times = sorted(
    timeline.values(),
    key=lambda r: r["timestamp_utc"]
)

def save(filename, data):

    if not data:
        raise RuntimeError("Empty results: " + filename)

    with (root / filename).open("w", newline="") as f:

        writer = csv.DictWriter(
            f, fieldnames=list(data[0])
        )

        writer.writeheader()
        writer.writerows(data)

save("merged_refined_events.csv", rows)
save("merged_timeline.csv", times)

print("===== MPI AGGREGATION =====")
print("MPI ranks:", ranks)
print("Local pair records:", local_pairs)
print("Global unique pairs:", len(rows))
print("Local timestamps:", local_timestamps)
print("Global unique timestamps:", len(times))

print("Duplicate timestamps removed:",
      local_timestamps - len(times))

print("Duplicate pair records merged:",
      local_pairs - len(rows))

print("===== AGGREGATION COMPLETED =====")
