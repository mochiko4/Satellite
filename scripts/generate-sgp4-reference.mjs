import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeJavaScriptReference } from "./hpc-reference.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const options = {
  tle: path.join(root, "public", "data", "benchmark-fixed.txt"),
  count: 500,
  epoch: "2026-12-01T00:00:00Z",
  output: path.join(root, "hpc", "input", "js-reference-500.csv"),
};

for (let index = 0; index < args.length; index += 1) {
  const key = args[index];
  if (!key.startsWith("--") || index + 1 >= args.length) {
    throw new Error(`Expected a flag and value, got ${key}`);
  }
  const value = args[++index];
  if (key === "--tle") options.tle = path.resolve(value);
  else if (key === "--count") options.count = Number(value);
  else if (key === "--epoch") options.epoch = value;
  else if (key === "--output") options.output = path.resolve(value);
  else throw new Error(`Unknown option: ${key}`);
}

if (!Number.isInteger(options.count) || options.count < 1 || !Number.isFinite(Date.parse(options.epoch))) {
  throw new Error("--count must be a positive integer and --epoch must be valid ISO-8601");
}

mkdirSync(path.dirname(options.output), { recursive: true });
writeJavaScriptReference(options.tle, options.count, options.epoch, options.output);
console.log(`Wrote JavaScript satellite.js reference: ${options.output}`);
