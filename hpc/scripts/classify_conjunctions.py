import csv
import sys
import json
from pathlib import Path
from collections import Counter

if len(sys.argv) != 2:
    raise SystemExit("Usage: classify_conjunctions.py JOB_ID")

job = sys.argv[1]

folder = Path(
    f"hpc/results/conjunction/run_{job}"
)

source = folder / "conjunction_events.csv"

iss_modules = {"25544", "49044", "36086"}
css_modules = {"48274", "54216", "53239"}

counts = Counter()
results = []

with source.open() as f:

    for row in csv.DictReader(f):

        ids = {
            row["satellite_a_id"],
            row["satellite_b_id"]
        }

        distance = float(row["min_distance_km"])
        speed = float(row["relative_speed_km_s"])

        if ids <= iss_modules or ids <= css_modules:
            category = "STATION_MODULE_PAIR"

        elif ids == {"69049", "69180"}:
            category = "RELATIONSHIP_REVIEW"

        elif "68837" in ids and ids & iss_modules:
            category = "POSSIBLE_DOCKED_SPACECRAFT"

        elif distance < 0.001 and speed < 0.000001:
            category = "COINCIDENT_ORBIT_REVIEW"

        else:
            category = "INDEPENDENT_CANDIDATE"

        row["classification"] = category

        if distance < 1:
            row["distance_band"] = "BELOW_1_KM"
        elif distance < 5:
            row["distance_band"] = "1_TO_5_KM"
        elif distance < 10:
            row["distance_band"] = "5_TO_10_KM"
        elif distance < 25:
            row["distance_band"] = "10_TO_25_KM"
        elif distance < 50:
            row["distance_band"] = "25_TO_50_KM"
        else:
            row["distance_band"] = "50_TO_100_KM"

        counts[category] += 1
        results.append(row)

if not results:
    raise SystemExit("No conjunction records found")

output = folder / "classified_events.csv"

with output.open("w", newline="") as f:

    writer = csv.DictWriter(
        f,
        fieldnames=list(results[0])
    )

    writer.writeheader()
    writer.writerows(results)

summary = {
    "job_id": job,
    "total_pairs": len(results),
    "classification_counts": dict(counts),
    "collision_probability_available": False,
    "classification_status": "PRELIMINARY"
}

with (folder / "classification_summary.json").open("w") as f:
    json.dump(summary, f, indent=4)

print("===== CLASSIFICATION SUMMARY =====")

for category, count in counts.items():
    print(category, ":", count)

print("Total preserved pairs:", len(results))
print("Output:", output)

