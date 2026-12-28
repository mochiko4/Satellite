import fs from "node:fs";
import path from "node:path";

const CELESTRAK_URL =
  "https://celestrak.org/NORAD/elements/gp.php?GROUP=active&FORMAT=tle";
const MAX_SATELLITES = Number(process.env.CELESTRAK_MAX_SATELLITES || 1516);
const REFRESH_HOURS = 72;

function isValidTleChecksum(line) {
  if (!line || line.length < 69) return false;
  let sum = 0;
  for (let i = 0; i < 68; i++) {
    const ch = line[i];
    if (ch >= "0" && ch <= "9") sum += Number(ch);
    else if (ch === "-") sum += 1;
  }
  const expected = Number(line[68]);
  return Number.isInteger(expected) && sum % 10 === expected;
}

export function parseAndValidateTles(rawText, maxCount = MAX_SATELLITES) {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.length > 0);

  const validBlocks = [];
  for (let i = 0; i + 2 < lines.length; i++) {
    const name = lines[i].trim();
    const l1 = lines[i + 1];
    const l2 = lines[i + 2];
    if (
      name &&
      !name.startsWith("1 ") &&
      !name.startsWith("2 ") &&
      l1.startsWith("1 ") &&
      l2.startsWith("2 ") &&
      isValidTleChecksum(l1) &&
      isValidTleChecksum(l2)
    ) {
      validBlocks.push(`${name}\n${l1}\n${l2}`);
      i += 2;
      if (validBlocks.length >= maxCount) break;
    }
  }
  return validBlocks;
}

export async function updateCelesTrakTle({
  rootDir = process.cwd(),
  force = false,
} = {}) {
  const dataDir = path.join(rootDir, "public", "data");
  const activePath = path.join(dataDir, "active.txt");
  const metaPath = path.join(dataDir, "active-meta.json");

  let lastUpdated = null;
  if (fs.existsSync(metaPath)) {
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
      if (meta?.lastUpdated) lastUpdated = new Date(meta.lastUpdated);
    } catch {
      lastUpdated = null;
    }
  } else if (fs.existsSync(activePath)) {
    lastUpdated = fs.statSync(activePath).mtime;
  }

  const now = new Date();
  if (!force && lastUpdated && !Number.isNaN(lastUpdated.getTime())) {
    const ageHours = (now.getTime() - lastUpdated.getTime()) / (1000 * 60 * 60);
    if (ageHours < REFRESH_HOURS) {
      return {
        updated: false,
        reason: `Fresh (${ageHours.toFixed(1)}h old < ${REFRESH_HOURS}h)`,
        lastUpdated: lastUpdated.toISOString(),
      };
    }
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  let rawText;
  try {
    const res = await fetch(CELESTRAK_URL, {
      signal: controller.signal,
      headers: { "User-Agent": "DIGANT-Orbital-Monitor/1.0" },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    rawText = await res.text();
  } finally {
    clearTimeout(timeout);
  }

  const blocks = parseAndValidateTles(rawText, MAX_SATELLITES);
  if (blocks.length < 100) {
    throw new Error(
      `Downloaded TLE data invalid or too small (${blocks.length} valid records)`
    );
  }

  const tmpPath = `${activePath}.tmp`;
  fs.writeFileSync(tmpPath, blocks.join("\n") + "\n", "utf8");
  fs.renameSync(tmpPath, activePath);

  const nextUpdate = new Date(now.getTime() + REFRESH_HOURS * 60 * 60 * 1000);
  const meta = {
    lastUpdated: now.toISOString(),
    nextUpdate: nextUpdate.toISOString(),
    count: blocks.length,
    sourceUrl: CELESTRAK_URL,
  };
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n", "utf8");

  return {
    updated: true,
    count: blocks.length,
    lastUpdated: meta.lastUpdated,
    nextUpdate: meta.nextUpdate,
  };
}

const isCli =
  typeof process !== "undefined" &&
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));

if (isCli) {
  const force = process.argv.includes("--force");
  updateCelesTrakTle({ force })
    .then((res) => {
      console.log(JSON.stringify(res, null, 2));
    })
    .catch((err) => {
      console.error("CelesTrak update failed (keeping existing active.txt):", err.message);
      process.exitCode = 1;
    });
}
