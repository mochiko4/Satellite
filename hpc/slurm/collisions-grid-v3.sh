#!/bin/bash
#SBATCH --job-name=grid_v3
#SBATCH --partition=gpu
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --gres=gpu:1
#SBATCH --time=00:15:00
#SBATCH --output=hpc/results/grid_v3_%j.out
#SBATCH --error=hpc/results/grid_v3_%j.err

set -e

cd "$SLURM_SUBMIT_DIR"

module load compiler/gcc/12.3
module load cuda/12.3

hostname
nvidia-smi

echo "===== V3 CORRECTNESS TESTS ====="

./hpc/build/collision_grid_gpu_v3 --self-test

for N in 10000 50000 100000 200000 500000 1000000
do
    echo "===== V2 BASELINE: $N ====="

    ./hpc/build/collision_grid_gpu "$N" 50

    echo "===== V3 OPTIMIZED: $N ====="

    ./hpc/build/collision_grid_gpu_v3 "$N" 50
done

echo "===== BENCHMARK COMPLETED ====="

