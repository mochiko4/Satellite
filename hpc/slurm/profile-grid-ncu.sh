#!/bin/bash

#SBATCH --job-name=grid_ncu
#SBATCH --partition=gpu
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --gres=gpu:1
#SBATCH --time=00:15:00
#SBATCH --output=hpc/profiling/ncu/job_%j.out
#SBATCH --error=hpc/profiling/ncu/job_%j.err

set -e

cd "$SLURM_SUBMIT_DIR"

module load compiler/gcc/12.3
module load cuda/12.3

echo "===== NSIGHT COMPUTE ====="

ncu --version

ncu \
    --kernel-name regex:searchNeighbors \
    --launch-skip 2 \
    --launch-count 2 \
    --set default \
    --force-overwrite \
    -o hpc/profiling/ncu/grid_neighbors_1000000 \
    ./hpc/build/collision_grid_gpu 1000000 50

echo "===== PROFILING COMPLETED ====="

