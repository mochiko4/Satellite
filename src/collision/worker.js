/**
 * Collision Detection Web Worker
 * Processes assigned chunks of broad-phase candidate pairs or object ranges.
 * Supports SharedArrayBuffer for zero-copy memory access with ArrayBuffer transfer fallback.
 */

self.onmessage = function (e) {
  const data = e.data;
  if (!data) return;

  if (data.type === 'PROCESS_CHUNK') {
    const {
      chunkId,
      candidatePairs, // Uint32Array or regular array [a0, b0, a1, b1, ...]
      positionsBuffer, // ArrayBuffer or SharedArrayBuffer
      velocitiesBuffer, // ArrayBuffer or SharedArrayBuffer or null
      thresholdKm,
      defaultRadiusKm,
      coordOffsetKm,
      maxTimeHorizonSec,
      riskConfig
    } = data;

    const positions = new Float32Array(positionsBuffer);
    const velocities = velocitiesBuffer ? new Float32Array(velocitiesBuffer) : null;

    const pairs = candidatePairs instanceof Uint32Array ? candidatePairs : new Uint32Array(candidatePairs);
    const pairCount = Math.floor(pairs.length / 2);
    const thresholdSq = thresholdKm * thresholdKm;
    const events = [];

    for (let p = 0; p < pairCount; p++) {
      const a = pairs[p * 2];
      const b = pairs[p * 2 + 1];

      const oA = a * 3;
      const oB = b * 3;

      const rxA = positions[oA];
      const ryA = positions[oA + 1];
      const rzA = positions[oA + 2];

      const rxB = positions[oB];
      const ryB = positions[oB + 1];
      const rzB = positions[oB + 2];

      if (
        !Number.isFinite(rxA) || !Number.isFinite(ryA) || !Number.isFinite(rzA) ||
        !Number.isFinite(rxB) || !Number.isFinite(ryB) || !Number.isFinite(rzB)
      ) {
        continue;
      }

      const dx = rxB - rxA;
      const dy = ryB - ryA;
      const dz = rzB - rzA;
      const distSq = dx * dx + dy * dy + dz * dz;

      if (distSq > thresholdSq) {
        continue;
      }

      const distance = Math.sqrt(distSq);
      const isDirectCollision = distance <= (defaultRadiusKm * 2);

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
          const vx = vxB - vxA;
          const vy = vyB - vyA;
          const vz = vzB - vzA;

          const vSq = vx * vx + vy * vy + vz * vz;
          relSpeed = Math.sqrt(vSq);

          if (vSq > 1e-8) {
            const dot = dx * vx + dy * vy + dz * vz;
            const rawTca = -dot / vSq;

            if (rawTca > 0 && rawTca <= maxTimeHorizonSec) {
              tca = rawTca;
              const minDx = dx + vx * tca;
              const minDy = dy + vy * tca;
              const minDz = dz + vz * tca;
              minDistance = Math.sqrt(minDx * minDx + minDy * minDy + minDz * minDz);
            } else if (rawTca <= 0) {
              tca = 0;
              minDistance = distance;
            }
          }
        }
      }

      // Risk classification
      let riskLevel = 'low';
      if (
        isDirectCollision ||
        distance <= riskConfig.high.maxDistanceKm ||
        minDistance <= riskConfig.high.maxClosestApproachDistKm ||
        (relSpeed >= riskConfig.high.highSpeedThresholdKmS && distance <= riskConfig.high.highSpeedDistanceKm)
      ) {
        riskLevel = 'high';
      } else if (
        distance <= riskConfig.medium.maxDistanceKm ||
        minDistance <= riskConfig.medium.maxClosestApproachDistKm
      ) {
        riskLevel = 'medium';
      }

      events.push({
        objectA: a,
        objectB: b,
        distance,
        closestApproachDistance: minDistance,
        timeOfClosestApproach: tca,
        relativeSpeed: relSpeed,
        riskLevel,
        isDirectCollision
      });
    }

    self.postMessage({
      type: 'CHUNK_COMPLETE',
      chunkId,
      events
    });
  }
};
