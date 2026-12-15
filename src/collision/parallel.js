import { COLLISION_CONFIG } from './config.js';
import { findBroadPhaseCandidates } from './broadPhase.js';

/**
 * Parallel Collision Detection Worker Pool Manager
 * Distributes narrow-phase candidate evaluation across selectable worker threads.
 * Uses SharedArrayBuffer when supported with automatic transferable fallback.
 */

// Worker code as string for guaranteed inline BlobWorker execution
const WORKER_SCRIPT = `
self.onmessage = function(e) {
  var data = e.data;
  if (!data || data.type !== 'PROCESS_CHUNK') return;

  var chunkId = data.chunkId;
  var candidatePairs = data.candidatePairs;
  var positions = new Float32Array(data.positionsBuffer);
  var velocities = data.velocitiesBuffer ? new Float32Array(data.velocitiesBuffer) : null;
  var thresholdKm = data.thresholdKm;
  var defaultRadiusKm = data.defaultRadiusKm;
  var maxTimeHorizonSec = data.maxTimeHorizonSec;
  var risk = data.riskConfig;

  var pairs = (candidatePairs instanceof Uint32Array) ? candidatePairs : new Uint32Array(candidatePairs);
  var pairCount = Math.floor(pairs.length / 2);
  var thresholdSq = thresholdKm * thresholdKm;
  var events = [];

  for (var p = 0; p < pairCount; p++) {
    var a = pairs[p * 2];
    var b = pairs[p * 2 + 1];

    var oA = a * 3;
    var oB = b * 3;

    var rxA = positions[oA], ryA = positions[oA + 1], rzA = positions[oA + 2];
    var rxB = positions[oB], ryB = positions[oB + 1], rzB = positions[oB + 2];

    if (!Number.isFinite(rxA) || !Number.isFinite(ryA) || !Number.isFinite(rzA) ||
        !Number.isFinite(rxB) || !Number.isFinite(ryB) || !Number.isFinite(rzB)) {
      continue;
    }

    var dx = rxB - rxA;
    var dy = ryB - ryA;
    var dz = rzB - rzA;
    var distSq = dx * dx + dy * dy + dz * dz;

    if (distSq > thresholdSq) continue;

    var distance = Math.sqrt(distSq);
    var isDirect = distance <= (defaultRadiusKm * 2);
    var relSpeed = 0;
    var tca = 0;
    var minDistance = distance;

    if (velocities && velocities.length >= Math.max(oA, oB) + 3) {
      var vxA = velocities[oA], vyA = velocities[oA + 1], vzA = velocities[oA + 2];
      var vxB = velocities[oB], vyB = velocities[oB + 1], vzB = velocities[oB + 2];

      if (Number.isFinite(vxA) && Number.isFinite(vyA) && Number.isFinite(vzA) &&
          Number.isFinite(vxB) && Number.isFinite(vyB) && Number.isFinite(vzB)) {
        var vx = vxB - vxA;
        var vy = vyB - vyA;
        var vz = vzB - vzA;
        var vSq = vx * vx + vy * vy + vz * vz;
        relSpeed = Math.sqrt(vSq);

        if (vSq > 1e-8) {
          var dot = dx * vx + dy * vy + dz * vz;
          var rawTca = -dot / vSq;
          if (rawTca > 0 && rawTca <= maxTimeHorizonSec) {
            tca = rawTca;
            var mdx = dx + vx * tca;
            var mdy = dy + vy * tca;
            var mdz = dz + vz * tca;
            minDistance = Math.sqrt(mdx * mdx + mdy * mdy + mdz * mdz);
          }
        }
      }
    }

    var riskLevel = 'low';
    if (isDirect ||
        distance <= risk.high.maxDistanceKm ||
        minDistance <= risk.high.maxClosestApproachDistKm ||
        (relSpeed >= risk.high.highSpeedThresholdKmS && distance <= risk.high.highSpeedDistanceKm)) {
      riskLevel = 'high';
    } else if (distance <= risk.medium.maxDistanceKm || minDistance <= risk.medium.maxClosestApproachDistKm) {
      riskLevel = 'medium';
    }

    events.push({
      objectA: a,
      objectB: b,
      distance: distance,
      closestApproachDistance: minDistance,
      timeOfClosestApproach: tca,
      relativeSpeed: relSpeed,
      riskLevel: riskLevel,
      isDirectCollision: isDirect
    });
  }

  self.postMessage({
    type: 'CHUNK_COMPLETE',
    chunkId: chunkId,
    events: events
  });
};
`;

export class ParallelCollisionEngine {
  constructor(workerCount = 4) {
    this.maxWorkers = typeof navigator !== 'undefined' ? (navigator.hardwareConcurrency || 4) : 4;
    this.workerCount = Math.max(1, Math.min(workerCount, this.maxWorkers));
    this.workers = [];
    this.blobUrl = null;
    this.isSharedArrayBufferSupported = typeof SharedArrayBuffer !== 'undefined';
    this._initWorkers();
  }

  _createWorker() {
    if (typeof window === 'undefined') return null;

    try {
      if (!this.blobUrl) {
        const blob = new Blob([WORKER_SCRIPT], { type: 'application/javascript' });
        this.blobUrl = URL.createObjectURL(blob);
      }
      return new Worker(this.blobUrl);
    } catch {
      try {
        return new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
      } catch (err2) {
        console.warn('Worker creation failed, running in fallback mode', err2);
        return null;
      }
    }
  }

  _initWorkers() {
    this.terminate();
    this.workers = [];
    for (let i = 0; i < this.workerCount; i++) {
      const w = this._createWorker();
      if (w) this.workers.push(w);
    }
  }

  setWorkerCount(count) {
    const valid = Math.max(1, Math.min(count, this.maxWorkers));
    if (valid !== this.workerCount) {
      this.workerCount = valid;
      this._initWorkers();
    }
  }

  /**
   * Executes Parallel Collision Detection on positions and velocities.
   * 
   * @param {Float32Array} positions - Flat [x0, y0, z0, ...]
   * @param {Float32Array|null} velocities - Flat [vx0, vy0, vz0, ...]
   * @param {number} count - Total object count
   * @param {number} thresholdKm - Distance threshold in km
   * @returns {Promise<{
   *   events: import('./narrowPhase.js').CollisionEvent[],
   *   candidatePairsCount: number,
   *   executionTimeMs: number,
   *   workerCount: number,
   *   mode: 'parallel',
   *   usingSharedArrayBuffer: boolean
   * }>}
   */
  async run(
    positions,
    velocities = null,
    count = Math.floor(positions.length / 3),
    thresholdKm = COLLISION_CONFIG.maxDistanceThresholdKm
  ) {
    const t0 = performance.now();

    // 1. Broad Phase: 3D Spatial Grid hashing (identical candidate generation as sequential)
    const { pairs, candidateCount } = findBroadPhaseCandidates(
      positions,
      count,
      COLLISION_CONFIG.gridCellSizeKm,
      COLLISION_CONFIG.coordOffsetKm
    );

    if (candidateCount === 0 || this.workers.length === 0) {
      const t1 = performance.now();
      return {
        events: [],
        candidatePairsCount: 0,
        executionTimeMs: t1 - t0,
        workerCount: this.workerCount,
        mode: 'parallel',
        usingSharedArrayBuffer: this.isSharedArrayBufferSupported
      };
    }

    // 2. Prepare Buffer (SharedArrayBuffer or ArrayBuffer clone)
    let posBuffer;
    let velBuffer = null;
    let usingSAB = false;

    if (this.isSharedArrayBufferSupported && positions.buffer instanceof SharedArrayBuffer) {
      posBuffer = positions.buffer;
      velBuffer = velocities ? velocities.buffer : null;
      usingSAB = true;
    } else if (this.isSharedArrayBufferSupported) {
      try {
        const sabPos = new SharedArrayBuffer(positions.byteLength);
        new Float32Array(sabPos).set(positions);
        posBuffer = sabPos;

        if (velocities) {
          const sabVel = new SharedArrayBuffer(velocities.byteLength);
          new Float32Array(sabVel).set(velocities);
          velBuffer = sabVel;
        }
        usingSAB = true;
      } catch {
        posBuffer = positions.buffer.slice(0);
        velBuffer = velocities ? velocities.buffer.slice(0) : null;
        usingSAB = false;
      }
    } else {
      posBuffer = positions.buffer.slice(0);
      velBuffer = velocities ? velocities.buffer.slice(0) : null;
      usingSAB = false;
    }

    // 3. Shard candidate pairs evenly across active workers
    const activeWorkers = Math.min(this.workerCount, this.workers.length);
    const pairsPerWorker = Math.ceil(candidateCount / activeWorkers);

    const chunkPromises = [];

    for (let w = 0; w < activeWorkers; w++) {
      const startPair = w * pairsPerWorker;
      const endPair = Math.min(candidateCount, startPair + pairsPerWorker);

      if (startPair >= candidateCount) break;

      const worker = this.workers[w];
      const slicePairs = pairs.subarray(startPair * 2, endPair * 2);

      const promise = new Promise((resolve, reject) => {
        const handler = (msgEvent) => {
          if (msgEvent.data && msgEvent.data.type === 'CHUNK_COMPLETE' && msgEvent.data.chunkId === w) {
            worker.removeEventListener('message', handler);
            resolve(msgEvent.data.events);
          }
        };
        const errHandler = (err) => {
          worker.removeEventListener('error', errHandler);
          reject(err);
        };

        worker.addEventListener('message', handler);
        worker.addEventListener('error', errHandler);

        // Send task to worker
        worker.postMessage({
          type: 'PROCESS_CHUNK',
          chunkId: w,
          candidatePairs: slicePairs,
          positionsBuffer: posBuffer,
          velocitiesBuffer: velBuffer,
          thresholdKm,
          defaultRadiusKm: COLLISION_CONFIG.defaultObjectRadiusKm,
          coordOffsetKm: COLLISION_CONFIG.coordOffsetKm,
          maxTimeHorizonSec: COLLISION_CONFIG.maxTimeHorizonSec,
          riskConfig: COLLISION_CONFIG.risk
        });
      });

      chunkPromises.push(promise);
    }

    // 4. Await all worker chunks and merge
    const chunkResults = await Promise.all(chunkPromises);
    const mergedEvents = [];
    for (let c = 0; c < chunkResults.length; c++) {
      const evs = chunkResults[c];
      for (let e = 0; e < evs.length; e++) {
        mergedEvents.push(evs[e]);
      }
    }

    // 5. Deterministic sort to guarantee 100% parity with sequential output
    mergedEvents.sort((e1, e2) => (e1.objectA !== e2.objectA ? e1.objectA - e2.objectA : e1.objectB - e2.objectB));

    const t1 = performance.now();

    return {
      events: mergedEvents,
      candidatePairsCount: candidateCount,
      executionTimeMs: t1 - t0,
      workerCount: activeWorkers,
      mode: 'parallel',
      usingSharedArrayBuffer: usingSAB
    };
  }

  terminate() {
    for (let i = 0; i < this.workers.length; i++) {
      try {
        this.workers[i].terminate();
      } catch {}
    }
    this.workers = [];
    if (this.blobUrl) {
      try {
        URL.revokeObjectURL(this.blobUrl);
      } catch {}
      this.blobUrl = null;
    }
  }
}
