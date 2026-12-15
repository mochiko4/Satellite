import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputDirectory = path.join(root, "hpc", "build");
const executable = path.join(
  outputDirectory,
  process.platform === "win32" ? "hpc-benchmark.exe" : "hpc-benchmark"
);
const compiler = process.env.CXX || "g++";

mkdirSync(outputDirectory, { recursive: true });

const result = spawnSync(
  compiler,
  [
    "-std=c++17",
    "-O3",
    "-fopenmp",
    path.join(root, "hpc", "src", "hpc_benchmark.cpp"),
    path.join(root, "hpc", "vendor", "sgp4", "TLE.cpp"),
    path.join(root, "hpc", "vendor", "sgp4", "SGP4.c"),
    "-I",
    path.join(root, "hpc", "vendor", "sgp4"),
    "-o",
    executable,
  ],
  { cwd: root, stdio: "inherit" }
);

if (result.error) {
  throw new Error(`Could not start ${compiler}: ${result.error.message}`);
}
if (result.status !== 0) {
  process.exit(result.status ?? 1);
}

console.log(`Built ${path.relative(root, executable)}`);
