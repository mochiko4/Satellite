/**
 * Collision Detection Configuration
 * Holds all tunable thresholds, cell sizes, and risk-level definitions.
 */

export const COLLISION_CONFIG = {
  // Spatial partitioning grid cell size in kilometers
  gridCellSizeKm: 100.0,

  // Coordinate offset to keep spatial hash indices strictly non-negative
  coordOffsetKm: 200000.0,

  // Maximum distance threshold (km) to consider for narrow-phase evaluation
  maxDistanceThresholdKm: 100.0,

  // Default physical radius (km) per satellite/debris object for contact sphere overlap test
  defaultObjectRadiusKm: 0.05, // 50 meters

  // Look-ahead time window (seconds) for closest-approach prediction
  maxTimeHorizonSec: 3600.0, // 1 hour

  // Risk Classification Thresholds
  risk: {
    // HIGH RISK: distance < 15 km, or closest approach < 10 km, or relative speed > 10 km/s within 25 km
    high: {
      maxDistanceKm: 15.0,
      maxClosestApproachDistKm: 10.0,
      highSpeedThresholdKmS: 10.0,
      highSpeedDistanceKm: 25.0,
      color: '#ef4444', // red
      label: 'HIGH'
    },
    // MEDIUM RISK: distance < 45 km, or closest approach < 35 km
    medium: {
      maxDistanceKm: 45.0,
      maxClosestApproachDistKm: 35.0,
      color: '#f59e0b', // amber
      label: 'MEDIUM'
    },
    // LOW RISK: distance < 100 km
    low: {
      maxDistanceKm: 100.0,
      maxClosestApproachDistKm: 100.0,
      color: '#10b981', // emerald
      label: 'LOW'
    }
  },

  // Benchmark defaults
  benchmark: {
    defaultWarmupRuns: 1,
    defaultMeasuredRuns: 3,
    objectCountSteps: [1000, 5000, 10000, 25000, 50000, 100000],
    workerCountOptions: [1, 2, 4, 8, 16]
  }
};

/**
 * Classifies the risk level of an encounter based on distance, closest approach, and relative speed.
 * @param {number} distanceKm - Current spatial distance
 * @param {number} closestApproachDistKm - Distance at closest approach point
 * @param {number} relativeSpeedKmS - Relative velocity magnitude
 * @returns {'high' | 'medium' | 'low'}
 */
export function classifyRisk(distanceKm, closestApproachDistKm, relativeSpeedKmS) {
  const { high, medium } = COLLISION_CONFIG.risk;

  if (
    distanceKm <= high.maxDistanceKm ||
    closestApproachDistKm <= high.maxClosestApproachDistKm ||
    (relativeSpeedKmS >= high.highSpeedThresholdKmS && distanceKm <= high.highSpeedDistanceKm)
  ) {
    return 'high';
  }

  if (
    distanceKm <= medium.maxDistanceKm ||
    closestApproachDistKm <= medium.maxClosestApproachDistKm
  ) {
    return 'medium';
  }

  return 'low';
}
