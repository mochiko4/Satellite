import { COLLISION_CONFIG } from './config.js';

/**
 * Broad-Phase Collision Detection Engine
 * Uses 3D Uniform Spatial Hashing to prune pairwise checks from O(N^2) to O(N).
 */

/**
 * Computes integer grid cell coordinates for a given 3D position.
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @param {number} cellSize
 * @param {number} offset
 * @returns {[number, number, number]}
 */
export function getCellCoords(x, y, z, cellSize = COLLISION_CONFIG.gridCellSizeKm, offset = COLLISION_CONFIG.coordOffsetKm) {
  return [
    Math.floor((x + offset) / cellSize),
    Math.floor((y + offset) / cellSize),
    Math.floor((z + offset) / cellSize)
  ];
}

/**
 * Generates a unique 64-bit integer key or string key for a 3D cell.
 * @param {number} cx
 * @param {number} cy
 * @param {number} cz
 * @returns {string}
 */
export function cellKey(cx, cy, cz) {
  return `${cx},${cy},${cz}`;
}

/**
 * Builds the spatial hash grid from a flat Float32Array of positions.
 * positions array layout: [x0, y0, z0, x1, y1, z1, ...]
 * @param {Float32Array} positions
 * @param {number} count
 * @param {number} cellSize
 * @param {number} offset
 * @returns {Map<string, number[]>} Map of cellKey -> array of object indices
 */
export function buildSpatialGrid(
  positions,
  count,
  cellSize = COLLISION_CONFIG.gridCellSizeKm,
  offset = COLLISION_CONFIG.coordOffsetKm
) {
  const grid = new Map();
  const n = Math.min(count, Math.floor(positions.length / 3));

  for (let i = 0; i < n; i++) {
    const o = i * 3;
    const x = positions[o];
    const y = positions[o + 1];
    const z = positions[o + 2];

    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      continue;
    }

    const cx = Math.floor((x + offset) / cellSize);
    const cy = Math.floor((y + offset) / cellSize);
    const cz = Math.floor((z + offset) / cellSize);
    const key = `${cx},${cy},${cz}`;

    const cell = grid.get(key);
    if (cell !== undefined) {
      cell.push(i);
    } else {
      grid.set(key, [i]);
    }
  }

  return grid;
}

/**
 * Finds all candidate pairs (A < B) from the spatial hash grid.
 * Evaluates each object against objects in its cell and 26 adjacent neighboring cells.
 * Deduplicates candidate pairs so each unordered pair (i, j) is evaluated exactly once.
 * 
 * @param {Float32Array} positions
 * @param {number} count
 * @param {number} cellSize
 * @param {number} offset
 * @returns {{ pairs: Uint32Array, candidateCount: number }} Flat Uint32Array [a0, b0, a1, b1, ...]
 */
export function findBroadPhaseCandidates(
  positions,
  count,
  cellSize = COLLISION_CONFIG.gridCellSizeKm,
  offset = COLLISION_CONFIG.coordOffsetKm
) {
  const grid = buildSpatialGrid(positions, count, cellSize, offset);
  const n = Math.min(count, Math.floor(positions.length / 3));

  // Dynamic buffer for candidate pairs (flat [a, b, a, b])
  let capacity = Math.max(1024, n * 8);
  let pairs = new Uint32Array(capacity * 2);
  let candidateCount = 0;

  for (let i = 0; i < n; i++) {
    const o = i * 3;
    const x = positions[o];
    const y = positions[o + 1];
    const z = positions[o + 2];

    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      continue;
    }

    const cx = Math.floor((x + offset) / cellSize);
    const cy = Math.floor((y + offset) / cellSize);
    const cz = Math.floor((z + offset) / cellSize);

    // Query 27 cells (current + 26 neighbors)
    for (let dx = -1; dx <= 1; dx++) {
      const ncx = cx + dx;
      for (let dy = -1; dy <= 1; dy++) {
        const ncy = cy + dy;
        for (let dz = -1; dz <= 1; dz++) {
          const ncz = cz + dz;
          const key = `${ncx},${ncy},${ncz}`;
          const neighbors = grid.get(key);

          if (!neighbors) continue;

          const nLen = neighbors.length;
          for (let k = 0; k < nLen; k++) {
            const j = neighbors[k];
            // Enforce strict order i < j to avoid duplicate pair checks and self-checks
            if (j <= i) continue;

            if (candidateCount >= capacity) {
              capacity *= 2;
              const next = new Uint32Array(capacity * 2);
              next.set(pairs);
              pairs = next;
            }

            const idx = candidateCount * 2;
            pairs[idx] = i;
            pairs[idx + 1] = j;
            candidateCount++;
          }
        }
      }
    }
  }

  return {
    pairs: pairs.subarray(0, candidateCount * 2),
    candidateCount
  };
}
