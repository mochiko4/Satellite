#!/bin/bash

#SBATCH --job-name=oure_prof_v72
#SBATCH --account=tutor
#SBATCH --partition=gpu
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --gres=gpu:1
#SBATCH --mem=1G
#SBATCH --time=00:05:00
#SBATCH --output=hpc/profiling/nsys/v72_%j.out
#SBATCH --error=hpc/profiling/nsys/v72_%j.err

set -eo pipefail

cd "$SLURM_SUBMIT_DIR"

module load compiler/gcc/12.3
module load cuda/12.3

export OMP_NUM_THREADS=4
export OMP_THREAD_LIMIT=4
export OMP_DYNAMIC=FALSE
export OMP_PROC_BIND=FALSE
export OMP_WAIT_POLICY=PASSIVE

unset OURE_PROFILE
export OURE_NVTX=1
unset OURE_FORCE_BINARY_SEARCH

N="${1:-10000}"
THRESHOLD="${2:-50}"

TARGET="./hpc/build/collision_grid_gpu_v7_2"

RESULT_DIR="hpc/profiling/nsys"

PREFIX="$RESULT_DIR/grid_v72_${N}_${SLURM_JOB_ID}"

mkdir -p "$RESULT_DIR"

if [[ ! -x "$TARGET" ]]; then
    echo "Missing executable: $TARGET" >&2
    exit 1
fi

echo "===== PROFILING ENVIRONMENT ====="

echo "Job ID: $SLURM_JOB_ID"
echo "Node: $(hostname)"
echo "Allocated CPUs: $SLURM_CPUS_PER_TASK"
echo "Satellites: $N"
echo "Threshold: $THRESHOLD km"

nsys --version

nvidia-smi

echo "===== CPU-GPU CONCURRENCY PROFILING ====="

srun --cpu-bind=cores \
    nsys profile \
    --trace=cuda,nvtx,osrt,openmp \
    --sample=none \
    --force-overwrite=true \
    -o "$PREFIX" \
    "$TARGET" "$N" "$THRESHOLD" \
    | tee "${PREFIX}_application.log"

echo "===== PROFILING COMPLETED ====="

ls -lh "${PREFIX}"*
