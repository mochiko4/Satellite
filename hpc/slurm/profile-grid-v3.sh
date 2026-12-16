#!/bin/bash
#SBATCH --job-name=profile_v3
#SBATCH --partition=gpu
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --gres=gpu:1
#SBATCH --time=00:15:00
#SBATCH --output=hpc/profiling/nsys/v3_%j.out
#SBATCH --error=hpc/profiling/nsys/v3_%j.err

set -e

cd "$SLURM_SUBMIT_DIR"

module load compiler/gcc/12.3
module load cuda/12.3

nsys profile \
    --trace=cuda,nvtx,osrt \
    --sample=none \
    --cpuctxsw=none \
    --force-overwrite=true \
    --output=hpc/profiling/nsys/grid_v3_1000000 \
    ./hpc/build/collision_grid_gpu_v3 1000000 50

