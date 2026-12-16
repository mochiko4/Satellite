import csv
import math
from pathlib import Path

source = Path("hpc/results/real/positions_500.csv")
output = Path("hpc/input/real")

output.mkdir(parents=True, exist_ok=True)

objects = {}
duplicates = 0
invalid = 0

with source.open() as f:
    for row in csv.DictReader(f):

        sid = row["satellite_id"]

        xyz = tuple(
            float(row[k])
            for k in ("x_km", "y_km", "z_km")
        )

        if not all(math.isfinite(v) for v in xyz):
            invalid += 1
            continue

        if sid in objects:
            previous = objects[sid]

            old_xyz = tuple(
                float(previous[k])
                for k in ("x_km", "y_km", "z_km")
            )

            if math.dist(xyz, old_xyz) > 0.001:
                raise ValueError(
                    f"Conflicting positions: {sid}"
                )

            duplicates += 1
            continue

        objects[sid] = row

rows = list(objects.values())

fields = [
    "catalog_index",
    "satellite_id",
    "name",
    "x_km",
    "y_km",
    "z_km"
]

with (output / "positions_clean.csv").open(
    "w", newline=""
) as f:

    writer = csv.DictWriter(f, fieldnames=fields)
    writer.writeheader()

    for i, row in enumerate(rows):
        row["catalog_index"] = i
        writer.writerow(row)

with (output / "positions_gpu.txt").open("w") as f:

    f.write(f"{len(rows)}\n")

    for row in rows:
        f.write(
            f'{row["x_km"]} '
            f'{row["y_km"]} '
            f'{row["z_km"]}\n'
        )

print("===== DATA PREPARATION =====")
print("Unique objects:", len(rows))
print("Duplicates removed:", duplicates)
print("Invalid positions removed:", invalid)
print("GPU input generated successfully")
