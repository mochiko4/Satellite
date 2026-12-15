import { COLLISION_CONFIG, classifyRisk } from './config.js';

/**
 * Narrow-Phase Collision Detection Engine
 * Performs exact 3D pairwise calculations:
 * - Current Euclidean separation distance
 * - Sphere overlap collision check
 * - Closest-approach distance & time of closest approach (TCA) using relative velocity
 * - Relative velocity & encounter speed
 * - Risk classification
 */

/**
 * @typedef {Object} CollisionEvent
 * @property {number} objectA - Index of first object
 * @property {number} objectB - Index of second object
 * @property {number} distance - Current distance between objects in km
 * @property {number} closestApproachDistance - Distance at closest approach in km
 * @property {number} timeOfClosestApproach - Seconds until closest approach (0 if diverging or at TCA)
 * @property {number} relativeSpeed - Relative speed between objects in km/s
 * @property {'high' | 'medium' | 'low'} riskLevel - High/Medium/Low risk classification
 * @property {boolean} isDirectCollision - True if bounding spheres overlap
 */

/**
 * Evaluates an exact pairwise collision/conjunction between two objects.
 * 
 * @param {number} a - First object index
 * @param {number} b - Second object index
 * @param {Float32Array} positions - Flat [x0, y0, z0, x1, y1, z1, ...]
 * @param {Float32Array|null} velocities - Flat [vx0, vy0, vz0, ...] in km/s (optional)
 * @param {number} thresholdKm - Maximum distance threshold to register an event
 * @param {number} radiusKm - Collision sphere radius
 * @returns {CollisionEvent | null}
 */
export function testPair(
  a,
  b,
  positions,
  velocities = null,
  thresholdKm = COLLISION_CONFIG.maxDistanceThresholdKm,
  radiusKm = COLLISION_CONFIG.defaultObjectRadiusKm
) {
  const oA = a * 3;
  const oB = b * 3;

  const rxA = positions[oA];
  const ryA = positions[oA + 1];
  const rzA = positions[oA + 2];

  const rxB = positions[oB];
  const ryB = positions[oB + 1];
  const rzB = positions[oB + 2];

  // Validate coordinates
  if (
    !Number.isFinite(rxA) || !Number.isFinite(ryA) || !Number.isFinite(rzA) ||
    !Number.isFinite(rxB) || !Number.isFinite(ryB) || !Number.isFinite(rzB)
  ) {
    return null;
  }

  // Relative position vector: dr = rB - rA
  const dx = rxB - rxA;
  const dy = ryB - ryA;
  const dz = rzB - rzA;
  const distSq = dx * dx + dy * dy + dz * dz;

  const thresholdSq = thresholdKm * thresholdKm;
  if (distSq > thresholdSq) {
    return null;
  }

  const distance = Math.sqrt(distSq);
  const isDirectCollision = distance <= (radiusKm * 2);

  // Relative velocity & Closest Approach (TCA)
  let vx = 0;
  let vy = 0;
  let vz = 0;
  let relSpeed = 0;
  let tca = 0;
  let minDistance = distance;

  if (velocities && velocities.length >= Math.max(oA, oB) + 3) {
    const vxA = velocities[oA];
    const vyA = velocities[oA + 1];
    const vzA = velocities[oA + 2];

    const vxB = velocities[oB];
    const vyB = velocities[oB + 1];
    const vzB = velocities[oB + 2];

    if (
      Number.isFinite(vxA) && Number.isFinite(vyA) && Number.isFinite(vzA) &&
      Number.isFinite(vxB) && Number.isFinite(vyB) && Number.isFinite(vzB)
    ) {
      // dv = vB - vA
      vx = vxB - vxA;
      vy = vyB - vyA;
      vz = vzB - vzA;

      const vSq = vx * vx + vy * vy + vz * vz;
      relSpeed = Math.sqrt(vSq);

      if (vSq > 1e-8) {
        // Dot product: dr . dv
        const dot = dx * vx + dy * vy + dz * vz;

        // tca = - (dr . dv) / |dv|^2
        const rawTca = -dot / vSq;

        // If approaching (rawTca > 0 within max horizon), compute future closest distance
        if (rawTca > 0 && rawTca <= COLLISION_CONFIG.maxTimeHorizonSec) {
          tca = rawTca;
          const minDx = dx + vx * tca;
          const minDy = dy + vy * tca;
          const minDz = dz + vz * tca;
          minDistance = Math.sqrt(minDx * minDx + minDy * minDy + minDz * minDz);
        } else if (rawTca <= 0) {
          // Already closest or diverging
          tca = 0;
          minDistance = distance;
        }
      }
    }
  }

  const riskLevel = isDirectCollision ? 'high' : classifyRisk(distance, minDistance, relSpeed);

  return {
    objectA: a,
    objectB: b,
    distance,
    closestApproachDistance: minDistance,
    timeOfClosestApproach: tca,
    relativeSpeed: relSpeed,
    riskLevel,
    isDirectCollision
  };
}

/**
 * Runs narrow-phase tests on a list of candidate pair indices.
 * 
 * @param {Uint32Array} candidatePairs - Flat [a0, b0, a1, b1, ...]
 * @param {number} candidateCount
 * @param {Float32Array} positions
 * @param {Float32Array|null} velocities
 * @param {number} thresholdKm
 * @returns {CollisionEvent[]}
 */
export function runNarrowPhase(
  candidatePairs,
  candidateCount,
  positions,
  velocities = null,
  thresholdKm = COLLISION_CONFIG.maxDistanceThresholdKm
) {
  const events = [];

  for (let i = 0; i < candidateCount; i++) {
    const a = candidatePairs[i * 2];
    const b = candidatePairs[i * 2 + 1];

    const result = testPair(a, b, positions, velocities, thresholdKm);
    if (result !== null) {
      events.push(result);
    }
  }

  // Deterministic sort: objectA asc, objectB asc
  return events.sort((e1, e2) => (e1.objectA !== e2.objectA ? e1.objectA - e2.objectA : e1.objectB - e2.objectB));
}
