#!/bin/bash
#SBATCH --job-name=oure_v62
#SBATCH --account=tutor
#SBATCH --partition=gpu
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --gres=gpu:1
#SBATCH --time=00:05:00
#SBATCH --output=hpc/results/grid_v62_%j.out
#SBATCH --error=hpc/results/grid_v62_%j.err

set -e

cd "$SLURM_SUBMIT_DIR"

module load compiler/gcc/12.3
module load cuda/12.3

echo "===== GPU INFORMATION ====="
nvidia-smi

echo "===== V6.2 CORRECTNESS TESTS ====="
./hpc/build/collision_grid_gpu_v6_2 --self-test

for N in 10000 500000 1000000
do
    echo "===== DATASET SIZE: $N ====="

    echo "===== V6.1 PINNED MEMORY ====="
    ./hpc/build/collision_grid_gpu_v6 "$N" 50

    echo "===== V6.2 ASYNC STREAM ====="
    ./hpc/build/collision_grid_gpu_v6_2 "$N" 50
done

echo "===== BENCHMARK COMPLETED ====="
