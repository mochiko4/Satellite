import { bruteForce, gridScreen } from "../lib/screening";

function generateTestPositions(count: number): Float32Array {
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    // Generate satellite in realistic LEO orbital shell (6700 - 7200 km radius)
    const radius = 6700 + Math.random() * 500;
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(2 * Math.random() - 1);

    positions[i * 3] = radius * Math.sin(phi) * Math.cos(theta);
    positions[i * 3 + 1] = radius * Math.sin(phi) * Math.sin(theta);
    positions[i * 3 + 2] = radius * Math.cos(phi);
  }
  return positions;
}

function runCheck(count: number, thresholdKm: number) {
  console.log(`\n========================================`);
  console.log(`Running Screening Check: N=${count}, Threshold=${thresholdKm} km`);
  console.log(`========================================`);

  const positions = generateTestPositions(count);

  // Time bruteForce
  const t0 = performance.now();
  const bruteResults = bruteForce(positions, thresholdKm);
  const bruteTime = performance.now() - t0;

  // Time gridScreen
  const t1 = performance.now();
  const gridResults = gridScreen(positions, thresholdKm);
  const gridTime = performance.now() - t1;

  console.log(`Brute-force: ${bruteTime.toFixed(2)} ms | Found: ${bruteResults.length} pairs`);
  console.log(`Grid-screen: ${gridTime.toFixed(2)} ms | Found: ${gridResults.length} pairs`);
  const speedup = bruteTime / (gridTime || 0.001);
  console.log(`Speedup: ${speedup.toFixed(2)}x`);

  // Verify parity
  if (bruteResults.length !== gridResults.length) {
    throw new Error(
      `PARITY FAILURE: Pair count mismatch! Brute=${bruteResults.length}, Grid=${gridResults.length}`
    );
  }

  for (let k = 0; k < bruteResults.length; k++) {
    const b = bruteResults[k];
    const g = gridResults[k];
    if (b.a !== g.a || b.b !== g.b || Math.abs(b.distKm - g.distKm) > 1e-4) {
      throw new Error(
        `PARITY FAILURE at index ${k}: Brute=[${b.a}, ${b.b}, ${b.distKm}] vs Grid=[${g.a}, ${g.b}, ${g.distKm}]`
      );
    }
  }

  console.log(`✓ Verification SUCCESS: Both algorithms produced 100% identical results!`);
}

function main() {
  // Test 1: N = 1000 for quick baseline
  runCheck(1000, 50);

  // Test 2: N = 8000 (Requirement: report timings for N=8000)
  runCheck(8000, 25);
}

main();
