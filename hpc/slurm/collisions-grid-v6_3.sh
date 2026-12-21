#!/bin/bash
#SBATCH --job-name=oure_v63
#SBATCH --account=tutor
#SBATCH --partition=gpu
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --gres=gpu:1
#SBATCH --time=00:05:00
#SBATCH --output=hpc/results/grid_v63_%j.out
#SBATCH --error=hpc/results/grid_v63_%j.err

set -e

cd "$SLURM_SUBMIT_DIR"

module load compiler/gcc/12.3
module load cuda/12.3

unset OURE_FORCE_BINARY_SEARCH

nvidia-smi

echo "===== V6.3 CORRECTNESS TESTS ====="
./hpc/build/collision_grid_gpu_v6_3 --self-test

echo "===== FALLBACK CORRECTNESS TESTS ====="
OURE_FORCE_BINARY_SEARCH=1 \
./hpc/build/collision_grid_gpu_v6_3 --self-test

for N in 10000 500000 1000000
do
    echo "===== DATASET SIZE: $N ====="

    echo "===== V6.2 BASELINE ====="
    ./hpc/build/collision_grid_gpu_v6_2 "$N" 50

    echo "===== V6.3 OPTIMIZED ====="
    ./hpc/build/collision_grid_gpu_v6_3 "$N" 50
done

echo "===== BENCHMARK COMPLETED ====="
