#!/bin/bash
#SBATCH --job-name=oure_mpi
#SBATCH --partition=gpu
#SBATCH --nodes=1
#SBATCH --ntasks=2
#SBATCH --cpus-per-task=2
#SBATCH --gres=gpu:1
#SBATCH --time=00:05:00
#SBATCH --output=hpc/results/mpi/mpi_%j.out
#SBATCH --error=hpc/results/mpi/mpi_%j.err

set -euo pipefail

cd "$SLURM_SUBMIT_DIR"

module load compiler/gcc/12.3
module load compiler/openmpi/4.1.5
module load cuda/12.3

export OMP_NUM_THREADS="$SLURM_CPUS_PER_TASK"
export OMP_DYNAMIC=FALSE
export OMP_PROC_BIND=close
export OMP_PLACES=cores

START=$(date -u -d "2026-12-01 00:00:00" +%s)

DURATION="${1:-600}"
STEP="${2:-10}"
RECORDS="${3:-1544}"
THRESHOLD="${4:-100}"

echo "===== OURE MPI HYBRID ENGINE ====="

echo "MPI ranks: $SLURM_NTASKS"
echo "Threads per rank: $OMP_NUM_THREADS"

mpirun -np "$SLURM_NTASKS" \
--map-by slot:PE="$SLURM_CPUS_PER_TASK" \
--bind-to core \
--mca btl self,vader,tcp \
./hpc/build/conjunction_mpi \
"$START" "$DURATION" "$STEP" \
"$RECORDS" "$THRESHOLD"

python3 hpc/scripts/merge_mpi_results.py \
"$SLURM_JOB_ID" "$SLURM_NTASKS"

echo "===== MPI SIMULATION COMPLETED ====="
