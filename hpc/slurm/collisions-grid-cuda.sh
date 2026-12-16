#!/bin/bash

#SBATCH --job-name=cuda_grid_v2
#SBATCH --partition=gpu
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --gres=gpu:1
#SBATCH --time=00:15:00
#SBATCH --output=hpc/results/grid_gpu_%j.out
#SBATCH --error=hpc/results/grid_gpu_%j.err

set -e

cd "$SLURM_SUBMIT_DIR"

module load compiler/gcc/12.3
module load cuda/12.3

echo "===== HARDWARE ====="

hostname
nvidia-smi

echo "===== CORRECTNESS TESTS ====="

./hpc/build/collision_grid_gpu --self-test

echo "===== PERFORMANCE BENCHMARK ====="

for N in 1000 5000 10000 20000 50000 100000
do
    echo "================================"
    echo "Testing $N satellites"
    echo "================================"

    ./hpc/build/collision_grid_gpu "$N" 50
done

echo "===== BENCHMARK COMPLETED ====="

