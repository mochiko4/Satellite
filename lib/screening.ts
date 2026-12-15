import { Conjunction } from "./types";

const COORD_OFFSET = 100000; // 100,000 km positive offset

/**
 * Brute-force O(N^2) pairwise conjunction screening.
 */
export function bruteForce(pos: Float32Array, thresholdKm: number): Conjunction[] {
  const count = Math.floor(pos.length / 3);
  const thresholdSq = thresholdKm * thresholdKm;
  const results: Conjunction[] = [];

  for (let i = 0; i < count; i++) {
    const o1 = i * 3;
    const x1 = pos[o1];
    const y1 = pos[o1 + 1];
    const z1 = pos[o1 + 2];

    if (!Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(z1)) {
      continue;
    }

    for (let j = i + 1; j < count; j++) {
      const o2 = j * 3;
      const x2 = pos[o2];
      const y2 = pos[o2 + 1];
      const z2 = pos[o2 + 2];

      if (!Number.isFinite(x2) || !Number.isFinite(y2) || !Number.isFinite(z2)) {
        continue;
      }

      const dx = x1 - x2;
      const dy = y1 - y2;
      const dz = z1 - z2;
      const distSq = dx * dx + dy * dy + dz * dz;

      if (distSq < thresholdSq) {
        results.push({
          a: i,
          b: j,
          distKm: Math.sqrt(distSq),
        });
      }
    }
  }

  return results.sort((r1, r2) => (r1.a !== r2.a ? r1.a - r2.a : r1.b - r2.b));
}

/**
 * Spatial-hash grid conjunction screening (O(N) expected).
 * Grid cell size equals thresholdKm. Coordinates are shifted by COORD_OFFSET.
 */
export function gridScreen(pos: Float32Array, thresholdKm: number): Conjunction[] {
  const count = Math.floor(pos.length / 3);
  const thresholdSq = thresholdKm * thresholdKm;
  const results: Conjunction[] = [];

  // Map from cell key -> satellite indices
  const grid = new Map<string, number[]>();

  // Helper to compute cell coordinates with offset
  const getCellCoords = (x: number, y: number, z: number): [number, number, number] => [
    Math.floor((x + COORD_OFFSET) / thresholdKm),
    Math.floor((y + COORD_OFFSET) / thresholdKm),
    Math.floor((z + COORD_OFFSET) / thresholdKm),
  ];

  // 1. Populate the spatial hash grid
  for (let i = 0; i < count; i++) {
    const o = i * 3;
    const x = pos[o];
    const y = pos[o + 1];
    const z = pos[o + 2];

    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      continue;
    }

    const [cx, cy, cz] = getCellCoords(x, y, z);
    const key = `${cx},${cy},${cz}`;

    const cellList = grid.get(key);
    if (cellList) {
      cellList.push(i);
    } else {
      grid.set(key, [i]);
    }
  }

  // 2. Query 27 neighboring cells for each valid satellite
  for (let i = 0; i < count; i++) {
    const o1 = i * 3;
    const x1 = pos[o1];
    const y1 = pos[o1 + 1];
    const z1 = pos[o1 + 2];

    if (!Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(z1)) {
      continue;
    }

    const [cx, cy, cz] = getCellCoords(x1, y1, z1);

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const neighborKey = `${cx + dx},${cy + dy},${cz + dz}`;
          const candidates = grid.get(neighborKey);

          if (!candidates) continue;

          for (let c = 0; c < candidates.length; c++) {
            const j = candidates[c];
            // Only test each pair once: require i < j
            if (j <= i) continue;

            const o2 = j * 3;
            const x2 = pos[o2];
            const y2 = pos[o2 + 1];
            const z2 = pos[o2 + 2];

            const diffX = x1 - x2;
            const diffY = y1 - y2;
            const diffZ = z1 - z2;
            const distSq = diffX * diffX + diffY * diffY + diffZ * diffZ;

            if (distSq < thresholdSq) {
              results.push({
                a: i,
                b: j,
                distKm: Math.sqrt(distSq),
              });
            }
          }
        }
      }
    }
  }

  return results.sort((r1, r2) => (r1.a !== r2.a ? r1.a - r2.a : r1.b - r2.b));
}

/**
 * Returns the top K closest conjunction pairs sorted by distance ascending.
 */
export function topClosest(pairs: Conjunction[], k: number): Conjunction[] {
  return [...pairs].sort((p1, p2) => p1.distKm - p2.distKm).slice(0, k);
}
