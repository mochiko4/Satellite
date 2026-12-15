"use client";

import { useEffect, useRef, useState } from "react";
import { Tle } from "../lib/types";
import { WorkerResultMessage } from "../workers/propagator.worker";

export interface PropagationState {
  positionsRef: React.MutableRefObject<Float32Array>;
  velocitiesRef: React.MutableRefObject<Float32Array>;
  simTimeRef: React.MutableRefObject<number>;
  latencyMs: number;
}

export function usePropagation(
  tles: Tle[],
  workerCount: number,
  speed: number
): PropagationState {
  const positionsRef = useRef<Float32Array>(new Float32Array(0));
  const velocitiesRef = useRef<Float32Array>(new Float32Array(0));
  const simTimeRef = useRef<number>(0);
  const [latencyMs, setLatencyMs] = useState<number>(0);

  // Keep speed in a ref so requestAnimationFrame always accesses latest speed
  const speedRef = useRef<number>(speed);

  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);

  useEffect(() => {
    if (simTimeRef.current === 0) {
      simTimeRef.current = Date.now();
    }

    const totalSats = tles.length;
    if (totalSats === 0) return;

    // Allocate flat Float32Array
    positionsRef.current = new Float32Array(totalSats * 3);
    velocitiesRef.current = new Float32Array(totalSats * 3);

    // Number of workers to spawn (clamped between 1 and workerCount)
    const effectiveWorkers = Math.max(1, Math.min(workerCount, totalSats));
    const workers: Worker[] = [];
    const ranges: { start: number; length: number }[] = [];

    const baseChunk = Math.floor(totalSats / effectiveWorkers);
    let remainder = totalSats % effectiveWorkers;
    let currentStart = 0;

    for (let w = 0; w < effectiveWorkers; w++) {
      const chunkLen = baseChunk + (remainder > 0 ? 1 : 0);
      if (remainder > 0) remainder--;

      ranges.push({ start: currentStart, length: chunkLen });
      currentStart += chunkLen;
    }

    // Spawn workers
    for (let w = 0; w < effectiveWorkers; w++) {
      const worker = new Worker(
        new URL("../workers/propagator.worker.ts", import.meta.url),
        { type: "module" }
      );

      const slice = tles.slice(ranges[w].start, ranges[w].start + ranges[w].length);
      worker.postMessage({
        type: "init",
        tles: slice,
        workerIndex: w,
      });

      workers.push(worker);
    }

    // Tick orchestration and back-pressure
    let animFrameId: number;
    let pendingWorkers = 0;
    let tickStartTime = 0;
    let lastTimestamp = performance.now();
    const latencies: number[] = [];

    // Message handler for worker responses
    workers.forEach((worker) => {
      worker.onmessage = (event: MessageEvent<WorkerResultMessage>) => {
        const { positions, velocities, workerIndex } = event.data;
        const range = ranges[workerIndex];

        if (range && positions) {
          positionsRef.current.set(positions, range.start * 3);
        }
        if (range && velocities && velocitiesRef.current) {
          velocitiesRef.current.set(velocities, range.start * 3);
        }

        pendingWorkers--;

        if (pendingWorkers <= 0) {
          const tickDuration = performance.now() - tickStartTime;
          latencies.push(tickDuration);
          if (latencies.length > 10) {
            latencies.shift();
          }

          const avgLatency =
            latencies.reduce((sum, val) => sum + val, 0) / latencies.length;
          setLatencyMs(Math.round(avgLatency * 10) / 10);
        }
      };
    });

    const loop = (currentTimestamp: number) => {
      const deltaMs = Math.min(100, currentTimestamp - lastTimestamp);
      lastTimestamp = currentTimestamp;

      // Advance simulation time by real delta * speed multiplier
      simTimeRef.current += deltaMs * speedRef.current;

      // Back-pressure: only launch next tick if all workers from previous tick completed
      if (pendingWorkers <= 0) {
        tickStartTime = performance.now();
        pendingWorkers = effectiveWorkers;

        for (let w = 0; w < effectiveWorkers; w++) {
          workers[w].postMessage({
            type: "propagate",
            simTime: simTimeRef.current,
          });
        }
      }

      animFrameId = requestAnimationFrame(loop);
    };

    animFrameId = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(animFrameId);
      workers.forEach((w) => w.terminate());
    };
  }, [tles, workerCount]);

  return { positionsRef, velocitiesRef, simTimeRef, latencyMs };
}
