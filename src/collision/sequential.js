import { COLLISION_CONFIG } from './config.js';
import { findBroadPhaseCandidates } from './broadPhase.js';
import { runNarrowPhase } from './narrowPhase.js';

/**
 * Sequential Collision Detection Runner
 * Single-threaded baseline implementation.
 * 
 * @param {Float32Array} positions - Flat [x0, y0, z0, ...]
 * @param {Float32Array|null} velocities - Flat [vx0, vy0, vz0, ...]
 * @param {number} count - Total number of active objects
 * @param {number} thresholdKm - Distance threshold in km
 * @returns {{
 *   events: import('./narrowPhase.js').CollisionEvent[],
 *   candidatePairsCount: number,
 *   executionTimeMs: number,
 *   mode: 'sequential'
 * }}
 */
export function runSequentialCollisionDetection(
  positions,
  velocities = null,
  count = Math.floor(positions.length / 3),
  thresholdKm = COLLISION_CONFIG.maxDistanceThresholdKm
) {
  const t0 = performance.now();

  // 1. Broad Phase: 3D Spatial Grid hashing
  const { pairs, candidateCount } = findBroadPhaseCandidates(
    positions,
    count,
    COLLISION_CONFIG.gridCellSizeKm,
    COLLISION_CONFIG.coordOffsetKm
  );

  // 2. Narrow Phase: Exact pairwise geometric & astrodynamics test
  const events = runNarrowPhase(
    pairs,
    candidateCount,
    positions,
    velocities,
    thresholdKm
  );

  const t1 = performance.now();

  return {
    events,
    candidatePairsCount: candidateCount,
    executionTimeMs: t1 - t0,
    mode: 'sequential'
  };
}
