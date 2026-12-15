import { readFileSync, writeFileSync } from "node:fs";
import { propagate, twoline2satrec } from "satellite.js";

export function writeJavaScriptReference(tlePath, count, epoch, outputPath) {
  const input = readFileSync(tlePath, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const satellites = [];
  for (let index = 1; index < input.length - 1; index += 1) {
    if (input[index].startsWith("1 ") && input[index + 1].startsWith("2 ")) {
      satellites.push({
        id: input[index].slice(2, 7).trim(),
        line1: input[index],
        line2: input[index + 1],
      });
      index += 1;
    }
  }
  if (satellites.length < count) {
    throw new Error(`Requested ${count} satellites but only found ${satellites.length} TLE records`);
  }

  const referenceLines = ["satellite_id,x_km,y_km,z_km"];
  const epochDate = new Date(epoch);
  for (const satellite of satellites.slice(0, count)) {
    const satrec = twoline2satrec(satellite.line1, satellite.line2);
    const state = propagate(satrec, epochDate);
    const position =
      state && state.position && typeof state.position !== "boolean" ? state.position : null;
    const values = position
      ? [position.x, position.y, position.z].map((value) =>
          Number.isFinite(value) ? value.toPrecision(15) : "NaN"
        )
      : ["NaN", "NaN", "NaN"];
    referenceLines.push([satellite.id, ...values].join(","));
  }
  writeFileSync(outputPath, `${referenceLines.join("\n")}\n`, "utf8");
}
