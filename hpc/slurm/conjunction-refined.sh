#!/bin/bash
#SBATCH --job-name=oure_refined
#SBATCH --partition=gpu
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --gres=gpu:1
#SBATCH --time=00:05:00
#SBATCH --output=hpc/results/conjunction/refined_%j.out
#SBATCH --error=hpc/results/conjunction/refined_%j.err

set -euo pipefail

cd "$SLURM_SUBMIT_DIR"

module load compiler/gcc/12.3
module load cuda/12.3

export OMP_NUM_THREADS="$SLURM_CPUS_PER_TASK"
export OMP_PROC_BIND=close
export OMP_PLACES=cores

OUTPUT="hpc/results/conjunction/run_${SLURM_JOB_ID}"

mkdir -p "$OUTPUT"

START=$(date -u -d "2026-12-01 00:00:00" +%s)

DURATION="${1:-3600}"
STEP="${2:-60}"
RECORDS="${3:-500}"
THRESHOLD="${4:-100}"

echo "===== HARDWARE ====="

hostname
nvidia-smi

echo "CPU threads: $OMP_NUM_THREADS"

./hpc/build/conjunction_refined \
    public/data/active.txt \
    "$RECORDS" \
    "$START" \
    "$DURATION" \
    "$STEP" \
    "$THRESHOLD" \
    "$OUTPUT"

echo "Results directory: $OUTPUT"
