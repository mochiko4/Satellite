#!/bin/bash

#SBATCH --job-name=oure_v4
#SBATCH --partition=gpu
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --gres=gpu:1
#SBATCH --time=00:15:00
#SBATCH --output=hpc/results/grid_v4_%j.out
#SBATCH --error=hpc/results/grid_v4_%j.err

set -e

cd "$SLURM_SUBMIT_DIR"

module load compiler/gcc/12.3
module load cuda/12.3

echo "===== HARDWARE INFORMATION ====="
hostname
nvidia-smi

echo "===== CUDA V4 CORRECTNESS TESTS ====="

./hpc/build/collision_grid_gpu_v4 --self-test

echo "===== COMPARATIVE BENCHMARK ====="

for N in 10000 50000 100000 200000 500000 1000000
do
    echo "===== DATASET SIZE: $N ====="

    echo "===== CUDA V2 ====="
    ./hpc/build/collision_grid_gpu "$N" 50

    echo "===== CUDA V3 ====="
    ./hpc/build/collision_grid_gpu_v3 "$N" 50

    echo "===== CUDA V4 ====="
    ./hpc/build/collision_grid_gpu_v4 "$N" 50
done

echo "===== BENCHMARK COMPLETED ====="
