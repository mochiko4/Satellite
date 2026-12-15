import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const executable = path.join(
  root,
  "hpc",
  "build",
  process.platform === "win32" ? "hpc-benchmark.exe" : "hpc-benchmark"
);
const result = spawnSync(executable, ["--self-test"], { cwd: root, stdio: "inherit" });

if (result.error) {
  throw new Error(`Could not run native self-tests: ${result.error.message}`);
}
if (result.status !== 0) process.exit(result.status ?? 1);
