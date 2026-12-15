import { Tle } from "./types";

/**
 * Parses Celestrak 3-line format TLE file text.
 * Optionally repeats/clones with slight orbital perturbations to reach targetCount (up to 8000).
 */
export function parseTles(rawText: string, targetCount?: number): Tle[] {
  const lines = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const baseTles: Tle[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("1 ") && i > 0 && i + 1 < lines.length && lines[i + 1].startsWith("2 ")) {
      const name = lines[i - 1].replace(/^0\s+/, "").trim();
      const line1 = line;
      const line2 = lines[i + 1];
      baseTles.push({ name, line1, line2 });
      i += 1; // Advance past line 2
    }
  }

  if (baseTles.length === 0) {
    return [];
  }

  if (!targetCount || targetCount <= baseTles.length) {
    return baseTles.slice(0, targetCount ?? baseTles.length);
  }

  // If targetCount exceeds baseTles, clone with perturbed mean anomaly / epoch
  const result: Tle[] = [...baseTles];
  let cloneIdx = 0;

  while (result.length < targetCount) {
    const template = baseTles[cloneIdx % baseTles.length];
    const satNumber = 90000 + (result.length - baseTles.length);

    // Modify satellite number and mean anomaly slightly in line 2
    // Line 2 columns: 03-07 Sat number, 44-51 Mean anomaly
    let l1 = template.line1;
    let l2 = template.line2;

    const satNumStr = String(satNumber).padStart(5, "0");
    l1 = `${l1.slice(0, 2)}${satNumStr}${l1.slice(7)}`;

    // Slightly adjust mean anomaly (cols 43 to 51)
    const originalMA = parseFloat(l2.slice(43, 51)) || 0;
    const offset = ((result.length * 17.3) % 360).toFixed(4).padStart(8, "0");
    const newMA = ((originalMA + parseFloat(offset)) % 360).toFixed(4).padStart(8, "0");

    l2 = `${l2.slice(0, 2)}${satNumStr}${l2.slice(7, 43)}${newMA}${l2.slice(51)}`;

    result.push({
      name: `${template.name}-SYN-${result.length + 1}`,
      line1: l1,
      line2: l2,
    });

    cloneIdx++;
  }

  return result.slice(0, targetCount);
}
