#!/bin/bash
#SBATCH --job-name=oure_mpi_v81
#SBATCH --partition=gpu
#SBATCH --nodes=1
#SBATCH --ntasks=2
#SBATCH --cpus-per-task=2
#SBATCH --gres=gpu:1
#SBATCH --time=00:05:00
#SBATCH --output=hpc/results/mpi/v81_%j.out
#SBATCH --error=hpc/results/mpi/v81_%j.err

set -euo pipefail

cd "$SLURM_SUBMIT_DIR"

module load compiler/gcc/12.3
module load compiler/openmpi/4.1.5
module load cuda/12.3

export OMP_NUM_THREADS="$SLURM_CPUS_PER_TASK"
export OMP_DYNAMIC=FALSE
export OMP_PROC_BIND=close
export OMP_PLACES=cores

export OURE_VALIDATION="${1:-SAMPLED}"

START=$(date -u -d "2026-12-01 00:00:00" +%s)

DURATION="${2:-86400}"
STEP="${3:-10}"
RECORDS="${4:-1544}"
THRESHOLD="${5:-100}"

export OURE_GLOBAL_START="$START"
export OURE_GLOBAL_FINISH="$((START + DURATION))"


echo "===== OPTIMIZED MPI ENGINE ====="
echo "Validation mode: $OURE_VALIDATION"
echo "MPI ranks: $SLURM_NTASKS"
echo "Threads per rank: $OMP_NUM_THREADS"

hostname

TIMEFORMAT='Total workflow wall time: %3R seconds'

run_workflow() {
    mpirun -np "$SLURM_NTASKS" \
    --map-by slot:PE="$SLURM_CPUS_PER_TASK" \
    --bind-to core \
    --mca btl self,vader,tcp \
    ./hpc/build/conjunction_mpi_v8_1 \
    "$START" "$DURATION" "$STEP" \
    "$RECORDS" "$THRESHOLD"

    python3 hpc/scripts/merge_mpi_optimized.py \
    "$SLURM_JOB_ID" "$SLURM_NTASKS"
}

time run_workflow

echo "===== OPTIMIZED MPI COMPLETED ====="
