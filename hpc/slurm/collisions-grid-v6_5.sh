#!/bin/bash

#SBATCH --job-name=oure_v65
#SBATCH --account=tutor
#SBATCH --partition=gpu
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --gres=gpu:1
#SBATCH --mem=1G
#SBATCH --time=00:05:00
#SBATCH --output=hpc/results/grid_v65_%j.out
#SBATCH --error=hpc/results/grid_v65_%j.err

set -eo pipefail

cd "$SLURM_SUBMIT_DIR"

module load compiler/gcc/12.3
module load cuda/12.3

# Configure OpenMP within the allocated CPU resources.
export OMP_NUM_THREADS="$SLURM_CPUS_PER_TASK"
export OMP_THREAD_LIMIT="$SLURM_CPUS_PER_TASK"
export OMP_DYNAMIC=FALSE
export OMP_PROC_BIND=close
export OMP_PLACES=cores

unset OURE_PROFILE
unset OURE_FORCE_BINARY_SEARCH

TARGET="./hpc/build/collision_grid_gpu_v6_5"

N="${1:-10000}"
THRESHOLD="${2:-50}"

if [[ ! -x "$TARGET" ]]; then
    echo "Missing executable: $TARGET" >&2
    exit 1
fi

echo "===== EXECUTION ENVIRONMENT ====="

echo "Job ID: $SLURM_JOB_ID"
echo "Compute node: $(hostname)"
echo "Allocated CPUs: $SLURM_CPUS_PER_TASK"
echo "OpenMP thread limit: $OMP_THREAD_LIMIT"
echo "Satellites: $N"
echo "Threshold: $THRESHOLD km"

nvidia-smi

echo "===== DIRECT LOOKUP CORRECTNESS ====="

srun --cpu-bind=cores "$TARGET" --self-test

echo "===== BINARY LOOKUP CORRECTNESS ====="

OURE_FORCE_BINARY_SEARCH=1 \
srun --cpu-bind=cores "$TARGET" --self-test

echo "===== CPU AND GPU PERFORMANCE ====="

srun --cpu-bind=cores "$TARGET" "$N" "$THRESHOLD"

echo "===== V6.5 BENCHMARK COMPLETED ====="
