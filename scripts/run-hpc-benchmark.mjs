import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeJavaScriptReference } from "./hpc-reference.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const options = {
  workload: "propagation",
  implementation: "sequential",
  algorithm: "",
  count: "500",
  threads: "1",
  epoch: "2026-12-01T00:00:00Z",
  repetitions: "5",
  thresholdKm: "50",
  tle: path.join(root, "public", "data", "benchmark-fixed.txt"),
  results: path.join(root, "public", "data", "hpc-results.csv"),
  positionsOut: "",
};

for (let index = 0; index < args.length; index += 1) {
  const flag = args[index];
  if (!flag.startsWith("--") || index + 1 >= args.length) {
    throw new Error(`Expected a flag and value, got ${flag}`);
  }
  const value = args[++index];
  if (flag === "--workload") options.workload = value;
  else if (flag === "--implementation") options.implementation = value;
  else if (flag === "--algorithm") options.algorithm = value;
  else if (flag === "--count") options.count = value;
  else if (flag === "--threads") options.threads = value;
  else if (flag === "--epoch") options.epoch = value;
  else if (flag === "--repetitions") options.repetitions = value;
  else if (flag === "--threshold-km") options.thresholdKm = value;
  else if (flag === "--tle") options.tle = path.resolve(value);
  else if (flag === "--results") options.results = path.resolve(value);
  else if (flag === "--positions-out") options.positionsOut = path.resolve(value);
  else throw new Error(`Unknown option: ${flag}`);
}

if (!["propagation", "collisions"].includes(options.workload)) {
  throw new Error("--workload must be propagation or collisions");
}
if (!["sequential", "openmp"].includes(options.implementation)) {
  throw new Error("--implementation must be sequential or openmp");
}
if (!Number.isInteger(Number(options.count)) || Number(options.count) < 1) {
  throw new Error("--count must be a positive integer");
}
if (!Number.isInteger(Number(options.threads)) || Number(options.threads) < 1) {
  throw new Error("--threads must be a positive integer");
}
if (!Number.isInteger(Number(options.repetitions)) || Number(options.repetitions) < 5) {
  throw new Error("--repetitions must be at least 5");
}
if (!Number.isFinite(Date.parse(options.epoch))) {
  throw new Error("--epoch must be a valid ISO-8601 timestamp");
}

if (!options.algorithm) {
  options.algorithm = options.workload === "propagation" ? "sgp4" : "spatial_grid";
}
if (
  (options.workload === "propagation" && options.algorithm !== "sgp4") ||
  (options.workload === "collisions" &&
    !["brute_force", "spatial_grid"].includes(options.algorithm))
) {
  throw new Error("Algorithm is not supported for the selected workload");
}

const count = Number(options.count);
const binary = path.join(
  root,
  "hpc",
  "build",
  process.platform === "win32" ? "hpc-benchmark.exe" : "hpc-benchmark"
);
const tempDirectory = mkdtempSync(path.join(os.tmpdir(), "digant-hpc-reference-"));
const referencePath = path.join(tempDirectory, "satellite-js-reference.csv");
writeJavaScriptReference(options.tle, count, options.epoch, referencePath);

const nativeArgs = [
  "--workload",
  options.workload,
  "--implementation",
  options.implementation,
  "--algorithm",
  options.algorithm,
  "--tle",
  options.tle,
  "--epoch",
  options.epoch,
  "--count",
  options.count,
  "--threads",
  options.threads,
  "--repetitions",
  options.repetitions,
  "--threshold-km",
  options.thresholdKm,
  "--js-reference",
  referencePath,
  "--results",
  options.results,
];
if (options.positionsOut) nativeArgs.push("--positions-out", options.positionsOut);

try {
  const result = spawnSync(binary, nativeArgs, { cwd: root, stdio: "inherit" });
  if (result.error) {
    throw new Error(`Could not launch native benchmark. Run npm run hpc:build first: ${result.error.message}`);
  }
  if (result.status !== 0) process.exitCode = result.status ?? 1;
} finally {
  rmSync(tempDirectory, { recursive: true, force: true });
}
