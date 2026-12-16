#!/bin/bash

#SBATCH --job-name=grid_nsys
#SBATCH --partition=gpu
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --gres=gpu:1
#SBATCH --time=00:15:00
#SBATCH --output=hpc/profiling/nsys/job_%j.out
#SBATCH --error=hpc/profiling/nsys/job_%j.err

set -e

cd "$SLURM_SUBMIT_DIR"

module load compiler/gcc/12.3
module load cuda/12.3

echo "===== PROFILER INFORMATION ====="

hostname
nsys --version
nvidia-smi

for N in 100000 500000 1000000
do

    echo "===== PROFILING $N SATELLITES ====="

    nsys profile \
        --trace=cuda,nvtx,osrt \
        --sample=none \
        --cpuctxsw=none \
        --force-overwrite=true \
        --output=hpc/profiling/nsys/grid_${N} \
        ./hpc/build/collision_grid_gpu "$N" 50

done

echo "===== PROFILING COMPLETED ====="

