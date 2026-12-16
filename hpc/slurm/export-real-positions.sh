#!/bin/bash
#SBATCH --job-name=oure_real_sgp4
#SBATCH --partition=cpu
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --time=00:05:00
#SBATCH --output=hpc/results/real/sgp4_%j.out
#SBATCH --error=hpc/results/real/sgp4_%j.err

set -euo pipefail

cd "$SLURM_SUBMIT_DIR"

module load compiler/gcc/12.3

export OMP_NUM_THREADS="$SLURM_CPUS_PER_TASK"
export OMP_PROC_BIND=close
export OMP_PLACES=cores

mkdir -p hpc/results/real

echo "===== OURE REAL ORBITAL PROPAGATION ====="
hostname

hpc/build/hpc-benchmark \
    --workload propagation \
    --implementation openmp \
    --algorithm sgp4 \
    --tle public/data/active.txt \
    --js-reference hpc/input/js-reference-500.csv \
    --epoch 2026-12-01T00:00:00Z \
    --count 500 \
    --threads "$SLURM_CPUS_PER_TASK" \
    --repetitions 5 \
    --tolerance-km 0.001 \
    --positions-out hpc/results/real/positions_500.csv \
    --results hpc/results/real/propagation_500.csv

echo "===== POSITION EXPORT COMPLETED ====="
