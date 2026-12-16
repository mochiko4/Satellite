import csv
import sys
import math
from pathlib import Path

baseline = sys.argv[1]
mpi_job = sys.argv[2]

base = Path(
    f"hpc/results/conjunction/run_{baseline}"
)

mpi = Path(
    f"hpc/results/mpi/run_{mpi_job}"
)

def load(path):
    result = {}

    with path.open() as f:
        for row in csv.DictReader(f):
            key = tuple(sorted([
                row["satellite_a_id"],
                row["satellite_b_id"]
            ]))

            assert key not in result
            result[key] = row

    return result

a = load(base / "refined_events.csv")
b = load(mpi / "merged_refined_events.csv")

common = a.keys() & b.keys()
missing = a.keys() - b.keys()
extra = b.keys() - a.keys()

equal = 0
improved = 0
worsened = 0
max_difference = 0

for key in common:

    x = float(a[key]["refined_distance_km"])
    y = float(b[key]["refined_distance_km"])

    assert math.isfinite(x) and x >= 0
    assert math.isfinite(y) and y >= 0

    difference = y - x

    max_difference = max(
        max_difference, abs(difference)
    )

    if abs(difference) <= 1e-6:
        equal += 1
    elif difference < 0:
        improved += 1
    else:
        worsened += 1

print("===== MPI NUMERICAL VALIDATION =====")
print("Baseline pairs:", len(a))
print("MPI pairs:", len(b))
print("Common pairs:", len(common))
print("Missing pairs:", len(missing))
print("Extra pairs:", len(extra))
print("Matching refined distances:", equal)
print("Smaller MPI distances:", improved)
print("Larger MPI distances:", worsened)
print("Maximum difference (km):", max_difference)

def timeline(path):
    with path.open() as f:
        rows = list(csv.DictReader(f))

    result = {
        r["timestamp_utc"]: (
            r["valid_objects"],
            r["proximity_pairs"]
        )
        for r in rows
    }

    assert len(result) == len(rows)
    return result

t1 = timeline(base / "timeline.csv")
t2 = timeline(mpi / "merged_timeline.csv")

print("Baseline timestamps:", len(t1))
print("MPI timestamps:", len(t2))
print("Timeline agreement:", t1 == t2)

passed = not missing and not extra and t1 == t2

print("Pair and timeline validation:",
      "PASSED" if passed else "FAILED")

print("Refined distance equivalence:",
      "PASSED" if passed and equal == len(a)
      else "REQUIRES REVIEW")

sys.exit(0 if passed else 1)
