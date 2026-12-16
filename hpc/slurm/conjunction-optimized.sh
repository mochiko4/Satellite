#!/bin/bash
#SBATCH --job-name=oure_optimized
#SBATCH --partition=gpu
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --gres=gpu:1
#SBATCH --time=00:05:00
#SBATCH --output=hpc/results/conjunction/optimized_%j.out
#SBATCH --error=hpc/results/conjunction/optimized_%j.err

set -euo pipefail

cd "$SLURM_SUBMIT_DIR"

module load compiler/gcc/12.3
module load cuda/12.3

export OMP_NUM_THREADS="$SLURM_CPUS_PER_TASK"
export OMP_DYNAMIC=FALSE
export OMP_PROC_BIND=close
export OMP_PLACES=cores

START=$(date -u -d "2026-12-01 00:00:00" +%s)

ROOT="hpc/results/conjunction/optimized_${SLURM_JOB_ID}"

mkdir -p "$ROOT"

hostname
nvidia-smi

for MODE in FULL SAMPLED FAST
do
    echo "===== MODE: $MODE ====="

    export OURE_VALIDATION="$MODE"

    OUTPUT="$ROOT/$MODE"

    mkdir -p "$OUTPUT"

    time \
    ./hpc/build/conjunction_optimized \
    public/data/active.txt \
    1544 "$START" 86400 10 100 "$OUTPUT" \
    2>&1 | tee "$OUTPUT/engine.log"

done

echo "===== BENCHMARK COMPLETED ====="
