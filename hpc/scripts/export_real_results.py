import csv
import json
import math
from pathlib import Path

metadata = Path(
    "hpc/input/real/positions_clean.csv"
)

results = Path("hpc/results/real")

with metadata.open() as f:
    objects = {
        int(row["catalog_index"]): row
        for row in csv.DictReader(f)
    }

thresholds = [1, 5, 10, 25, 50, 100]

report = {
    "project": "OURE",
    "engine": "CUDA V5",
    "epoch_utc": "2026-12-01T00:00:00Z",
    "coordinate_frame": "TEME",
    "data_type": "Historical TLE propagation",
    "screening_type": "Instantaneous proximity",
    "object_count": len(objects),
    "threshold_results": []
}

previous_pairs = set()

for threshold in thresholds:

    path = results / f"pairs_{threshold}km.csv"

    pairs = []
    seen = set()

    with path.open() as f:

        for row in csv.DictReader(f):

            a = int(row["index_a"])
            b = int(row["index_b"])

            distance = float(row["distance_km"])

            if a >= b or (a, b) in seen:
                raise ValueError("Invalid pair")

            if not 0 <= distance < threshold:
                raise ValueError("Invalid distance")

            seen.add((a, b))

            obj_a = objects[a]
            obj_b = objects[b]

            if obj_a["satellite_id"] == obj_b["satellite_id"]:
                raise ValueError("Self-object comparison")

            xyz_a = [
                float(obj_a[k])
                for k in ("x_km", "y_km", "z_km")
            ]

            xyz_b = [
                float(obj_b[k])
                for k in ("x_km", "y_km", "z_km")
            ]

            reference = math.dist(xyz_a, xyz_b)

            if not math.isclose(
                reference, distance,
                rel_tol=0,
                abs_tol=1e-9
            ):
                raise ValueError("Distance mismatch")

            pairs.append({
                "object_a": {
                    "index": a,
                    "id": obj_a["satellite_id"],
                    "name": obj_a["name"],
                    "position_km": xyz_a
                },
                "object_b": {
                    "index": b,
                    "id": obj_b["satellite_id"],
                    "name": obj_b["name"],
                    "position_km": xyz_b
                },
                "distance_km": distance
            })

    if not previous_pairs.issubset(seen):
        raise ValueError("Inconsistent thresholds")

    previous_pairs = seen

    pairs.sort(key=lambda p: p["distance_km"])

    report["threshold_results"].append({
        "threshold_km": threshold,
        "pair_count": len(pairs),
        "pairs": pairs
    })

    print(f"\n===== {threshold} KM =====")
    print("Pairs:", len(pairs))

    for p in pairs:

        a = p["object_a"]
        b = p["object_b"]

        print(
            f'{a["name"]} ({a["id"]}) <-> '
            f'{b["name"]} ({b["id"]}) | '
            f'{p["distance_km"]:.6f} km'
        )

target = results / "real_screening.json"

target.write_text(
    json.dumps(report, indent=2, allow_nan=False)
)

print("\nJSON exported:", target)
